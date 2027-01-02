import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { collection, doc, getDocs, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import {
  Calendar,
  Clock,
  Compass,
  ExternalLink,
  Layers,
  MapPin,
  Maximize2,
  Phone,
  Route,
  Search,
} from 'lucide-react';
import { db, maskPhone, subscribeRiderShifts, subscribeStoreConfig } from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { loadGoogleMapsApi } from '../../lib/googleMapsLoader';
import {
  GOOGLE_DARK_MAP_STYLES,
  MAP_THEME_OPTIONS,
  applyLeafletEsriBasemap,
  resolveEsriBasemap,
} from '../../lib/mapThemes';
import { directActivatedMatch, STORE_HQ } from '../../lib/puneAreas';
import {
  buildRiderRouteChronology,
  buildRiderTasksMap,
  formatOrderRefDisplay,
  getOrderActiveLeg,
  mergeTrailPoints,
} from '../../lib/riderRouteChronology';
import { formatShortIstDate } from '../../lib/timeFormat';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { WORKER_ROLE_LABELS } from '../../lib/orderBagDetails';
import { isActiveDispatchRider } from '../../lib/walkIn';
import {
  subscribeSharedActiveHostelOrders,
  subscribeSharedActiveOrders,
  subscribeSharedRiderLiveLocations,
  subscribeSharedRiders,
  subscribeSharedSalaryWorkers,
  subscribeSharedWorkerShifts,
} from '../../lib/liveCollections';
import { useConsoleTheme } from '../../lib/themeStore';
import { RollingNumber } from '../ui';
import TrackingStatusLegend from './TrackingStatusLegend';

const RIDER_ORDERS_TTL_MS = 3 * 60 * 1000;
const _riderOrdersCache = new Map(); // riderId -> { at, orders }

export function clearLiveTeamMapCache() {
  _riderOrdersCache.clear();
}

function readCachedRiderOrders(rid) {
  const hit = _riderOrdersCache.get(rid);
  if (!hit) return null;
  if (Date.now() - hit.at >= RIDER_ORDERS_TTL_MS) {
    _riderOrdersCache.delete(rid);
    return null;
  }
  return hit.orders;
}

function yesterdayIst() {
  return new Date(Date.now() + 5.5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
}

function minDateIst() {
  return new Date(Date.now() + 5.5 * 3600e3 - 60 * 86400e3).toISOString().slice(0, 10);
}

function canonicalAreas(list) {
  const out = [];
  const seen = new Set();
  for (const a of list || []) {
    const c = directActivatedMatch(a);
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

const HQ_GEOFENCE_METERS = 200;
const RIDER_LIVE_WINDOW_MS = 12 * 60 * 1000;
const WORKER_LIVE_WINDOW_MS = 25 * 60 * 1000;

function todayIst() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function toMs(val) {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function fmtDist(meters) {
  if (!Number.isFinite(meters)) return '';
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

function fmtAge(ms, nowMs) {
  if (!ms) return 'Never';
  const diffSec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.round(mins / 60)}h ago`;
}

function fmtIstTime(ms) {
  if (!ms) return '--';
  const d = new Date(ms + 5.5 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function fmtMins(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function workerRoleLabel(w) {
  const role = String(w?.store_role || '').trim().toLowerCase();
  if (role && WORKER_ROLE_LABELS?.[role]) return WORKER_ROLE_LABELS[role];
  if (role === 'pickup_delivery') return 'Pickup & Delivery';
  if (role === 'b2b' || w?.is_b2b || role === 'b2b_delivery') return role === 'b2b' ? 'B2B' : 'B2B Delivery';
  if (role === 'manager') return 'Manager';
  if (role === 'washer') return 'Washer';
  if (role === 'ironing_folding') return 'Iron & Fold';
  if (role === 'shoe_tech') return 'Shoe Tech';
  if (role === 'tagging') return 'Tagging';
  return role
    ? role.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : 'Floor Worker';
}

function computeWorkedMins(shift, nowMs) {
  if (!shift) return 0;
  const st = String(shift.status || '').toLowerCase();
  const checkedOut = st === 'checked_out' || st === 'checked_out_stale' || (!st && Boolean(shift.check_out_at));
  if (checkedOut) return Number(shift.worked_minutes) || 0;
  const prior = Number(shift.prior_worked_minutes ?? shift.worked_minutes ?? 0);
  if (st === 'between_blocks' || st === 'reopened') return prior;
  const ciMs = toMs(shift.check_in_at);
  if (!ciMs) return prior;
  const total = Math.max(0, Math.floor((nowMs - ciMs) / 60000));
  const priorBrk = Number(shift.prior_break_minutes) || 0;
  const allBrk = Number(shift.break_minutes) || 0;
  const sessionBrk = Math.max(0, allBrk - priorBrk);
  let ongoingBrk = 0;
  if (shift.break_start_at && !shift.break_end_at) {
    ongoingBrk = Math.max(0, Math.floor((nowMs - toMs(shift.break_start_at)) / 60000));
  }
  return Math.max(0, Math.min(1440, prior + Math.max(0, total - sessionBrk - ongoingBrk)));
}

function buildWorkerTrail(shift) {
  if (!shift) return [];
  const points = [];
  const pushPt = (raw, kind, fallbackMs = 0) => {
    if (!raw || raw.lat == null || raw.lng == null) return;
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;
    const tsMs =
      toMs(raw.tsMs) ||
      toMs(raw.capturedAtMs) ||
      toMs(raw.at) ||
      toMs(raw.timestamp) ||
      fallbackMs;
    const acc = Number(raw.acc ?? raw.accuracy ?? 0);
    points.push({
      lat,
      lng,
      tsMs,
      accuracy: Number.isFinite(acc) && acc > 0 ? acc : null,
      kind,
    });
  };
  pushPt(shift.check_in_location, 'check_in', toMs(shift.check_in_at));
  pushPt(shift.break_start_location, 'break_start', toMs(shift.break_start_at));
  pushPt(shift.break_end_location, 'break_end', toMs(shift.break_end_at));
  pushPt(shift.check_out_location, 'check_out', toMs(shift.check_out_at));
  if (Array.isArray(shift.location_pings)) {
    for (const p of shift.location_pings) pushPt(p, String(p?.kind || 'auto_15m'));
  }
  pushPt(shift.last_location, 'last_ping', toMs(shift.last_location_ms));
  points.sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));
  const deduped = [];
  for (const pt of points) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      Math.abs((pt.tsMs || 0) - (prev.tsMs || 0)) < 60000 &&
      Math.abs(pt.lat - prev.lat) < 0.0001 &&
      Math.abs(pt.lng - prev.lng) < 0.0001
    ) {
      continue;
    }
    deduped.push(pt);
  }
  return deduped;
}

function spiderfyPoints(items) {
  const groups = [];
  for (const item of items) {
    if (item.lat == null || item.lng == null) continue;
    let placed = false;
    for (const g of groups) {
      if (haversineMeters(g.anchorLat, g.anchorLng, item.lat, item.lng) < 20) {
        g.members.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push({ anchorLat: item.lat, anchorLng: item.lng, members: [item] });
  }
  const coordsByKey = new Map();
  for (const g of groups) {
    if (g.members.length === 1) {
      const m = g.members[0];
      coordsByKey.set(m.key, [m.lat, m.lng]);
    } else {
      const radiusDeg = 0.00013;
      g.members.forEach((m, idx) => {
        const angle = (2 * Math.PI * idx) / g.members.length;
        coordsByKey.set(m.key, [
          g.anchorLat + radiusDeg * Math.sin(angle),
          g.anchorLng + radiusDeg * Math.cos(angle),
        ]);
      });
    }
  }
  return coordsByKey;
}

function buildMapsRouteUrl(item) {
  const pts = item?.trail || [];
  if (pts.length >= 2) {
    const origin = `${pts[0].lat},${pts[0].lng}`;
    const dest = `${pts[pts.length - 1].lat},${pts[pts.length - 1].lng}`;
    const middle = pts.slice(1, -1);
    const step = Math.max(1, Math.ceil(middle.length / 8));
    const waypoints = middle
      .filter((_, i) => i % step === 0)
      .slice(0, 8)
      .map((p) => `${p.lat},${p.lng}`)
      .join('|');
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''}&travelmode=driving`;
  }
  if (item?.lat != null && item?.lng != null) {
    return `https://www.google.com/maps?q=${item.lat},${item.lng}`;
  }
  return `https://www.google.com/maps?q=${STORE_HQ.lat},${STORE_HQ.lng}`;
}

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function LiveTeamMapTab({ initialEntityFilter = 'all', isAdmin = false, isDeveloper = false }) {
  const { notify } = useConsoleNotice();
  const { openRider, openOrderEditor, openCustomer } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const [liveRows, setLiveRows] = useState([]);
  const [ridersMap, setRidersMap] = useState(() => new Map());
  const [workersList, setWorkersList] = useState([]);
  const [todayShiftsMap, setTodayShiftsMap] = useState(() => new Map());
  const [riderShiftsMap, setRiderShiftsMap] = useState({});
  const [riderDailyOrderCap, setRiderDailyOrderCap] = useState(20);
  const [openOrders, setOpenOrders] = useState([]);
  const [selectedDate, setSelectedDate] = useState(() => todayIst());
  const [loadingHistoryDate, setLoadingHistoryDate] = useState(false);
  const [todayRouteHistoryMap, setTodayRouteHistoryMap] = useState(() => new Map());
  const [histRouteHistoryMap, setHistRouteHistoryMap] = useState(() => new Map());
  const [histRiderShiftsMap, setHistRiderShiftsMap] = useState({});
  const [histWorkerShiftsMap, setHistWorkerShiftsMap] = useState(() => new Map());
  const [historyRefreshTick, setHistoryRefreshTick] = useState(0);
  const [expandedTaskKeys, setExpandedTaskKeys] = useState(() => new Set());
  const [chronoNewestFirst, setChronoNewestFirst] = useState(false);
  const [riderOrdersVersion, setRiderOrdersVersion] = useState(0);
  const [loadingRiderOrdersId, setLoadingRiderOrdersId] = useState('');
  const [googleMapsApiKey, setGoogleMapsApiKey] = useState('');
  const isTodaySelected = selectedDate === todayIst();
  const routeHistoryMap = isTodaySelected ? todayRouteHistoryMap : histRouteHistoryMap;
  const [gmapsReady, setGmapsReady] = useState(false);
  const [gmapsFailed, setGmapsFailed] = useState(false);
  const [showTraffic, setShowTraffic] = useState(false);

  const [entityFilter, setEntityFilter] = useState(initialEntityFilter);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [showOffline, setShowOffline] = useState(true);
  const [focusedKey, setFocusedKey] = useState('');
  const [expandedTrailKey, setExpandedTrailKey] = useState('');
  const [mapTheme, setMapTheme] = useState('auto');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const tileLayersRef = useRef([]);
  const markersLayerRef = useRef(null);
  const leafletTeamMarkersRef = useRef(new Map());
  const leafletStaticRef = useRef(null);
  const leafletTrailRef = useRef(null);
  const gmapContainerRef = useRef(null);
  const gmapInstanceRef = useRef(null);
  const gmapOverlaysRef = useRef([]);
  const gmapTrafficRef = useRef(null);
  const gmapInfoWinRef = useRef(null);
  const lastCenteredKeyRef = useRef('');

  const effectiveGmapsKey = String(
    googleMapsApiKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || ''
  ).trim();
  const useGoogleMaps = Boolean(effectiveGmapsKey && gmapsReady && !gmapsFailed);
  const effectiveMapDark = mapTheme === 'dark' || (mapTheme === 'auto' && isDark);
  const resolvedGmapType = mapTheme === 'satellite' ? 'satellite' : 'roadmap';
  const activeEsriPreset = resolveEsriBasemap(mapTheme, isDark);

  const themeName = useConsoleTheme();
  const isDark = themeName !== 'light';

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const unsubLive = subscribeSharedRiderLiveLocations(
      (rows) => setLiveRows(rows || []),
      () => {},
    );
    const unsubRiders = subscribeSharedRiders(
      (payload) => setRidersMap(payload?.byId instanceof Map ? payload.byId : new Map()),
      () => {},
    );
    const unsubWorkers = subscribeSharedSalaryWorkers(
      (rows) => setWorkersList(rows || []),
      () => {},
    );
    const unsubShifts = subscribeSharedWorkerShifts(
      todayIst(),
      (rows) => {
        const m = new Map();
        for (const data of rows || []) {
          const wid = String(data.workerId || String(data.id || '').split('_')[0] || '');
          if (wid) m.set(wid, data);
        }
        setTodayShiftsMap(m);
      },
      () => {},
    );
    const unsubRiderShifts = subscribeRiderShifts(todayIst(), setRiderShiftsMap, () => {});
    const unsubStoreCfg = subscribeStoreConfig(
      (cfg) => setRiderDailyOrderCap(cfg?.riderDailyOrderCap || 20),
      () => {},
    );
    const unsubLiveTrackingCfg = onSnapshot(
      doc(db, 'store_settings', 'live_tracking'),
      (snap) => {
        const key = snap.exists() ? String(snap.data()?.googleMapsApiKey || '').trim() : '';
        setGoogleMapsApiKey(key);
      },
      () => {},
    );
    let cartOrders = [];
    let hostelOrders = [];
    const syncOpen = () => {
      setOpenOrders([...cartOrders, ...hostelOrders].filter((o) => getOrderActiveLeg(o) !== null));
    };
    const unsubOpenOrders = subscribeSharedActiveOrders(
      (rows) => {
        cartOrders = (rows || []).map((d) => ({ ...d, _collection: 'cartdetails' }));
        syncOpen();
      },
      () => {},
    );
    const unsubOpenHostels = subscribeSharedActiveHostelOrders(
      (rows) => {
        hostelOrders = (rows || []).map((d) => ({ ...d, _collection: 'hostels_orders' }));
        syncOpen();
      },
      () => {},
    );
    const unsubRouteToday = onSnapshot(
      query(collection(db, 'rider_route_history'), where('date', '==', todayIst())),
      (snap) => {
        const m = new Map();
        for (const d of snap.docs) {
          const data = d.data() || {};
          const rid = String(data.rider_id || d.id.split('_')[0] || '').trim();
          if (rid) m.set(rid, Array.isArray(data.trail) ? data.trail : []);
        }
        setTodayRouteHistoryMap(m);
      },
      () => {},
    );
    return () => {
      unsubLive();
      unsubRiders();
      unsubWorkers();
      unsubShifts();
      unsubRiderShifts();
      unsubStoreCfg();
      unsubLiveTrackingCfg();
      unsubOpenOrders();
      unsubOpenHostels();
      unsubRouteToday();
    };
  }, []);

  useEffect(() => {
    if (isTodaySelected) return undefined;
    let alive = true;
    setLoadingHistoryDate(true);
    Promise.all([
      getDocs(query(collection(db, 'rider_route_history'), where('date', '==', selectedDate))),
      getDocs(query(collection(db, 'rider_shifts'), where('date', '==', selectedDate))),
      getDocs(query(collection(db, 'worker_shifts'), where('date', '==', selectedDate))),
    ])
      .then(([routeSnap, rShiftSnap, wShiftSnap]) => {
        if (!alive) return;
        const rMap = new Map();
        routeSnap.forEach((d) => {
          const data = d.data() || {};
          const rid = String(data.rider_id || d.id.split('_')[0] || '').trim();
          if (rid) rMap.set(rid, Array.isArray(data.trail) ? data.trail : []);
        });
        const rsObj = {};
        rShiftSnap.forEach((d) => {
          const data = { id: d.id, ...(d.data() || {}) };
          const rid = String(data.rider_id || d.id.split('_')[0] || '').trim();
          if (rid) rsObj[rid] = data;
        });
        const wsMap = new Map();
        wShiftSnap.forEach((d) => {
          const data = { id: d.id, ...(d.data() || {}) };
          const wid = String(data.workerId || d.id.split('_')[0] || '').trim();
          if (wid) wsMap.set(wid, data);
        });
        setHistRouteHistoryMap(rMap);
        setHistRiderShiftsMap(rsObj);
        setHistWorkerShiftsMap(wsMap);
      })
      .catch((err) => {
        if (alive) notify.error(err, { action: 'live_map.load_history', title: 'Could not load route history' });
      })
      .finally(() => {
        if (alive) setLoadingHistoryDate(false);
      });
    return () => { alive = false; };
  }, [selectedDate, isTodaySelected, historyRefreshTick, notify]);

  useEffect(() => {
    if (!effectiveGmapsKey) {
      setGmapsReady(false);
      setGmapsFailed(false);
      return undefined;
    }
    let alive = true;
    setGmapsFailed(false);
    loadGoogleMapsApi(effectiveGmapsKey)
      .then(() => {
        if (alive) setGmapsReady(true);
      })
      .catch(() => {
        if (alive) {
          setGmapsReady(false);
          setGmapsFailed(true);
          notify.warn('Google Maps unavailable', { message: 'Switched automatically to Esri / Leaflet basemaps.' });
        }
      });
    return () => { alive = false; };
  }, [effectiveGmapsKey, notify]);

  const riderTasksMap = useMemo(() => {
    const today = todayIst();
    const activeTodayOrders = (openOrders || []).filter((o) => {
      const d = classifyOrderDelay(o);
      const leg = getOrderActiveLeg(o);
      const isFuture = (leg === 'pickup' && Boolean(d?.pickupDay && d.pickupDay > today))
        || (leg === 'delivery' && Boolean(d?.dropDay && d.dropDay > today) && !d?.isOperationalDelay);
      return !isFuture;
    });
    return buildRiderTasksMap(activeTodayOrders);
  }, [openOrders]);

  const mergedRiders = useMemo(() => {
    const activeShifts = isTodaySelected ? riderShiftsMap : histRiderShiftsMap;
    const seen = new Set();
    const list = [];
    if (isTodaySelected) {
      for (const r of liveRows) {
        seen.add(r.id);
        const profile = ridersMap.get(r.id) || {};
        if (!isActiveDispatchRider({ id: r.id, ...profile })) continue;
        const updatedMs = toMs(r.updatedAt) || Number(r.updatedAtMs) || toMs(profile.locationUpdatedAt);
        const isFresh = updatedMs > 0 && nowMs - updatedMs <= RIDER_LIVE_WINDOW_MS;
        const lat = r.lat != null ? Number(r.lat) : (profile.currentLatitude != null ? Number(profile.currentLatitude) : null);
        const lng = r.lng != null ? Number(r.lng) : (profile.currentLongitude != null ? Number(profile.currentLongitude) : null);
        const validCoords = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
        const activeOrderId = r.activeOrderId || '';
        const mode = String(r.trackingMode || (activeOrderId ? 'transit' : 'on_duty')).toLowerCase();
        const trackingActive = Boolean(r.trackingActive !== false && isFresh && validCoords);
        const inTransit = trackingActive && (mode === 'transit' || Boolean(activeOrderId));
        const trail = mergeTrailPoints(r.trail, routeHistoryMap.get(r.id));
        const isOnDuty = profile.onDuty !== undefined ? Boolean(profile.onDuty) : Boolean(r.onDuty);
        const rShift = activeShifts[r.id] || null;
        const areas = canonicalAreas(profile.assignedAreas);
        const taskBucket = riderTasksMap.get(r.id) || { pickups: [], deliveries: [], total: 0, activeTask: null };
        const activeTask = taskBucket.activeTask;
        const rawLeg = String(r.activeLeg || '').toLowerCase().trim();
        const activeLeg = activeTask?.leg || rawLeg || (/deliver/i.test(String(r.activeStage || '')) ? 'delivery' : (activeOrderId ? 'pickup' : ''));
        list.push({
          key: `rider:${r.id}`,
          entityType: 'rider',
          id: r.id,
          name: r.riderName || profile.name || 'Rider',
          roleLabel: 'Delivery Rider',
          phone: r.riderPhone || profile.phone || profile.mobile || '',
          areas,
          dailyLoad: taskBucket.total,
          checkInMs: Number(rShift?.check_in_at_ms || 0) || toMs(rShift?.check_in_at),
          shiftStatus: rShift?.status || '',
          shiftDoc: rShift,
          lat: validCoords ? lat : null,
          lng: validCoords ? lng : null,
          distFromHqM: validCoords ? haversineMeters(STORE_HQ.lat, STORE_HQ.lng, lat, lng) : null,
          accuracy: Number.isFinite(Number(r.accuracy)) ? Math.round(Number(r.accuracy)) : null,
          isLive: trackingActive,
          inTransit,
          isOnShift: isOnDuty,
          isOnBreak: false,
          statusBucket: inTransit ? 'in_transit' : trackingActive ? 'rider_live' : isOnDuty ? 'standby' : 'offline',
          statusLabel: inTransit ? `IN TRANSIT · ${fmtAge(updatedMs, nowMs)}` : trackingActive ? 'ON DUTY · LIVE' : isOnDuty ? 'Standby' : 'Offline',
          updatedMs,
          activeOrderId: activeTask?.id || (trackingActive && isOnDuty ? activeOrderId : ''),
          activeOrderNumber: activeTask?.orderNumber || (trackingActive && isOnDuty ? (r.activeOrderNumber || activeOrderId || '') : ''),
          activeStage: activeTask?.status || (trackingActive && isOnDuty ? (r.activeStage || '') : ''),
          activeLeg: activeTask?.leg || (trackingActive && isOnDuty ? activeLeg : ''),
          activeCustomerName: activeTask?.customerName || (trackingActive && isOnDuty ? (r.activeCustomerName || '') : ''),
          activeArea: activeTask?.area || '',
          pickups: taskBucket.pickups,
          deliveries: taskBucket.deliveries,
          pickupCount: taskBucket.pickups.length,
          deliveryCount: taskBucket.deliveries.length,
          partialHistory: profile.partialHistory || null,
          trail,
        });
      }
    }
    for (const [id, profile] of ridersMap.entries()) {
      if (seen.has(id) || !isActiveDispatchRider({ id, ...profile })) continue;
      const histTrail = mergeTrailPoints(routeHistoryMap.get(id));
      const tail = histTrail.length > 0 ? histTrail[histTrail.length - 1] : null;
      const lat = isTodaySelected
        ? (profile.currentLatitude != null ? Number(profile.currentLatitude) : null)
        : (tail ? tail.lat : null);
      const lng = isTodaySelected
        ? (profile.currentLongitude != null ? Number(profile.currentLongitude) : null)
        : (tail ? tail.lng : null);
      const validCoords = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
      const rShift = activeShifts[id] || null;
      const areas = canonicalAreas(profile.assignedAreas);
      const taskBucket = isTodaySelected
        ? (riderTasksMap.get(id) || { pickups: [], deliveries: [], total: 0, activeTask: null })
        : { pickups: [], deliveries: [], total: 0, activeTask: null };
      const activeTask = taskBucket.activeTask;
      list.push({
        key: `rider:${id}`,
        entityType: 'rider',
        id,
        name: profile.name || 'Rider',
        roleLabel: 'Delivery Rider',
        phone: profile.phone || profile.mobile || '',
        areas,
        dailyLoad: taskBucket.total,
        checkInMs: Number(rShift?.check_in_at_ms || 0) || toMs(rShift?.check_in_at),
        shiftStatus: rShift?.status || '',
        shiftDoc: rShift,
        lat: validCoords ? lat : null,
        lng: validCoords ? lng : null,
        distFromHqM: validCoords ? haversineMeters(STORE_HQ.lat, STORE_HQ.lng, lat, lng) : null,
        accuracy: null,
        isLive: false,
        inTransit: false,
        isOnShift: isTodaySelected ? Boolean(profile.onDuty) : Boolean(rShift),
        isOnBreak: false,
        statusBucket: isTodaySelected
          ? (profile.onDuty ? 'standby' : 'offline')
          : (histTrail.length > 0 || rShift ? 'standby' : 'offline'),
        statusLabel: isTodaySelected
          ? (profile.onDuty ? 'Standby' : 'Offline')
          : (histTrail.length > 0 ? `${histTrail.length} pings` : rShift ? 'Worked Shift' : 'No Data'),
        updatedMs: isTodaySelected ? toMs(profile.locationUpdatedAt) : (tail?.tsMs || 0),
        activeOrderId: activeTask?.id || '',
        activeOrderNumber: activeTask?.orderNumber || '',
        activeStage: activeTask?.status || '',
        activeLeg: activeTask?.leg || '',
        activeCustomerName: activeTask?.customerName || '',
        activeArea: activeTask?.area || '',
        pickups: taskBucket.pickups,
        deliveries: taskBucket.deliveries,
        pickupCount: taskBucket.pickups.length,
        deliveryCount: taskBucket.deliveries.length,
        partialHistory: profile.partialHistory || null,
        trail: histTrail,
      });
    }
    return list;
  }, [liveRows, ridersMap, riderShiftsMap, histRiderShiftsMap, routeHistoryMap, riderTasksMap, nowMs, isTodaySelected]);

  const mergedWorkers = useMemo(() => {
    const activeWShifts = isTodaySelected ? todayShiftsMap : histWorkerShiftsMap;
    return workersList
      .filter((w) => w.is_active !== false)
      .map((w) => {
        const shift = activeWShifts.get(w.id) || null;
        const trail = buildWorkerTrail(shift);
        const latestTrail = trail.length > 0 ? trail[trail.length - 1] : null;
        const posSrc =
          shift?.last_location?.lat != null && shift?.last_location?.lng != null
            ? {
                lat: Number(shift.last_location.lat),
                lng: Number(shift.last_location.lng),
                tsMs: toMs(shift.last_location_ms) || toMs(shift.last_location.tsMs) || latestTrail?.tsMs || 0,
                accuracy: Number(shift.last_location.acc ?? shift.last_location.accuracy ?? 0) || null,
              }
            : latestTrail
              ? { lat: latestTrail.lat, lng: latestTrail.lng, tsMs: latestTrail.tsMs, accuracy: latestTrail.accuracy }
              : shift?.check_out_location?.lat != null && shift?.check_out_location?.lng != null
                ? { lat: Number(shift.check_out_location.lat), lng: Number(shift.check_out_location.lng), tsMs: toMs(shift.check_out_at), accuracy: null }
                : shift?.check_in_location?.lat != null && shift?.check_in_location?.lng != null
                  ? { lat: Number(shift.check_in_location.lat), lng: Number(shift.check_in_location.lng), tsMs: toMs(shift.check_in_at), accuracy: null }
                  : null;
        const validCoords =
          posSrc != null && Number.isFinite(posSrc.lat) && Number.isFinite(posSrc.lng) && !(posSrc.lat === 0 && posSrc.lng === 0);
        const updatedMs = validCoords ? posSrc.tsMs : 0;
        const st = String(shift?.status || '').toLowerCase();
        const checkedOut = st === 'checked_out' || st === 'checked_out_stale' || (!st && Boolean(shift?.check_out_at));
        const onBreak = Boolean(shift?.break_start_at && !shift?.break_end_at && !checkedOut && st !== 'reopened');
        const betweenShifts = !checkedOut && (st === 'between_blocks' || st === 'reopened');
        const working = Boolean(shift?.check_in_at && !checkedOut && !onBreak && !betweenShifts);
        const hasFreshGps = validCoords && updatedMs > 0 && nowMs - updatedMs <= WORKER_LIVE_WINDOW_MS && !checkedOut;
        const isLinkedStaff = Boolean(w.linked_staff_uid || w.linked_staff_email);
        const isB2b = Boolean(w.is_b2b || String(w.store_role || '').toLowerCase() === 'b2b_delivery');
        const statusBucket = onBreak
          ? 'on_break'
          : working
            ? (isB2b ? 'worker_b2b' : 'worker_on_shift')
            : betweenShifts
              ? 'between_shifts'
              : 'off_shift';
        const statusLabel = onBreak
          ? 'On Break'
          : working
            ? 'On Shift'
            : betweenShifts
              ? 'Between Shifts'
              : checkedOut
                ? 'Checked Out'
                : 'Off Shift';

        return {
          key: `worker:${w.id}`,
          entityType: 'worker',
          id: w.id,
          name: w.name || w.id,
          roleLabel: workerRoleLabel(w),
          phone: w.phone || w.mobile || '',
          lat: validCoords ? posSrc.lat : null,
          lng: validCoords ? posSrc.lng : null,
          distFromHqM: validCoords ? haversineMeters(STORE_HQ.lat, STORE_HQ.lng, posSrc.lat, posSrc.lng) : null,
          accuracy: validCoords && posSrc.accuracy ? Math.round(posSrc.accuracy) : null,
          isLive: hasFreshGps || working || onBreak,
          hasFreshGps,
          inTransit: false,
          isOnShift: working,
          isOnBreak: onBreak,
          isLinkedStaff,
          statusBucket,
          statusLabel,
          updatedMs,
          workedMins: computeWorkedMins(shift, nowMs),
          bagsProcessed: Number(shift?.bags_processed) || 0,
          trail,
        };
      });
  }, [workersList, todayShiftsMap, histWorkerShiftsMap, isTodaySelected, nowMs]);

  const allTeam = useMemo(() => {
    const rank = {
      in_transit: 0,
      rider_live: 1,
      worker_b2b: 2,
      worker_on_shift: 3,
      on_break: 4,
      between_shifts: 5,
      standby: 6,
      off_shift: 7,
      offline: 8,
    };
    return [...mergedRiders, ...mergedWorkers].sort((a, b) => {
      const ra = rank[a.statusBucket] ?? 9;
      const rb = rank[b.statusBucket] ?? 9;
      if (ra !== rb) return ra - rb;
      if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
      return String(a.name).localeCompare(String(b.name));
    });
  }, [mergedRiders, mergedWorkers]);

  const stats = useMemo(
    () => ({
      liveRiders: mergedRiders.filter((r) => r.isLive).length,
      workersOnShift: mergedWorkers.filter((w) => w.isOnShift).length,
      workersOnBreak: mergedWorkers.filter((w) => w.isOnBreak).length,
      mappedPins: allTeam.filter((x) => x.lat != null && x.lng != null).length,
    }),
    [mergedRiders, mergedWorkers, allTeam],
  );

  const visibleList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTeam.filter((item) => {
      if (entityFilter === 'riders' && item.entityType !== 'rider') return false;
      if (entityFilter === 'workers' && item.entityType !== 'worker') return false;
      if (entityFilter === 'live') {
        const active = item.entityType === 'rider' ? item.isLive : Boolean(item.hasFreshGps || item.isOnShift || item.isOnBreak);
        if (!active) return false;
      }
      if (!showOffline && item.lat == null) return false;
      if (!showOffline && item.statusBucket === 'offline') return false;
      if (!showOffline && item.statusBucket === 'off_shift' && item.lat == null) return false;
      const q = deferredSearch.trim().toLowerCase();
      if (!q) return true;
      return [item.name, item.phone, item.roleLabel, item.activeOrderNumber, item.statusLabel].some((v) =>
        String(v || '').toLowerCase().includes(q),
      );
    });
  }, [allTeam, entityFilter, deferredSearch, showOffline]);

  const focusedItem = useMemo(() => {
    if (focusedKey) {
      const hit = allTeam.find((r) => r.key === focusedKey);
      if (hit) return hit;
    }
    return visibleList.find((r) => r.lat != null && r.lng != null) || visibleList[0] || null;
  }, [focusedKey, allTeam, visibleList]);

  useEffect(() => {
    if (!focusedItem || focusedItem.entityType !== 'rider') return undefined;
    const rid = focusedItem.id;
    if (!rid || readCachedRiderOrders(rid) !== null) return undefined;
    let alive = true;
    setLoadingRiderOrdersId(rid);
    const queryRiderCol = async (colName, field) => {
      try {
        return await getDocs(query(collection(db, colName), where(field, '==', rid), orderBy('updatedAt', 'desc'), limit(60)));
      } catch {
        return getDocs(query(collection(db, colName), where(field, '==', rid), limit(60))).catch(() => ({ docs: [], forEach: () => {} }));
      }
    };
    Promise.all([
      queryRiderCol('cartdetails', 'riderId'),
      queryRiderCol('cartdetails', 'pickupRiderId'),
      queryRiderCol('cartdetails', 'deliveryRiderId'),
      queryRiderCol('hostels_orders', 'riderId'),
      queryRiderCol('hostels_orders', 'pickupRiderId'),
      queryRiderCol('hostels_orders', 'deliveryRiderId'),
    ])
      .then((snaps) => {
        if (!alive) return;
        const byId = new Map();
        for (const s of snaps) {
          s.forEach((d) => byId.set(d.id, { id: d.id, ...(d.data() || {}) }));
        }
        for (const o of openOrders || []) {
          if (o?.id && (o.riderId === rid || o.pickupRiderId === rid || o.deliveryRiderId === rid)) {
            byId.set(o.id, o);
          }
        }
        _riderOrdersCache.set(rid, { at: Date.now(), orders: [...byId.values()] });
        setRiderOrdersVersion((v) => v + 1);
      })
      .catch((err) => {
        if (alive) {
          _riderOrdersCache.set(rid, { at: Date.now(), orders: [] });
          setRiderOrdersVersion((v) => v + 1);
          notify.error(err, { action: 'live_map.load_rider_orders', title: 'Could not load rider stops' });
        }
      })
      .finally(() => {
        if (alive) setLoadingRiderOrdersId('');
      });
    return () => { alive = false; };
  }, [focusedItem?.key, focusedItem?.id, riderOrdersVersion, notify]);

  const focusedChronology = useMemo(() => {
    if (!focusedItem || focusedItem.entityType !== 'rider') return null;
    const cached = readCachedRiderOrders(focusedItem.id) || [];
    return buildRiderRouteChronology({
      dateStr: selectedDate,
      gpsTrail: focusedItem.trail || [],
      shiftDoc: focusedItem.shiftDoc || null,
      orders: cached,
      riderId: focusedItem.id,
      partialHistory: focusedItem.partialHistory || null,
      hq: STORE_HQ,
    });
  }, [focusedItem, selectedDate, riderOrdersVersion]);

  const focusedOrdersByNumber = useMemo(() => {
    const map = new Map();
    if (!focusedItem || focusedItem.entityType !== 'rider' || !focusedItem.id) return map;
    const cached = readCachedRiderOrders(focusedItem.id) || [];
    for (const ord of cached) {
      const ordNum = String(ord?.globalOrderNumber ?? ord?.orderNumber ?? '').trim().replace(/^#/, '');
      if (ordNum && !map.has(ordNum)) map.set(ordNum, ord);
    }
    return map;
  }, [focusedItem, riderOrdersVersion]);

  const panMapToPoint = (lat, lng) => {
    if (lat == null || lng == null) return;
    if (useGoogleMaps && gmapInstanceRef.current) {
      gmapInstanceRef.current.panTo({ lat, lng });
      if ((gmapInstanceRef.current.getZoom() || 0) < 16) gmapInstanceRef.current.setZoom(16);
      return;
    }
    if (mapInstanceRef.current) {
      mapInstanceRef.current.setView([lat, lng], Math.max(mapInstanceRef.current.getZoom(), 16), { animate: true });
    }
  };

  // Initialize Leaflet ONLY when Google Maps is not active (automatic seamless fallback).
  useEffect(() => {
    if (useGoogleMaps) {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        tileLayersRef.current = [];
        markersLayerRef.current = null;
      }
      return undefined;
    }
    const container = mapContainerRef.current;
    if (!container || mapInstanceRef.current) return undefined;
    const map = L.map(container, {
      center: [focusedItem?.lat ?? STORE_HQ.lat, focusedItem?.lng ?? STORE_HQ.lng],
      zoom: focusedItem ? 14 : 13,
      zoomControl: true,
    });
    applyLeafletEsriBasemap(L, map, mapTheme, isDark, tileLayersRef);
    const layer = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    markersLayerRef.current = layer;

    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
      ro.observe(container);
    }
    const t = window.setTimeout(() => map.invalidateSize({ animate: false }), 120);
    return () => {
      window.clearTimeout(t);
      ro?.disconnect();
      tileLayersRef.current = [];
      leafletTeamMarkersRef.current.clear();
      leafletStaticRef.current = null;
      leafletTrailRef.current = null;
      map.remove();
      mapInstanceRef.current = null;
      markersLayerRef.current = null;
    };
  }, [useGoogleMaps]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || useGoogleMaps) return;
    applyLeafletEsriBasemap(L, map, mapTheme, isDark, tileLayersRef);
  }, [mapTheme, isDark, useGoogleMaps]);

  // Initialize Google Maps when key is present and script loaded successfully.
  useEffect(() => {
    if (!useGoogleMaps || !gmapContainerRef.current || !window.google?.maps) return undefined;
    const gmaps = window.google.maps;
    const map = new gmaps.Map(gmapContainerRef.current, {
      center: { lat: focusedItem?.lat ?? STORE_HQ.lat, lng: focusedItem?.lng ?? STORE_HQ.lng },
      zoom: focusedItem ? 14 : 13,
      mapTypeId: resolvedGmapType,
      styles: effectiveMapDark ? GOOGLE_DARK_MAP_STYLES : [],
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
    });
    const traffic = new gmaps.TrafficLayer();
    if (showTraffic) traffic.setMap(map);
    gmapInstanceRef.current = map;
    gmapTrafficRef.current = traffic;
    gmapInfoWinRef.current = new gmaps.InfoWindow();
    return () => {
      gmapOverlaysRef.current.forEach((ov) => { try { ov.setMap(null); } catch { /* ignore */ } });
      gmapOverlaysRef.current = [];
      traffic.setMap(null);
      gmapInstanceRef.current = null;
      gmapTrafficRef.current = null;
      gmapInfoWinRef.current = null;
    };
  }, [useGoogleMaps]);

  useEffect(() => {
    if (!useGoogleMaps || !gmapInstanceRef.current) return;
    gmapInstanceRef.current.setMapTypeId(resolvedGmapType);
    gmapInstanceRef.current.setOptions({
      styles: effectiveMapDark ? GOOGLE_DARK_MAP_STYLES : [],
    });
  }, [useGoogleMaps, resolvedGmapType, effectiveMapDark]);

  useEffect(() => {
    if (!useGoogleMaps || !gmapTrafficRef.current || !gmapInstanceRef.current) return;
    gmapTrafficRef.current.setMap(showTraffic ? gmapInstanceRef.current : null);
  }, [useGoogleMaps, showTraffic]);

  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;

    // Create HQ geofence + marker once per map lifecycle.
    if (!leafletStaticRef.current) {
      const staticGroup = L.layerGroup().addTo(layer);
      L.circle([STORE_HQ.lat, STORE_HQ.lng], {
        radius: HQ_GEOFENCE_METERS,
        color: '#2589f5',
        weight: 1.5,
        opacity: 0.72,
        dashArray: '6 5',
        fillColor: '#58a6ff',
        fillOpacity: 0.1,
      }).addTo(staticGroup);

      const hqIcon = L.divIcon({
        className: 'andes-mgr-hq',
        html: `<div style="background:#14161a;color:#58a6ff;padding:4px 9px;border-radius:999px;font-size:10.5px;font-weight:800;white-space:nowrap;border:2px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,.42);">HQ Store</div>`,
        iconSize: [76, 24],
        iconAnchor: [38, 12],
      });
      L.marker([STORE_HQ.lat, STORE_HQ.lng], { icon: hqIcon })
        .bindTooltip('Andes Dark Store HQ (200m zone)')
        .addTo(staticGroup);
      leafletStaticRef.current = staticGroup;
    }

    const plotList = visibleList.filter((r) => r.lat != null && r.lng != null);
    const coordsByKey = spiderfyPoints(plotList);
    const nextKeys = new Set();
    const existingMarkers = leafletTeamMarkersRef.current;

    const pinColors = (item) => {
      if (item.statusBucket === 'in_transit') return { bg: '#7c3aed', badge: '#ede9fe' };
      if (item.statusBucket === 'rider_live') return { bg: '#2589f5', badge: '#e0f2fe' };
      if (item.statusBucket === 'worker_b2b') return { bg: '#6d28d9', badge: '#ede9fe' };
      if (item.statusBucket === 'worker_on_shift') return { bg: '#0284c7', badge: '#bae6fd' };
      if (item.statusBucket === 'on_break') return { bg: '#d97706', badge: '#fde68a' };
      if (item.entityType === 'worker') return { bg: '#52525b', badge: '#e4e4e7' };
      return { bg: '#3f3f46', badge: '#e4e4e7' };
    };

    for (const item of plotList) {
      nextKeys.add(item.key);
      const [plotLat, plotLng] = coordsByKey.get(item.key) || [item.lat, item.lng];
      const isFocused = focusedItem?.key === item.key;
      const { bg, badge } = pinColors(item);
      const border = isFocused ? '#38bdf8' : '#ffffff';
      const tag = item.entityType === 'worker' ? 'W' : 'R';
      const safeName = escHtml(item.name);
      const safeRole = escHtml(item.roleLabel);
      const safeStatus = escHtml(item.statusLabel);
      const safeOrderNum = escHtml(formatOrderRefDisplay(item.activeOrderNumber, item.activeOrderId) || 'Order');
      const sig = `${bg}|${border}|${isFocused ? 1 : 0}|${item.name}|${item.statusLabel}|${item.dailyLoad || 0}|${riderDailyOrderCap}|${item.activeOrderNumber || ''}|${item.distFromHqM ?? ''}`;
      const zIdx = isFocused ? 500 : item.isLive ? 250 : 100;
      const prev = existingMarkers.get(item.key);

      if (prev) {
        if (prev.lat !== plotLat || prev.lng !== plotLng) {
          prev.marker.setLatLng([plotLat, plotLng]);
          prev.lat = plotLat;
          prev.lng = plotLng;
        }
        if (prev.zIdx !== zIdx) {
          prev.marker.setZIndexOffset(zIdx);
          prev.zIdx = zIdx;
        }
        if (prev.sig === sig) continue;
      }

      const icon = L.divIcon({
        className: 'andes-mgr-team-pin',
        html: `<div style="transform:translate(-50%,-50%) scale(${isFocused ? 1.1 : 1});display:flex;align-items:center;gap:4px;padding:3px 8px 3px 4px;border-radius:999px;background:${bg};color:#ffffff;font-size:10.5px;font-weight:800;white-space:nowrap;border:2.5px solid ${border};box-shadow:0 5px 14px rgba(0,0,0,.38);cursor:pointer;">
          <span style="width:16px;height:16px;border-radius:999px;background:rgba(255,255,255,0.22);color:${badge};font-size:9px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;">${tag}</span>
          <span>${safeName}</span>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      const riderExtra = item.entityType === 'rider'
        ? `<div style="margin-top:3px;">Load: <strong>${item.dailyLoad || 0} / ${riderDailyOrderCap}</strong> (<strong>P:</strong> ${item.pickupCount || 0} · <strong>D:</strong> ${item.deliveryCount || 0})${item.checkInMs ? ` · In ${escHtml(fmtIstTime(item.checkInMs))}` : ''}</div>${item.activeOrderNumber ? `<div style="margin-top:2px;color:${item.activeLeg === 'delivery' ? '#6d28d9' : '#0284c7'};font-weight:700;">${item.activeLeg === 'delivery' ? 'DELIVERY' : 'PICKUP'}: #${safeOrderNum}</div>` : ''}${item.areas?.length ? `<div style="margin-top:2px;color:#52525b;">Areas: ${item.areas.map((a) => escHtml(a)).join(', ')}</div>` : ''}`
        : '';
      const popupHtml = `<div style="font-family:sans-serif;font-size:11.5px;line-height:1.4;color:#09090b;min-width:170px;">
        <strong style="color:#09090b;">${safeName}</strong> <span style="color:#52525b;">(${safeRole})</span>
        <div style="margin-top:2px;color:#0b74cc;font-weight:700;">${safeStatus}${item.distFromHqM != null ? ` · ${escHtml(fmtDist(item.distFromHqM))} from HQ` : ''}</div>
        ${riderExtra}
      </div>`;
      const tooltipText = `${item.name} (${item.roleLabel}) · ${item.statusLabel}${item.entityType === 'rider' ? ` · ${item.dailyLoad || 0}/${riderDailyOrderCap} cap${item.checkInMs ? ` · In ${fmtIstTime(item.checkInMs)}` : ''}` : ''}${item.distFromHqM != null ? ` · ${fmtDist(item.distFromHqM)} from HQ` : ''}`;

      if (prev) {
        prev.marker.setIcon(icon);
        prev.marker.setPopupContent(popupHtml);
        prev.marker.setTooltipContent(tooltipText);
        prev.sig = sig;
      } else {
        const marker = L.marker([plotLat, plotLng], { icon, zIndexOffset: zIdx }).addTo(layer);
        marker.on('click', () => setFocusedKey(item.key));
        marker.bindPopup(popupHtml);
        marker.bindTooltip(tooltipText, { direction: 'top', offset: [0, -14] });
        existingMarkers.set(item.key, { marker, lat: plotLat, lng: plotLng, zIdx, sig });
      }
    }

    for (const [k, entry] of existingMarkers.entries()) {
      if (!nextKeys.has(k)) {
        layer.removeLayer(entry.marker);
        existingMarkers.delete(k);
      }
    }

    if (leafletTrailRef.current) {
      layer.removeLayer(leafletTrailRef.current);
      leafletTrailRef.current = null;
    }

    const chronoPins =
      focusedItem?.entityType === 'rider' && focusedChronology
        ? focusedChronology.events.filter((e) => e.lat != null && e.lng != null)
        : (Array.isArray(focusedItem?.trail) ? focusedItem.trail.map((p) => ({ ...p, pinKind: 'ping', title: String(p.kind || 'ping').replaceAll('_', ' ') })) : []);

    if (chronoPins.length > 0) {
      const trailGroup = L.layerGroup().addTo(layer);
      const trailColor = focusedItem.entityType === 'worker' ? '#0284c7' : '#2589f5';
      const coords = chronoPins.map((p) => [p.lat, p.lng]);
      if (coords.length >= 2) {
        L.polyline(coords, {
          color: trailColor,
          weight: 3.5,
          opacity: 0.86,
          dashArray: '6 6',
        }).addTo(trailGroup);
      }
      chronoPins.forEach((p, idx) => {
        const pc = p.pinKind === 'pickup' ? '#0284c7' : p.pinKind === 'delivery' ? '#7c3aed' : p.pinKind === 'shift' || p.pinKind === 'hq' ? '#14161a' : trailColor;
        const sz = p.pinKind === 'ping' ? 18 : 22;
        const dotIcon = L.divIcon({
          className: 'andes-mgr-trail-dot',
          html: `<div style="width:${sz}px;height:${sz}px;border-radius:999px;background:${pc};color:#ffffff;font-size:9px;font-weight:800;display:flex;align-items:center;justify-content:center;border:1.5px solid #ffffff;box-shadow:0 2px 6px rgba(0,0,0,.34);">${idx + 1}</div>`,
          iconSize: [sz, sz],
          iconAnchor: [sz / 2, sz / 2],
        });
        L.marker([p.lat, p.lng], { icon: dotIcon, zIndexOffset: p.pinKind === 'ping' ? 150 : 320 })
          .bindTooltip(`#${idx + 1} · ${fmtIstTime(Number(p.tsMs) || 0)} · ${p.title || 'ping'}${p.subtitle ? ` · ${p.subtitle}` : ''}`)
          .addTo(trailGroup);
      });
      leafletTrailRef.current = trailGroup;
    }
  }, [visibleList, focusedItem, focusedChronology, useGoogleMaps, riderDailyOrderCap]);

  // Render overlays on Google Maps when active.
  useEffect(() => {
    if (!useGoogleMaps || !gmapInstanceRef.current || !window.google?.maps) return;
    const gmaps = window.google.maps;
    const map = gmapInstanceRef.current;
    gmapOverlaysRef.current.forEach((ov) => { try { ov.setMap(null); } catch { /* ignore */ } });
    const nextOverlays = [];

    const hqCircle = new gmaps.Circle({
      map,
      center: { lat: STORE_HQ.lat, lng: STORE_HQ.lng },
      radius: HQ_GEOFENCE_METERS,
      strokeColor: '#2589f5',
      strokeOpacity: 0.72,
      strokeWeight: 1.5,
      fillColor: '#58a6ff',
      fillOpacity: 0.1,
    });
    nextOverlays.push(hqCircle);

    const hqMarker = new gmaps.Marker({
      map,
      position: { lat: STORE_HQ.lat, lng: STORE_HQ.lng },
      title: 'Andes Dark Store HQ',
      label: { text: 'HQ', color: '#ffffff', fontWeight: '800', fontSize: '10px' },
      icon: {
        path: gmaps.SymbolPath.CIRCLE,
        scale: 13,
        fillColor: '#14161a',
        fillOpacity: 1,
        strokeColor: '#58a6ff',
        strokeWeight: 2,
      },
    });
    nextOverlays.push(hqMarker);

    const plotList = visibleList.filter((r) => r.lat != null && r.lng != null);
    const coordsByKey = spiderfyPoints(plotList);
    const pinBg = (item) => {
      if (item.statusBucket === 'in_transit') return '#7c3aed';
      if (item.statusBucket === 'rider_live') return '#2589f5';
      if (item.statusBucket === 'worker_b2b') return '#6d28d9';
      if (item.statusBucket === 'worker_on_shift') return '#0284c7';
      if (item.statusBucket === 'on_break') return '#d97706';
      return '#52525b';
    };

    for (const item of plotList) {
      const [plotLat, plotLng] = coordsByKey.get(item.key) || [item.lat, item.lng];
      const isFocused = focusedItem?.key === item.key;
      const safeName = escHtml(item.name);
      const safeRole = escHtml(item.roleLabel);
      const safeStatus = escHtml(item.statusLabel);
      const marker = new gmaps.Marker({
        map,
        position: { lat: plotLat, lng: plotLng },
        title: `${item.name} (${item.roleLabel})`,
        label: { text: item.entityType === 'worker' ? 'W' : 'R', color: '#ffffff', fontWeight: '900', fontSize: '10px' },
        icon: {
          path: gmaps.SymbolPath.CIRCLE,
          scale: isFocused ? 14 : 11,
          fillColor: pinBg(item),
          fillOpacity: 1,
          strokeColor: isFocused ? '#38bdf8' : '#ffffff',
          strokeWeight: isFocused ? 3 : 2,
        },
        zIndex: isFocused ? 500 : item.isLive ? 250 : 100,
      });
      marker.addListener('click', () => {
        setFocusedKey(item.key);
        const riderExtra = item.entityType === 'rider'
          ? `<div style="margin-top:3px;">Load: <strong>${item.dailyLoad || 0} / ${riderDailyOrderCap}</strong>${item.checkInMs ? ` · In ${escHtml(fmtIstTime(item.checkInMs))}` : ''}</div>${item.areas?.length ? `<div style="margin-top:2px;color:#52525b;">Areas: ${item.areas.map((a) => escHtml(a)).join(', ')}</div>` : ''}`
          : '';
        gmapInfoWinRef.current?.setContent(
          `<div style="font-family:sans-serif;font-size:12px;line-height:1.4;color:#09090b;min-width:170px;">
            <strong style="color:#09090b;">${safeName}</strong> <span style="color:#52525b;">(${safeRole})</span>
            <div style="margin-top:2px;color:#0b74cc;font-weight:700;">${safeStatus}${item.distFromHqM != null ? ` · ${escHtml(fmtDist(item.distFromHqM))} from HQ` : ''}</div>
            ${riderExtra}
          </div>`,
        );
        gmapInfoWinRef.current?.open(map, marker);
      });
      nextOverlays.push(marker);
    }

    const chronoPins =
      focusedItem?.entityType === 'rider' && focusedChronology
        ? focusedChronology.events.filter((e) => e.lat != null && e.lng != null)
        : (Array.isArray(focusedItem?.trail) ? focusedItem.trail.map((p) => ({ ...p, pinKind: 'ping', title: String(p.kind || 'ping').replaceAll('_', ' ') })) : []);

    if (chronoPins.length > 0) {
      const coords = chronoPins.map((p) => ({ lat: p.lat, lng: p.lng }));
      if (coords.length >= 2) {
        const poly = new gmaps.Polyline({
          map,
          path: coords,
          strokeColor: focusedItem.entityType === 'worker' ? '#0284c7' : '#2589f5',
          strokeOpacity: 0.88,
          strokeWeight: 3.5,
        });
        nextOverlays.push(poly);
      }
      chronoPins.forEach((p, idx) => {
        const pc = p.pinKind === 'pickup' ? '#0284c7' : p.pinKind === 'delivery' ? '#7c3aed' : p.pinKind === 'shift' || p.pinKind === 'hq' ? '#14161a' : '#2589f5';
        nextOverlays.push(
          new gmaps.Marker({
            map,
            position: { lat: p.lat, lng: p.lng },
            title: `#${idx + 1} · ${fmtIstTime(p.tsMs)} · ${p.title || ''}`,
            label: { text: String(idx + 1), color: '#ffffff', fontSize: '9px', fontWeight: 'bold' },
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: p.pinKind === 'ping' ? 8 : 10,
              fillColor: pc,
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 1.5,
            },
            zIndex: p.pinKind === 'ping' ? 160 : 320,
          }),
        );
      });
    }

    gmapOverlaysRef.current = nextOverlays;
  }, [useGoogleMaps, visibleList, focusedItem, focusedChronology, riderDailyOrderCap]);

  useEffect(() => {
    if (!focusedItem || focusedItem.lat == null || focusedItem.lng == null) return;
    if (lastCenteredKeyRef.current === focusedItem.key) return;
    lastCenteredKeyRef.current = focusedItem.key;
    if (useGoogleMaps && gmapInstanceRef.current) {
      gmapInstanceRef.current.panTo({ lat: focusedItem.lat, lng: focusedItem.lng });
      if ((gmapInstanceRef.current.getZoom() || 0) < 15) gmapInstanceRef.current.setZoom(15);
      return;
    }
    const map = mapInstanceRef.current;
    if (!map) return;
    map.setView([focusedItem.lat, focusedItem.lng], Math.max(map.getZoom(), 15), { animate: true });
  }, [focusedItem?.key, useGoogleMaps]);

  const handleFitAll = () => {
    const pts = [
      [STORE_HQ.lat, STORE_HQ.lng],
      ...visibleList.filter((r) => r.lat != null && r.lng != null).map((r) => [r.lat, r.lng]),
    ];
    if (useGoogleMaps && gmapInstanceRef.current && window.google?.maps) {
      if (pts.length <= 1) {
        gmapInstanceRef.current.setCenter({ lat: STORE_HQ.lat, lng: STORE_HQ.lng });
        gmapInstanceRef.current.setZoom(14);
        return;
      }
      const bounds = new window.google.maps.LatLngBounds();
      pts.forEach(([lat, lng]) => bounds.extend({ lat, lng }));
      gmapInstanceRef.current.fitBounds(bounds, 48);
      return;
    }
    const map = mapInstanceRef.current;
    if (!map) return;
    if (pts.length <= 1) {
      map.setView([STORE_HQ.lat, STORE_HQ.lng], 14, { animate: true });
      return;
    }
    map.fitBounds(pts, { padding: [44, 44], maxZoom: 16 });
  };

  const pillClassFor = (item) => {
    if (item.statusBucket === 'in_transit') return 'ck-pill-violet';
    if (item.statusBucket === 'rider_live') return 'ck-pill-blue';
    if (item.statusBucket === 'worker_b2b') return 'ck-pill-violet';
    if (item.statusBucket === 'worker_on_shift') return 'ck-pill-sky';
    if (item.statusBucket === 'on_break') return 'ck-pill-warn';
    return 'ck-pill-neutral';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <TrackingStatusLegend compact />
      {/* Sculpted Bento KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Live Riders</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
            <RollingNumber value={stats.liveRiders} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>12m live window</div>
        </div>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Workers On Shift</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-text)' }}>
            <RollingNumber value={stats.workersOnShift} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Active floor &amp; B2B</div>
        </div>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Workers On Break</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-warn)' }}>
            <RollingNumber value={stats.workersOnBreak} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Timed break active</div>
        </div>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Mapped Pins</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-text)' }}>
            <RollingNumber value={stats.mappedPins} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Riders + workers with GPS</div>
        </div>
      </div>

      {/* Date Selector Strip */}
      <div
        className="ck-bento"
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-accent-2)', marginRight: 4 }}>
            <Calendar size={13} /> Date
          </span>
          <button
            type="button"
            onClick={() => setSelectedDate(todayIst())}
            className={isTodaySelected ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ padding: '5px 11px', fontSize: 12 }}
          >
            Live · Today
          </button>
          <button
            type="button"
            onClick={() => setSelectedDate(yesterdayIst())}
            className={selectedDate === yesterdayIst() ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ padding: '5px 11px', fontSize: 12 }}
          >
            Yesterday
          </button>
          <input
            type="date"
            value={selectedDate}
            min={minDateIst()}
            max={todayIst()}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            className="ck-input tabular"
            style={{ width: 'auto', padding: '5px 10px', fontSize: 12, fontWeight: 600 }}
          />
        </div>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
          {loadingHistoryDate ? 'Loading historical route…' : isTodaySelected ? 'Live telemetry & full-day history' : `Historical route snapshot · ${selectedDate}`}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div
        className="ck-bento"
        style={{
          padding: 12,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            ['all', 'All Team'],
            ['riders', 'Riders'],
            ['workers', 'Workers'],
            ['live', 'Live GPS'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setEntityFilter(key)}
              className={entityFilter === key ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ padding: '6px 12px', fontSize: 12 }}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <div style={{ position: 'relative', width: 230 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rider, worker, role…"
              className="ck-input"
              style={{ paddingLeft: 32, paddingTop: 6, paddingBottom: 6, fontSize: 12 }}
            />
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)', cursor: 'pointer' }}>
            <input type="checkbox" checked={showOffline} onChange={(e) => setShowOffline(e.target.checked)} />
            Show offline / no GPS
          </label>
        </div>
      </div>

      {/* Main Split: Telemetry Roster + Interactive Esri / Google Map */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14, alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 640, overflowY: 'auto', paddingRight: 2 }}>
          {visibleList.length === 0 ? (
            <div className="ck-bento" style={{ padding: 28, textAlign: 'center', fontSize: 13, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
              No riders or workers match this filter right now.
            </div>
          ) : (
            visibleList.map((item) => {
              const isFocused = focusedItem?.key === item.key;
              const trailOpen = expandedTrailKey === item.key;
              const loadPct = Math.min(100, Math.round(((item.dailyLoad || 0) / Math.max(1, riderDailyOrderCap)) * 100));
              const atCap = (item.dailyLoad || 0) >= riderDailyOrderCap;
              const nearCap = (item.dailyLoad || 0) >= riderDailyOrderCap * 0.8;
              return (
                <div
                  key={item.key}
                  className="ck-bento ck-bento-interactive"
                  onClick={() => {
                    if (item.lat != null) {
                      lastCenteredKeyRef.current = '';
                      setFocusedKey(item.key);
                    }
                  }}
                  style={{
                    padding: 13,
                    borderColor: isFocused ? 'var(--ck-accent-border)' : 'var(--ck-border)',
                    background: isFocused ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                    cursor: item.lat != null ? 'pointer' : 'default',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`ck-pill ck-pill-xs ${item.entityType === 'worker' ? 'ck-pill-sky' : 'ck-pill-blue'}`}
                          style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}
                        >
                          {item.entityType === 'worker' ? 'Worker' : 'Rider'}
                        </span>
                        {item.entityType === 'rider' ? (
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openRider(item.id);
                            }}
                          >
                            {item.name}
                          </button>
                        ) : (
                          <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>{item.name}</span>
                        )}
                        <span className={`ck-pill ck-pill-xs ${pillClassFor(item)}`}>
                          {item.statusLabel}
                        </span>
                        {item.isLinkedStaff && (
                          <span className="ck-pill ck-pill-xs ck-pill-violet">
                            Staff Linked
                          </span>
                        )}
                      </div>
                      <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>{item.roleLabel}</span>
                        {item.phone && (
                          <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Phone size={10} /> {maskPhone(item.phone, showRawPhone)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                      <Clock size={11} style={{ color: 'var(--ck-accent-2)' }} />
                      {fmtAge(item.updatedMs, nowMs)}
                    </span>
                  </div>

                  {item.entityType === 'rider' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1, maxWidth: 120, height: 5, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${loadPct}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: atCap ? 'var(--ck-danger-solid)' : nearCap ? 'var(--ck-warn)' : 'var(--ck-accent)',
                            }}
                          />
                        </div>
                        <span className="tabular" style={{ fontSize: 10.5, fontWeight: 700, color: atCap ? 'var(--ck-danger)' : 'var(--ck-text-dim)' }}>
                          {item.dailyLoad || 0} / {riderDailyOrderCap} active
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, fontSize: 10.5, fontWeight: 700 }}>
                        <span className="ck-pill ck-pill-xs ck-pill-sky">
                          Pickup: {item.pickupCount || 0}
                        </span>
                        <span className="ck-pill ck-pill-xs ck-pill-violet">
                          Delivery: {item.deliveryCount || 0}
                        </span>
                        {item.checkInMs > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-blue">
                            In {fmtIstTime(item.checkInMs)}
                          </span>
                        )}
                        {item.areas?.length > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-neutral">
                            {item.areas.slice(0, 2).join(', ')}{item.areas.length > 2 ? ` +${item.areas.length - 2}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {item.entityType === 'rider' && item.activeOrderId && (() => {
                    const isLiveOrder = Boolean(item.isLive || item.inTransit);
                    const isShiftActive = !isLiveOrder && Boolean(item.isOnShift);
                    const isDelivery = item.activeLeg === 'delivery';
                    const legLabel = isLiveOrder
                      ? (isDelivery ? 'LIVE DELIVERY' : 'LIVE PICKUP')
                      : isShiftActive
                        ? (isDelivery ? 'ACTIVE DELIVERY' : 'ACTIVE PICKUP')
                        : (isDelivery ? 'ASSIGNED DELIVERY (OFFLINE)' : 'ASSIGNED PICKUP (OFFLINE)');
                    return (
                    <div
                      style={{
                        borderRadius: 9,
                        border: `1px solid ${!isLiveOrder && !isShiftActive ? 'var(--ck-border-strong)' : isDelivery ? 'var(--ck-violet-border)' : 'var(--ck-accent-border)'}`,
                        background: !isLiveOrder && !isShiftActive ? 'var(--ck-surface-2)' : isDelivery ? 'var(--ck-violet-soft)' : 'var(--ck-accent-soft)',
                        padding: '5px 9px',
                        fontSize: 11,
                        fontWeight: 700,
                        color: !isLiveOrder && !isShiftActive ? 'var(--ck-text-dim)' : isDelivery ? 'var(--ck-violet)' : 'var(--ck-accent-2)',
                      }}
                    >
                      {legLabel} ·{' '}
                      <button
                        type="button"
                        className="ck-link-btn tabular"
                        style={{ color: 'inherit', fontWeight: 700 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openOrderEditor(item.activeOrderId);
                        }}
                      >
                        {(() => { const r = formatOrderRefDisplay(item.activeOrderNumber, item.activeOrderId); return r ? `#${r}` : 'Order'; })()}
                      </button>
                      {item.activeCustomerName ? (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ color: 'var(--ck-text)', fontWeight: 600 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openCustomer({ name: item.activeCustomerName, orderId: item.activeOrderId });
                            }}
                          >
                            {item.activeCustomerName}
                          </button>
                        </>
                      ) : null}
                      {item.activeArea ? ` (${item.activeArea})` : ''}
                    </div>
                    );
                  })()}

                  {item.entityType === 'rider' && ((item.pickups?.length || 0) + (item.deliveries?.length || 0) > 0) && (
                    <div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedTaskKeys((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.key)) next.delete(item.key);
                            else next.add(item.key);
                            return next;
                          });
                        }}
                        style={{ border: 'none', background: 'transparent', color: 'var(--ck-accent-2)', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                      >
                        {expandedTaskKeys.has(item.key)
                          ? 'Hide assigned tasks'
                          : `View tasks (P: ${item.pickups?.length || 0} · D: ${item.deliveries?.length || 0})`}
                      </button>
                      {expandedTaskKeys.has(item.key) && (
                        <div style={{ marginTop: 6, padding: 7, borderRadius: 9, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {[...(item.deliveries || []), ...(item.pickups || [])].map((t) => (
                            <div key={`${t.leg}-${t.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5, background: 'var(--ck-surface)', padding: '5px 8px', borderRadius: 7, border: '1px solid var(--ck-border)' }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                <span className={`ck-pill ck-pill-xs ${t.leg === 'delivery' ? 'ck-pill-violet' : 'ck-pill-sky'}`} style={{ fontSize: 9, padding: '2px 5px' }}>
                                  {t.leg === 'delivery' ? 'DEL' : 'PKP'}
                                </span>
                                <button
                                  type="button"
                                  className="ck-link-btn tabular"
                                  style={{ color: 'var(--ck-text)', fontWeight: 700 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openOrderEditor(t.id);
                                  }}
                                >
                                  {(() => { const r = formatOrderRefDisplay(t.orderNumber, t.id); return r ? `#${r}` : 'Order'; })()}
                                </button>
                                {t.customerName && (
                                  <button
                                    type="button"
                                    className="ck-link-btn"
                                    style={{ color: 'var(--ck-text-dim)' }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openCustomer({ name: t.customerName, orderId: t.id });
                                    }}
                                  >
                                    {t.customerName}
                                  </button>
                                )}
                              </span>
                              <span style={{ color: 'var(--ck-text-muted)', fontSize: 9.5, fontWeight: 600 }}>{t.area || t.status}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {item.entityType === 'worker' && (item.workedMins > 0 || item.bagsProcessed > 0) && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11, fontWeight: 700 }}>
                      <span className="ck-pill ck-pill-xs ck-pill-neutral">
                        Shift: {fmtMins(item.workedMins)}
                      </span>
                      {item.bagsProcessed > 0 && (
                        <span className="ck-pill ck-pill-xs ck-pill-sky">
                          {item.bagsProcessed} bags
                        </span>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
                    <span className="tabular" style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                      {item.lat != null && item.lng != null
                        ? `${fmtDist(item.distFromHqM)} from HQ${item.accuracy != null ? ` · ±${item.accuracy}m` : ''}`
                        : 'No GPS fix yet'}
                    </span>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {item.lat != null && item.lng != null && (
                        <a
                          href={`https://www.google.com/maps?q=${item.lat},${item.lng}`}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="ck-btn-secondary"
                          style={{
                            padding: '3px 8px',
                            fontSize: 11,
                            borderRadius: 7,
                            borderColor: 'var(--ck-accent-border)',
                            background: 'var(--ck-accent-soft)',
                            color: 'var(--ck-accent-2)',
                            textDecoration: 'none',
                          }}
                        >
                          <ExternalLink size={10} /> Maps
                        </a>
                      )}
                      {item.trail.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedTrailKey(trailOpen ? '' : item.key);
                          }}
                          className={trailOpen ? 'ck-btn-primary' : 'ck-btn-secondary'}
                          style={{ padding: '3px 8px', fontSize: 11, borderRadius: 7 }}
                        >
                          <Route size={10} /> Trail ({item.trail.length})
                        </button>
                      )}
                    </div>
                  </div>

                  {trailOpen && item.trail.length > 0 && (
                    <div style={{ marginTop: 4, padding: 8, borderRadius: 9, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', maxHeight: 150, overflowY: 'auto' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                        <span>{item.trail.length} breadcrumbs</span>
                        <a href={buildMapsRouteUrl(item)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--ck-accent-2)', textDecoration: 'none' }}>
                          Full route →
                        </a>
                      </div>
                      {[...item.trail].reverse().map((pt, idx) => (
                        <div key={`${pt.tsMs}-${idx}`} className="tabular" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--ck-text-dim)', padding: '3px 0', borderBottom: idx === item.trail.length - 1 ? 'none' : '1px solid var(--ck-border)' }}>
                          <span style={{ fontWeight: 600 }}>{fmtIstTime(pt.tsMs)} · {String(pt.kind || 'ping').replaceAll('_', ' ')}</span>
                          <span>{fmtDist(haversineMeters(STORE_HQ.lat, STORE_HQ.lng, pt.lat, pt.lng))}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Right: Interactive Esri / Leaflet or Google Map */}
        <div className="ck-bento" style={{ overflow: 'hidden', position: 'sticky', top: 16 }}>
          <div style={{ padding: '12px 14px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <MapPin size={14} style={{ color: 'var(--ck-accent-2)' }} />
                {focusedItem ? (
                  focusedItem.entityType === 'rider' ? (
                    <span>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}
                        onClick={() => openRider(focusedItem.id)}
                      >
                        {focusedItem.name}
                      </button>{' '}
                      · {focusedItem.roleLabel}
                    </span>
                  ) : `${focusedItem.name} · ${focusedItem.roleLabel}`
                ) : 'Store Region Overview (Pune)'}
              </div>
              <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                {focusedItem && focusedItem.lat != null && focusedItem.lng != null
                  ? `${focusedItem.lat.toFixed(5)}, ${focusedItem.lng.toFixed(5)} · ${fmtDist(focusedItem.distFromHqM)} from HQ · ${fmtIstTime(focusedItem.updatedMs)}`
                  : 'Click any rider or worker pin to focus and inspect route chronology'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleFitAll}
                className="ck-btn-secondary"
                style={{ padding: '5px 10px', fontSize: 11.5 }}
              >
                <Maximize2 size={11} /> Fit All
              </button>
              <button
                type="button"
                onClick={() => {
                  setNowMs(Date.now());
                  if (!isTodaySelected) setHistoryRefreshTick((n) => n + 1);
                  if (focusedItem?.entityType === 'rider' && focusedItem.id) {
                    _riderOrdersCache.delete(focusedItem.id);
                    setRiderOrdersVersion((v) => v + 1);
                  }
                }}
                className="ck-btn-secondary"
                style={{ padding: '5px 10px', fontSize: 11.5 }}
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  lastCenteredKeyRef.current = '';
                  if (useGoogleMaps && gmapInstanceRef.current) {
                    gmapInstanceRef.current.panTo({ lat: STORE_HQ.lat, lng: STORE_HQ.lng });
                    gmapInstanceRef.current.setZoom(15);
                  } else {
                    mapInstanceRef.current?.setView([STORE_HQ.lat, STORE_HQ.lng], 15, { animate: true });
                  }
                }}
                className="ck-btn-secondary"
                style={{ padding: '5px 10px', fontSize: 11.5 }}
              >
                <Compass size={11} /> Store HQ
              </button>
              {focusedItem && (
                <a
                  href={buildMapsRouteUrl(focusedItem)}
                  target="_blank"
                  rel="noreferrer"
                  className="ck-btn-primary"
                  style={{ padding: '5px 10px', fontSize: 11.5, textDecoration: 'none' }}
                >
                  <ExternalLink size={11} /> Open Maps
                </a>
              )}
            </div>
          </div>

          <div style={{ position: 'relative', height: 480, width: '100%', background: activeEsriPreset.bgColor, isolation: 'isolate', zIndex: 1 }}>
            {useGoogleMaps ? (
              <div ref={gmapContainerRef} style={{ height: '100%', width: '100%', zIndex: 0 }} />
            ) : (
              <div ref={mapContainerRef} style={{ height: '100%', width: '100%', zIndex: 0 }} />
            )}
            <div
              style={{
                position: 'absolute',
                left: 54,
                top: 12,
                zIndex: 1001,
                borderRadius: 999,
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface-frosted)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                color: 'var(--ck-text)',
                padding: '4px 10px',
                fontSize: 10,
                fontWeight: 700,
                boxShadow: 'var(--ck-shadow-sm)',
              }}
            >
              {useGoogleMaps ? 'Google Maps' : gmapsFailed ? 'Esri / Leaflet (Fallback)' : 'Esri / Leaflet'}
              {!useGoogleMaps ? ` · ${activeEsriPreset.label}` : ''}
            </div>
            <div
              style={{
                position: 'absolute',
                right: 12,
                top: 12,
                zIndex: 1001,
                display: 'flex',
                alignItems: 'center',
                gap: 3,
                flexWrap: 'wrap',
                borderRadius: 10,
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface-frosted)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                padding: 4,
                boxShadow: 'var(--ck-shadow-sm)',
              }}
            >
              <Layers size={11} style={{ color: 'var(--ck-text-muted)', marginLeft: 4, marginRight: 2 }} />
              {MAP_THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMapTheme(opt.id)}
                  style={{
                    borderRadius: 7,
                    border: 'none',
                    padding: '3px 8px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: mapTheme === opt.id ? 'var(--ck-accent)' : 'transparent',
                    color: mapTheme === opt.id ? '#ffffff' : 'var(--ck-text-dim)',
                  }}
                >
                  {opt.label}
                </button>
              ))}
              {useGoogleMaps && (
                <button
                  type="button"
                  onClick={() => setShowTraffic((v) => !v)}
                  style={{
                    borderRadius: 7,
                    border: `1px solid ${showTraffic ? 'var(--ck-accent-border)' : 'transparent'}`,
                    padding: '3px 8px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: showTraffic ? 'var(--ck-accent-soft)' : 'transparent',
                    color: showTraffic ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                  }}
                >
                  Traffic
                </button>
              )}
            </div>
            <div
              style={{
                position: 'absolute',
                left: 12,
                bottom: 12,
                zIndex: 1001,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 9,
                borderRadius: 10,
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface-frosted)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                padding: '6px 10px',
                fontSize: 10.5,
                fontWeight: 600,
                color: 'var(--ck-text)',
                boxShadow: 'var(--ck-shadow-sm)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><i style={{ width: 9, height: 9, borderRadius: 999, background: '#7c3aed', display: 'inline-block' }} />Delivery / Transit</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><i style={{ width: 9, height: 9, borderRadius: 999, background: '#0284c7', display: 'inline-block' }} />Pickup / Worker</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><i style={{ width: 9, height: 9, borderRadius: 999, background: '#2589f5', display: 'inline-block' }} />Rider Live</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><i style={{ width: 9, height: 9, borderRadius: 999, background: '#14161a', border: '1px solid rgba(255,255,255,0.35)', display: 'inline-block' }} />Shift / HQ</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><i style={{ width: 9, height: 9, borderRadius: 999, background: '#d97706', display: 'inline-block' }} />On Break</span>
            </div>
          </div>

          {focusedItem && focusedItem.entityType === 'rider' && focusedChronology && (
            <div style={{ borderTop: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', padding: '12px 14px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>
                    {focusedItem.name} · Route Chronology ({(() => {
                      try {
                        const [y, m, d] = String(selectedDate || '').split('-').map(Number);
                        if (!y || !m || !d) return selectedDate;
                        return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
                      } catch { return selectedDate; }
                    })()})
                  </span>
                  <span className="ck-pill ck-pill-xs ck-pill-neutral">{focusedChronology.events.length} events</span>
                  <span className="ck-pill ck-pill-xs ck-pill-sky">{focusedChronology.pickupsDone} pickups</span>
                  <span className="ck-pill ck-pill-xs ck-pill-violet">{focusedChronology.deliveriesDone} deliveries</span>
                  {focusedChronology.partialDeliveriesDone > 0 && (
                    <span className="ck-pill ck-pill-xs ck-pill-warn">{focusedChronology.partialDeliveriesDone} partial</span>
                  )}
                  <span className="ck-pill ck-pill-xs ck-pill-blue">{focusedChronology.pingCount} pings</span>
                  {focusedChronology.shiftCount > 0 && (
                    <span className="ck-pill ck-pill-xs ck-pill-neutral">{focusedChronology.shiftCount} shifts</span>
                  )}
                  {focusedChronology.otherStopsCount > 0 && (
                    <span className="ck-pill ck-pill-xs ck-pill-neutral">{focusedChronology.otherStopsCount} stops</span>
                  )}
                  <span className="ck-pill ck-pill-xs ck-pill-ok">{focusedChronology.totalKm.toFixed(1)} km</span>
                </div>
                <button
                  type="button"
                  onClick={() => setChronoNewestFirst((v) => !v)}
                  style={{ border: 'none', background: 'transparent', color: 'var(--ck-accent-2)', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                >
                  {chronoNewestFirst ? 'Latest First ↓' : 'Chronological ↑'}
                </button>
              </div>
              {loadingRiderOrdersId === focusedItem.id && (
                <div style={{ marginTop: 5, fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 600 }}>Loading order stops…</div>
              )}
              {focusedChronology.events.length === 0 ? (
                <div style={{ marginTop: 8, padding: 12, borderRadius: 9, border: '1px dashed var(--ck-border-strong)', background: 'var(--ck-surface)', textAlign: 'center', fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                  No GPS pings or order milestones recorded for {focusedItem.name} on {formatShortIstDate(selectedDate) || selectedDate}.
                </div>
              ) : (
                <div style={{ marginTop: 8, maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(chronoNewestFirst ? [...focusedChronology.events].reverse() : focusedChronology.events).map((ev, idx, arr) => {
                    const stepNo = chronoNewestFirst ? arr.length - idx : idx + 1;
                    const dotBg = ev.pinKind === 'pickup' ? '#0284c7' : ev.pinKind === 'delivery' ? '#7c3aed' : ev.pinKind === 'shift' || ev.pinKind === 'hq' ? '#14161a' : '#2589f5';
                    const matchedOrder = ev.orderNumber
                      ? focusedOrdersByNumber.get(String(ev.orderNumber).replace(/^#/, '')) || null
                      : null;
                    return (
                      <div
                        key={`${ev.kind}-${ev.tsMs}-${idx}`}
                        onClick={() => ev.lat != null && ev.lng != null && panMapToPoint(ev.lat, ev.lng)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 9px',
                          borderRadius: 9,
                          border: '1px solid var(--ck-border)',
                          background: 'var(--ck-surface)',
                          cursor: ev.lat != null ? 'pointer' : 'default',
                          fontSize: 11,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <span style={{ width: 20, height: 20, borderRadius: 999, background: dotBg, border: '1px solid rgba(255,255,255,0.22)', color: '#ffffff', fontSize: 9.5, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            {stepNo}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                              {fmtIstTime(ev.tsMs)} ·{' '}
                              {matchedOrder ? (
                                <button
                                  type="button"
                                  className="ck-link-btn tabular"
                                  style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openOrderEditor(matchedOrder.id);
                                  }}
                                >
                                  {ev.title}
                                </button>
                              ) : ev.title}
                            </div>
                            <div style={{ fontSize: 10, color: 'var(--ck-text-dim)' }}>{ev.subtitle}</div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          {ev.segmentMeters > 0 && <span className="tabular" style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 600 }}>+{fmtDist(ev.segmentMeters)}</span>}
                          {ev.lat != null && ev.lng != null && (
                            <a href={`https://www.google.com/maps?q=${ev.lat},${ev.lng}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--ck-accent-2)', fontWeight: 700, textDecoration: 'none' }}>
                              Maps
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
