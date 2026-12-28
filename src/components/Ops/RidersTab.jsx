import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Eye,
  Loader2,
  MapPin,
  Navigation,
  Pencil,
  Phone,
  Radio,
  RefreshCw,
  Route,
  Search,
  Slash,
  Trash2,
  UserCheck,
  UserMinus,
  X,
} from 'lucide-react';
import { collection, deleteDoc, doc, getDocs, limit, onSnapshot, query, runTransaction, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  adminMassReassignRider,
  adminReAutoAssignAll,
  adminUpdateRiderShift,
  assignRiderToOrder,
  auth,
  cancelOrderAsManager,
  changeOrderStatus,
  db,
  functions,
  MANUAL_STATUSES,
  subscribePastDaysAlert,
  subscribeRiderShifts,
  subscribeStoreConfig,
  unassignRiderFromOrder,
  searchOrdersInDatabase,
  maskPhone,
} from '../../firebase';
import { IN_STORE_STATUSES, resolveActiveLegAndRider } from '../../lib/orders';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { ALL_AREA_NAMES, directActivatedMatch, extractOrderCoordinates, normalizeAreaKey, resolveActivatedArea } from '../../lib/puneAreas';
import { classifyOrderDelay, compareDelayedOrders, formatShortIstDate, formatShortIstDateTime } from '../../lib/delayClassification';
import LiveTeamMapTab from './LiveTeamMapTab';
import TrackingStatusLegend from './TrackingStatusLegend';

const CLOSED_ORDER_STATUSES = new Set([
  'delivered',
  'delivered_at_next_door',
  'completed',
  'cancelled',
  'canceled',
  'archived',
  'abandoned',
  'rejected',
  'refunded',
]);

const CLOSED_QUERY_STATUSES = [
  'delivered',
  'Delivered',
  'completed',
  'Completed',
  'cancelled',
  'Cancelled',
  'canceled',
  'delivered_at_next_door',
  'archived',
];

const CANCEL_REASON_PRESETS = [
  'Customer requested cancellation',
  'Duplicate order',
  'Customer unreachable',
  'Outside serviceable area',
  'Wrong address / details',
];

function formatOrderServices(o) {
  const list = [];
  if (Array.isArray(o?.services) && o.services.length > 0) {
    for (const s of o.services) {
      if (typeof s === 'string') list.push(s);
      else if (s && typeof s === 'object') {
        const name = s.name || s.serviceName || s.title || s.service || 'Service';
        const qty = s.quantity ?? s.count ?? s.weight;
        list.push(qty ? `${name} (${qty})` : name);
      }
    }
  } else if (Array.isArray(o?.items) && o.items.length > 0) {
    for (const it of o.items) {
      if (typeof it === 'string') list.push(it);
      else if (it && typeof it === 'object') {
        const name = it.name || it.itemName || it.service || 'Item';
        const qty = it.quantity ?? it.count ?? it.weight;
        list.push(qty ? `${name} × ${qty}` : name);
      }
    }
  } else if (o?.serviceType || o?.service) {
    list.push(String(o.serviceType || o.service));
  }
  return list;
}

function formatOrderTotal(o) {
  const raw = o?.totalAmount ?? o?.totalCost ?? o?.finalAmount ?? o?.amount ?? o?.price ?? o?.total;
  const n = Number(raw);
  return Number.isFinite(n) ? `₹${Math.round(n)}` : '—';
}

function todayIst() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function getOrderAddress(o) {
  const candidates = [
    o?.location?.userEnteredAddress,
    o?.location?.address,
    typeof o?.deliveryAddress === 'string' ? o.deliveryAddress : o?.deliveryAddress?.address || o?.deliveryAddress?.addressLine,
    o?.address,
    o?.formattedAddress,
    o?.pickupAddress,
    o?.customerAddress,
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s) return s;
  }
  return '';
}

function getOrderArea(o) {
  const addr = getOrderAddress(o);
  const coords = extractOrderCoordinates(o, null);
  return (
    resolveActivatedArea({
      areaKey: o?.areaKey || o?.area || '',
      text: addr,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    }) || String(o?.area || '').trim()
  );
}

function getOrderBagCodes(o) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const s = String(v || '').trim().toUpperCase();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  if (Array.isArray(o?.bags)) {
    o.bags.forEach((b) => push(b?.bagCode || b?.short_code || b?.bagId || b?.bag_id || (typeof b === 'string' ? b : '')));
  }
  if (Array.isArray(o?.juteBagIds)) o.juteBagIds.forEach(push);
  if (Array.isArray(o?.receivedJuteBagIds)) o.receivedJuteBagIds.forEach(push);
  return out;
}

function isOrderOverdue(o, refDay) {
  const prio = String(o?.priorityReason || '').toLowerCase();
  if (prio === 'sla_overdue') return true;
  const target = String(o?.dropDate || o?.pickupDate || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(target) && target < refDay) return true;
  return false;
}

function getOrderLeg(o) {
  return resolveActiveLegAndRider(o).leg;
}

function getOrderAssignedRiderId(o) {
  return resolveActiveLegAndRider(o).riderId;
}

function isOrderInStore(o) {
  const st = String(o?.rawStatus || o?.status || o?.zoneStatus || '').toLowerCase().trim();
  return Boolean(st && IN_STORE_STATUSES.has(st));
}

function orderMatchesRiderKeys(o, keySet) {
  if (!o || !keySet || keySet.size === 0) return false;
  return [o.riderId, o.pickupRiderId, o.deliveryRiderId, o?.rider?.id, o?.rider?.riderId]
    .map((v) => String(v || '').trim())
    .some((v) => v && keySet.has(v));
}

const SYSTEM_AREA_SET = new Set(ALL_AREA_NAMES);
const HQ_LAT = 18.4916667;
const HQ_LNG = 73.8190278;
const LIVE_WINDOW_MS = 12 * 60 * 1000;

function toMillis(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.seconds === 'number') return val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1e6);
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'Unknown';
  const sec = Math.floor(ageMs / 1000);
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  if (hr < 24) return remMin > 0 ? `${hr}h ${remMin}m ago` : `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function formatIstTime(ms) {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '—';
  }
}

function normalizeLiveDoc(id, data) {
  if (!data) return null;
  const lat = Number(data.latitude ?? data.lat ?? data.currentLatitude);
  const lng = Number(data.longitude ?? data.lng ?? data.currentLongitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
  const updatedAtMs = Math.max(
    toMillis(data.updatedAt),
    toMillis(data.timestamp),
    toMillis(data.locationUpdatedAt),
    toMillis(data.lastPingAt)
  );
  const rawTrail = Array.isArray(data.trail) ? data.trail : [];
  const trail = rawTrail
    .map((pt) => {
      const pLat = Number(pt?.lat ?? pt?.latitude);
      const pLng = Number(pt?.lng ?? pt?.longitude);
      if (!Number.isFinite(pLat) || !Number.isFinite(pLng) || (pLat === 0 && pLng === 0)) return null;
      return {
        lat: pLat,
        lng: pLng,
        atMs: toMillis(pt?.at ?? pt?.atMs ?? pt?.ts ?? pt?.timestamp),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.atMs - b.atMs);
  return {
    id,
    riderName: data.riderName || data.name || '',
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    updatedAtMs,
    accuracy: Number.isFinite(Number(data.accuracy)) ? Math.round(Number(data.accuracy)) : null,
    activeOrderId: data.activeOrderId || data.orderId || '',
    status: String(data.status || data.mode || '').toLowerCase(),
    isActive: data.isActive !== false && data.signedOut !== true,
    onDuty: data.onDuty === true,
    distanceKm: hasCoords ? haversineKm(HQ_LAT, HQ_LNG, lat, lng) : null,
    trail,
    trailDate: data.trailDate || '',
  };
}

function buildMapsRouteUrl(row) {
  const pts = row.trail || [];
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
  if (row.lat != null && row.lng != null) {
    return `https://www.google.com/maps?q=${row.lat},${row.lng}`;
  }
  return `https://www.google.com/maps?q=${HQ_LAT},${HQ_LNG}`;
}

function canonicalizeRiderAreas(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const canon = directActivatedMatch(raw);
    if (canon && SYSTEM_AREA_SET.has(canon) && !seen.has(canon)) {
      seen.add(canon);
      out.push(canon);
    }
  }
  return out;
}

const errMsg = (e) =>
  e && e.message ? String(e.message).replace(/^.*?:\s(?=[A-Z])/, '') : 'Request failed.';

export default function RidersTab({
  permissions,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
  initialRiderId = '',
  onInitialRiderHandled = null,
  onOpenRiderDispatch = null,
}) {
  const [riders, setRiders] = useState(null);
  const [liveLocationsMap, setLiveLocationsMap] = useState({});
  const [openOrders, setOpenOrders] = useState([]);
  const [allNonClosedOrders, setAllNonClosedOrders] = useState([]);
  const [drawerTab, setDrawerTab] = useState('active'); // active | in_store | upcoming | history
  const [drawerOrderSearch, setDrawerOrderSearch] = useState('');
  const [drawerDbOrders, setDrawerDbOrders] = useState([]);
  const [drawerDbLoading, setDrawerDbLoading] = useState(false);
  const [riderShifts, setRiderShifts] = useState({});
  const [riderDailyOrderCap, setRiderDailyOrderCap] = useState(20);
  const [pastDaysAlert, setPastDaysAlert] = useState(null);
  const [viewMode, setViewMode] = useState('roster'); // roster | live
  const [liveFilter, setLiveFilter] = useState('all'); // all | live | in_transit | on_duty
  const [focusedRiderId, setFocusedRiderId] = useState('');
  const [expandedTrailId, setExpandedTrailId] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [autoAssignConfigOn, setAutoAssignConfigOn] = useState(false);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // all | on_duty | auto_on | no_region
  const [areaFilter, setAreaFilter] = useState('all'); // all | no_area | <canonical area>
  const [drawerRiderId, setDrawerRiderId] = useState('');
  useEffect(() => {
    const target = String(initialRiderId || '').trim();
    if (!target || !riders) return;
    const hit = riders.find(
      (r) => String(r.id) === target || String(r.uid || '') === target || String(r.riderId || '') === target
    );
    if (hit) setDrawerRiderId(hit.id);
    onInitialRiderHandled?.();
  }, [initialRiderId, riders, onInitialRiderHandled]);
  const [reAutoModalOpen, setReAutoModalOpen] = useState(false);
  const [reAutoResetLocks, setReAutoResetLocks] = useState(false);
  const [reAutoResult, setReAutoResult] = useState(null);
  const [reAutoBusy, setReAutoBusy] = useState(false);
  const [massModal, setMassModal] = useState(null); // { fromRiderId }
  const [massMode, setMassMode] = useState('auto_by_area'); // auto_by_area | to_rider
  const [massToRiderId, setMassToRiderId] = useState('');
  const [massSelectedOrderIds, setMassSelectedOrderIds] = useState([]);
  const [massMarkUnavailable, setMassMarkUnavailable] = useState(false);
  const [massResult, setMassResult] = useState(null);
  const [massBusy, setMassBusy] = useState(false);
  const [quickReassignOrder, setQuickReassignOrder] = useState(null); // { order, toRiderId }
  const [quickReassignBusy, setQuickReassignBusy] = useState(false);
  const [quickReassignErr, setQuickReassignErr] = useState('');
  const [expandedOrderId, setExpandedOrderId] = useState('');
  const [unassignTarget, setUnassignTarget] = useState(null);
  const [unassignReason, setUnassignReason] = useState('');
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [statusTarget, setStatusTarget] = useState(null); // { order, nextStatus, reason }
  const [statusBusy, setStatusBusy] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null); // { order, step: 1 | 2, reason }
  const [cancelBusy, setCancelBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // { order, step: 1 | 2, reason, confirmWord }
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const [shiftDraftNote, setShiftDraftNote] = useState('');
  const [shiftBusy, setShiftBusy] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [globalBusy, setGlobalBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editingAreasRider, setEditingAreasRider] = useState(null);
  const [draftAreas, setDraftAreas] = useState([]);
  const [areaSearch, setAreaSearch] = useState('');
  const [savingAreas, setSavingAreas] = useState(false);
  const [editingProfileRider, setEditingProfileRider] = useState(null);
  const [profileForm, setProfileForm] = useState({
    name: '',
    phone: '',
    email: '',
    vehicleNumber: '',
    notes: '',
    password: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState(null);

  const canEditRiders =
    !isViewer && Boolean(isAdmin || isDeveloper || permissions?.canManageRiders);
  const canGlobalAutoAssign =
    !isViewer && Boolean(isAdmin || permissions?.canGlobalAutoAssign);
  const canMassReassign =
    !isViewer && Boolean(isAdmin || permissions?.canMassReassign || permissions?.canGlobalAutoAssign);
  const canEditRiderDetails =
    !isViewer && Boolean(isAdmin || isDeveloper);
  const canDeleteOrders =
    !isViewer && Boolean(isAdmin || permissions?.canDelete);
  const showRawPhone = Boolean(isAdmin || isDeveloper);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'riders'), limit(300)),
        (snap) => {
          setRiders(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        },
        (err) => setError(err?.message || 'Could not load riders.')
      ),
    []
  );

  useEffect(
    () =>
      subscribeStoreConfig(
        (cfg) => {
          setAutoAssignConfigOn(cfg?.autoAssignmentEnabled === true);
          setRiderDailyOrderCap(cfg?.riderDailyOrderCap || 20);
        },
        () => {}
      ),
    []
  );

  useEffect(() => {
    const today = todayIst();
    const unsubShifts = subscribeRiderShifts(today, setRiderShifts, () => {});
    const unsubAlert = subscribePastDaysAlert(today, setPastDaysAlert, () => {});
    let cartList = [];
    let hostelList = [];
    const mergeAndSet = () => {
      const nonClosed = [...cartList, ...hostelList].filter((o) => {
        if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) return false;
        const st = String(o.rawStatus || o.status || o.zoneStatus || '').toLowerCase().trim();
        return !CLOSED_ORDER_STATUSES.has(st);
      });
      setAllNonClosedOrders(nonClosed);
      setOpenOrders(nonClosed.filter((o) => getOrderLeg(o) !== null));
    };
    const unsubCart = onSnapshot(
      query(collection(db, 'cartdetails'), where('status', 'not-in', CLOSED_QUERY_STATUSES)),
      (snap) => {
        cartList = snap.docs.map((d) => ({ id: d.id, _collection: 'cartdetails', ...(d.data() || {}) }));
        mergeAndSet();
      },
      () => {}
    );
    const unsubHostels = onSnapshot(
      query(collection(db, 'hostels_orders'), where('status', 'not-in', CLOSED_QUERY_STATUSES)),
      (snap) => {
        hostelList = snap.docs.map((d) => ({ id: d.id, _collection: 'hostels_orders', ...(d.data() || {}) }));
        mergeAndSet();
      },
      () => {}
    );
    return () => {
      unsubShifts();
      unsubAlert();
      unsubCart();
      unsubHostels();
    };
  }, []);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'rider_live_locations'), limit(300)),
        (snap) => {
          const next = {};
          snap.docs.forEach((d) => {
            const norm = normalizeLiveDoc(d.id, d.data());
            if (norm) next[d.id] = norm;
          });
          setLiveLocationsMap(next);
        },
        () => {}
      ),
    []
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const flashNotice = (msg) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 6000);
  };

  const callFn = (name, payload) =>
    httpsCallable(functions, name)(payload).then((r) => r.data);

  const dispatchRiders = useMemo(
    () =>
      (riders || [])
        .filter((r) => !r.removedAt && r.isActive !== false && r.role !== 'admin' && r.role !== 'riderManager')
        .sort((a, b) => {
          if ((a.onDuty === true) !== (b.onDuty === true)) return a.onDuty === true ? -1 : 1;
          return String(a.name || '').localeCompare(String(b.name || ''));
        }),
    [riders]
  );

  const stats = useMemo(() => {
    const onDutyCount = dispatchRiders.filter((r) => r.onDuty === true).length;
    const eligibleAutoCount = dispatchRiders.filter(
      (r) =>
        r.onDuty === true &&
        r.autoAssignEnabled !== false &&
        canonicalizeRiderAreas(r.assignedAreas).length > 0
    ).length;
    const coveredSet = new Set();
    for (const r of dispatchRiders) {
      for (const a of canonicalizeRiderAreas(r.assignedAreas)) coveredSet.add(a);
    }
    return {
      total: dispatchRiders.length,
      onDutyCount,
      eligibleAutoCount,
      coveredAreasCount: coveredSet.size,
    };
  }, [dispatchRiders]);

  const riderCanonicalIdByKey = useMemo(() => {
    const m = new Map();
    for (const r of dispatchRiders) {
      if (r.id) m.set(String(r.id).trim(), r.id);
      if (r.uid) m.set(String(r.uid).trim(), r.id);
      if (r.riderId) m.set(String(r.riderId).trim(), r.id);
    }
    return m;
  }, [dispatchRiders]);

  const unassignedOpenOrders = useMemo(
    () => openOrders.filter((o) => !getOrderAssignedRiderId(o)),
    [openOrders]
  );

  const overdueOpenOrdersCount = useMemo(() => {
    const today = todayIst();
    return openOrders.filter((o) => classifyOrderDelay(o, { referenceDay: today }).isOperationalDelay).length;
  }, [openOrders]);

  const ordersByRiderId = useMemo(() => {
    const today = todayIst();
    const map = new Map();
    for (const o of openOrders) {
      const rawRid = getOrderAssignedRiderId(o);
      if (!rawRid) continue;
      const rid = riderCanonicalIdByKey.get(rawRid) || rawRid;
      if (!map.has(rid)) map.set(rid, []);
      const delayInfo = classifyOrderDelay(o, { referenceDay: today });
      const leg = getOrderLeg(o);
      const isFuture =
        (leg === 'pickup' && Boolean(delayInfo.pickupDay && delayInfo.pickupDay > today)) ||
        (leg === 'delivery' && Boolean(delayInfo.dropDay && delayInfo.dropDay > today) && !delayInfo.isOperationalDelay);
      map.get(rid).push({
        order: o,
        leg,
        address: getOrderAddress(o),
        area: getOrderArea(o),
        bags: getOrderBagCodes(o),
        overdue: delayInfo.isOperationalDelay,
        isFuture,
        delayInfo,
      });
    }
    for (const list of map.values()) {
      list.sort((a, b) => compareDelayedOrders(a, b) || String(a.leg).localeCompare(String(b.leg)));
    }
    return map;
  }, [openOrders, riderCanonicalIdByKey]);

  const dailyLoadByRiderId = useMemo(() => {
    const map = new Map();
    for (const r of dispatchRiders) {
      const assignedList = ordersByRiderId.get(r.id) || [];
      map.set(r.id, assignedList.length);
    }
    return map;
  }, [dispatchRiders, ordersByRiderId]);

  const filteredRiders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dispatchRiders.filter((r) => {
      const areas = canonicalizeRiderAreas(r.assignedAreas);
      if (filterMode === 'on_duty' && r.onDuty !== true) return false;
      if (filterMode === 'auto_on' && (r.autoAssignEnabled === false || areas.length === 0)) {
        return false;
      }
      if (filterMode === 'no_region' && areas.length > 0) return false;
      if (filterMode === 'overdue') {
        const hasOverdue = (ordersByRiderId.get(r.id) || []).some((x) => x.overdue);
        if (!hasOverdue) return false;
      }
      if (areaFilter === 'no_area' && areas.length > 0) return false;
      if (areaFilter !== 'all' && areaFilter !== 'no_area') {
        const hit = areas.some((a) => normalizeAreaKey(a) === normalizeAreaKey(areaFilter));
        if (!hit) return false;
      }
      if (!q) return true;
      return [r.name, r.phone, r.email, r.riderType, r.linkedWorkerId, ...areas].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [dispatchRiders, filterMode, areaFilter, search]);

  const drawerRider = useMemo(
    () => (drawerRiderId ? dispatchRiders.find((r) => r.id === drawerRiderId) || null : null),
    [drawerRiderId, dispatchRiders]
  );

  // Direct Firestore search fallback inside Rider Profile Drawer (catches exact #3574 / historical orders)
  useEffect(() => {
    if (!drawerRider) {
      setDrawerDbOrders([]);
      setDrawerDbLoading(false);
      return undefined;
    }
    const q = drawerOrderSearch.trim().replace(/^#/, '');
    if (q.length < 2) {
      setDrawerDbOrders([]);
      setDrawerDbLoading(false);
      return undefined;
    }
    let alive = true;
    const timer = window.setTimeout(async () => {
      setDrawerDbLoading(true);
      try {
        const { orders } = await searchOrdersInDatabase(q);
        if (alive) setDrawerDbOrders(Array.isArray(orders) ? orders : []);
      } catch {
        if (alive) setDrawerDbOrders([]);
      } finally {
        if (alive) setDrawerDbLoading(false);
      }
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [drawerRider, drawerOrderSearch]);

  const handleOpenMassReassign = (fromRiderId = '') => {
    const defaultFrom = fromRiderId || dispatchRiders[0]?.id || '';
    setMassModal({ fromRiderId: defaultFrom });
    setMassMode('auto_by_area');
    setMassToRiderId('');
    setMassSelectedOrderIds([]);
    setMassMarkUnavailable(false);
    setMassResult(null);
    setError('');
  };

  const handleConfirmReAutoAssign = async () => {
    if (!canGlobalAutoAssign || reAutoBusy) return;
    setReAutoBusy(true);
    setError('');
    try {
      const res = await adminReAutoAssignAll({ resetManualLocks: reAutoResetLocks });
      setReAutoResult(res || {});
      flashNotice(`Re-Auto Assign complete: ${res?.reassigned ?? 0} reassigned, ${res?.queuedAtCap ?? 0} queued at cap.`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setReAutoBusy(false);
    }
  };

  const handleConfirmMassReassign = async () => {
    if (!canMassReassign || massBusy) return;
    if (!canEditRiders || !massModal?.fromRiderId || massBusy) return;
    if (massMode === 'to_rider' && !massToRiderId) {
      setError('Pick a target rider to move orders to.');
      return;
    }
    setMassBusy(true);
    setError('');
    try {
      const res = await adminMassReassignRider({
        fromRiderId: massModal.fromRiderId,
        mode: massMode,
        toRiderId: massMode === 'to_rider' ? massToRiderId : undefined,
        orderIds: massSelectedOrderIds.length > 0 ? massSelectedOrderIds : undefined,
        markUnavailable: massMarkUnavailable,
      });
      setMassResult(res || {});
      flashNotice(`Moved ${res?.moved ?? 0} order(s). ${res?.queuedAtCap ?? 0} queued at cap.`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setMassBusy(false);
    }
  };

  const handleQuickReassignOrder = async () => {
    if (!quickReassignOrder?.order?.id || !quickReassignOrder?.toRiderId || quickReassignBusy) return;
    const targetRider = dispatchRiders.find((r) => r.id === quickReassignOrder.toRiderId);
    setQuickReassignBusy(true);
    setQuickReassignErr('');
    try {
      await assignRiderToOrder(
        quickReassignOrder.order.id,
        quickReassignOrder.toRiderId,
        targetRider?.name || quickReassignOrder.toRiderId,
        quickReassignOrder.order._collection || 'cartdetails'
      );
      flashNotice(`Order #${quickReassignOrder.order.globalOrderNumber || quickReassignOrder.order.id.slice(-6)} reassigned to ${targetRider?.name || 'Rider'}.`);
      setQuickReassignOrder(null);
    } catch (e) {
      setQuickReassignErr(e?.message || 'Could not reassign order.');
    } finally {
      setQuickReassignBusy(false);
    }
  };

  const handleConfirmUnassignOrder = async () => {
    if (!unassignTarget?.id || unassignBusy) return;
    setUnassignBusy(true);
    setError('');
    try {
      await unassignRiderFromOrder(
        unassignTarget.id,
        unassignReason.trim() || `Unassigned from ${drawerRider?.name || 'rider'} by manager`,
        unassignTarget._collection || 'cartdetails'
      );
      flashNotice(`Order #${unassignTarget.globalOrderNumber || unassignTarget.id.slice(-6)} unassigned and returned to queue.`);
      setUnassignTarget(null);
      setUnassignReason('');
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setUnassignBusy(false);
    }
  };

  const handleConfirmOrderStatus = async () => {
    if (!statusTarget?.order?.id || !statusTarget?.nextStatus || statusBusy) return;
    setStatusBusy(true);
    setError('');
    try {
      await changeOrderStatus(
        statusTarget.order.id,
        statusTarget.nextStatus,
        statusTarget.reason?.trim() || 'Updated from Riders drawer'
      );
      flashNotice(`Order #${statusTarget.order.globalOrderNumber || statusTarget.order.id.slice(-6)} status set to "${statusTarget.nextStatus}".`);
      setStatusTarget(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setStatusBusy(false);
    }
  };

  const handleConfirmCancelOrder = async () => {
    if (!cancelTarget?.order?.id || cancelBusy) return;
    const reason = (cancelTarget.reason || '').trim();
    if (reason.length < 3) {
      setError('Enter a cancellation reason (at least 3 characters).');
      return;
    }
    setCancelBusy(true);
    setError('');
    try {
      await cancelOrderAsManager(
        cancelTarget.order.id,
        reason,
        cancelTarget.order._collection || 'cartdetails'
      );
      flashNotice(`Order #${cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6)} cancelled and removed from rider load.`);
      setCancelTarget(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCancelBusy(false);
    }
  };

  const handleConfirmDeleteOrder = async () => {
    if (!canDeleteOrders || !deleteTarget?.order?.id || deleteBusy) return;
    const reason = (deleteTarget.reason || '').trim();
    if (reason.length < 3) {
      setError('Enter a deletion reason (at least 3 characters).');
      return;
    }
    if (String(deleteTarget.confirmWord || '').trim().toUpperCase() !== 'DELETE') {
      setError('Type "DELETE" to confirm permanent deletion.');
      return;
    }
    setDeleteBusy(true);
    setError('');
    try {
      const o = deleteTarget.order;
      const colName = o._collection || 'cartdetails';
      // Release any linked jute bags and dark store slots first
      try {
        const bagsSnap = await getDocs(query(collection(db, 'jute_bags'), where('current_order_id', '==', o.id)));
        for (const bDoc of bagsSnap.docs) {
          const bData = bDoc.data() || {};
          await setDoc(
            bDoc.ref,
            {
              status: 'unassigned',
              bag_stage: null,
              slot_id: null,
              current_order_id: null,
              current_customer_name: null,
              current_service: null,
              priority_pinned: false,
              priority_pin_note: '',
              updated_at: serverTimestamp(),
            },
            { merge: true }
          );
          if (bData.slot_id) {
            const slotRef = doc(db, 'dark_store_slots', bData.slot_id);
            await runTransaction(db, async (tx) => {
              const sSnap = await tx.get(slotRef);
              if (!sSnap.exists()) return;
              const prevIds = Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : [];
              const nextIds = prevIds.filter((id) => String(id).trim() !== bDoc.id);
              tx.set(slotRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
            }).catch(() => {});
          }
        }
      } catch {}

      const restorePayload = { ...o };
      await deleteDoc(doc(db, colName, String(o.id)));
      await recordManagerDeletionReport(db, auth, {
        category: 'order_delete',
        actionLabel: `Deleted Order #${o.globalOrderNumber || o.id} from Rider Drawer`,
        reason,
        records: [
          {
            id: o.id,
            collection: colName,
            orderNumber: o.globalOrderNumber || o.id,
            customerName: o.userName || o.customerName || '',
            customerMobile: o.userMobile || o.customerNumber || o.phoneNumber || '',
            status: o.status || '',
            riderId: drawerRider?.id || '',
            riderName: drawerRider?.name || '',
            restorePayload,
          },
        ],
      }).catch(() => {});
      flashNotice(`Permanently deleted Order #${o.globalOrderNumber || o.id.slice(-6)} and logged to Deletion Reports.`);
      setDeleteTarget(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleUpdateShiftStatus = async (riderObj, nextStatus) => {
    if (!canEditRiders || !riderObj?.id || shiftBusy) return;
    setShiftBusy(true);
    setError('');
    try {
      const now = Date.now();
      await adminUpdateRiderShift({
        riderId: riderObj.id,
        date: todayIst(),
        status: nextStatus,
        ...(nextStatus === 'checked_in' ? { checkInAtMs: now } : {}),
        ...(nextStatus === 'checked_out' ? { checkOutAtMs: now } : {}),
        note: shiftDraftNote.trim() || undefined,
        syncOnDuty: true,
      });
      setShiftDraftNote('');
      flashNotice(`Updated shift for ${riderObj.name || 'Rider'} → ${nextStatus.replace('_', ' ')}.`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setShiftBusy(false);
    }
  };

  const liveRows = useMemo(() => {
    const seen = new Set();
    const rows = [];
    const pushRow = (riderId, riderObj, liveObj) => {
      seen.add(riderId);
      const fallbackLat = Number(riderObj?.currentLatitude);
      const fallbackLng = Number(riderObj?.currentLongitude);
      const hasFallback =
        Number.isFinite(fallbackLat) && Number.isFinite(fallbackLng) && !(fallbackLat === 0 && fallbackLng === 0);
      const lat = liveObj?.lat ?? (hasFallback ? fallbackLat : null);
      const lng = liveObj?.lng ?? (hasFallback ? fallbackLng : null);
      const updatedAtMs = Math.max(
        liveObj?.updatedAtMs || 0,
        toMillis(riderObj?.locationUpdatedAt)
      );
      const ageMs = updatedAtMs > 0 ? Math.max(0, nowMs - updatedAtMs) : Infinity;
      const isLive = lat != null && lng != null && updatedAtMs > 0 && ageMs <= LIVE_WINDOW_MS && liveObj?.isActive !== false;
      const isOnDuty = riderObj ? riderObj.onDuty === true : Boolean(liveObj?.onDuty);
      const activeOrderId = liveObj?.activeOrderId || '';
      const isTransit =
        isLive &&
        (liveObj?.status === 'in_transit' ||
          liveObj?.status === 'active_transit' ||
          liveObj?.status === 'en_route' ||
          Boolean(activeOrderId));
      const statusBucket = isTransit
        ? 'in_transit'
        : isLive
          ? 'on_duty'
          : isOnDuty
            ? 'standby'
            : 'offline';
      const distanceKm = lat != null && lng != null ? haversineKm(HQ_LAT, HQ_LNG, lat, lng) : null;
      rows.push({
        id: riderId,
        name: riderObj?.name || liveObj?.riderName || 'Rider',
        phone: riderObj?.phone || '',
        email: riderObj?.email || '',
        vehicleNumber: riderObj?.vehicleNumber || '',
        activeOrderCount: Number(riderObj?.activeOrderCount) || 0,
        activeOrderId,
        lat,
        lng,
        updatedAtMs,
        ageMs,
        accuracy: liveObj?.accuracy ?? null,
        distanceKm,
        isLive,
        isTransit,
        isOnDuty,
        statusBucket,
        trail: liveObj?.trail || [],
        trailDate: liveObj?.trailDate || '',
      });
    };

    for (const r of dispatchRiders) {
      pushRow(r.id, r, liveLocationsMap[r.id] || null);
    }
    for (const [id, liveObj] of Object.entries(liveLocationsMap)) {
      if (!seen.has(id) && liveObj.isActive) {
        pushRow(id, null, liveObj);
      }
    }

    const rank = { in_transit: 0, on_duty: 1, standby: 2, offline: 3 };
    return rows.sort((a, b) => {
      if (rank[a.statusBucket] !== rank[b.statusBucket]) return rank[a.statusBucket] - rank[b.statusBucket];
      if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
      return String(a.name).localeCompare(String(b.name));
    });
  }, [dispatchRiders, liveLocationsMap, nowMs]);

  const liveStats = useMemo(() => {
    const liveNow = liveRows.filter((r) => r.isLive).length;
    const inTransit = liveRows.filter((r) => r.statusBucket === 'in_transit').length;
    const onDuty = liveRows.filter((r) => r.statusBucket === 'on_duty').length;
    const offline = liveRows.filter((r) => r.statusBucket === 'offline').length;
    return { liveNow, inTransit, onDuty, offline };
  }, [liveRows]);

  const filteredLiveRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveRows.filter((r) => {
      if (liveFilter === 'live' && !r.isLive) return false;
      if (liveFilter === 'in_transit' && r.statusBucket !== 'in_transit') return false;
      if (liveFilter === 'on_duty' && !r.isOnDuty && r.statusBucket !== 'on_duty') return false;
      if (!q) return true;
      return [r.name, r.phone, r.email, r.vehicleNumber, r.activeOrderId].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [liveRows, liveFilter, search]);

  const activeFocusRow = useMemo(() => {
    if (focusedRiderId) {
      const hit = filteredLiveRows.find((r) => r.id === focusedRiderId && r.lat != null && r.lng != null);
      if (hit) return hit;
    }
    return filteredLiveRows.find((r) => r.lat != null && r.lng != null) || null;
  }, [filteredLiveRows, focusedRiderId]);

  const liveRowById = useMemo(() => {
    const m = new Map();
    for (const row of liveRows) m.set(row.id, row);
    return m;
  }, [liveRows]);

  const areaOwnerMap = useMemo(() => {
    const m = new Map();
    for (const r of dispatchRiders) {
      if (editingAreasRider && r.id === editingAreasRider.id) continue;
      for (const a of canonicalizeRiderAreas(r.assignedAreas)) {
        if (!m.has(a)) m.set(a, r.name || 'Another rider');
      }
    }
    return m;
  }, [dispatchRiders, editingAreasRider]);

  const toggleGlobalAutoAssign = () => {
    if (!canEditRiders || globalBusy) return;
    const next = !autoAssignConfigOn;
    setPendingConfirm({
      title: `Turn System Auto-Assignment ${next ? 'ON' : 'OFF'}?`,
      body: next
        ? 'Turning auto-assignment ON will automatically assign new and eligible orders to on-duty riders matching each area (or nearest configured rider).'
        : 'Turning auto-assignment OFF pauses automatic dispatch for incoming orders until you turn it back ON.',
      confirmLabel: next ? 'Turn ON Auto-Assign' : 'Turn OFF Auto-Assign',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setGlobalBusy(true);
        setError('');
        try {
          await callFn('adminSetAutoAssignment', { enabled: next });
          flashNotice(`System auto-assignment turned ${next ? 'ON' : 'OFF'}.`);
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setGlobalBusy(false);
        }
      },
    });
  };

  const runAutoAssignNow = () => {
    if (!canEditRiders || globalBusy) return;
    setPendingConfirm({
      title: 'Run Auto-Assign Now?',
      body: 'This will scan currently unassigned orders and immediately assign eligible ones to available on-duty riders based on area and proximity.',
      confirmLabel: 'Run Auto-Assign Now',
      tone: 'primary',
      onConfirm: async () => {
        setGlobalBusy(true);
        setError('');
        try {
          const res = await callFn('adminRetryAssignment', {});
          flashNotice(
            `Auto-assign finished: ${res?.assigned ?? 0} assigned, ${res?.remaining ?? 0} waiting.`
          );
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setGlobalBusy(false);
        }
      },
    });
  };

  const toggleRiderDuty = (r) => {
    if (!canEditRiders || busyId) return;
    const next = r.onDuty !== true;
    const name = r.name || 'Rider';
    setPendingConfirm({
      title: `Mark ${name} ${next ? 'On Duty' : 'Off Duty'}?`,
      body: next
        ? `${name} will appear On Duty and become eligible for dispatch and auto-assignment in their configured areas.`
        : `${name} will be marked Off Duty and skipped by automatic rider assignment.`,
      confirmLabel: next ? 'Mark On Duty' : 'Mark Off Duty',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setBusyId(r.id);
        setError('');
        try {
          await callFn('setRiderRole', { riderId: r.id, onDuty: next });
          flashNotice(`${name} marked ${next ? 'On Duty' : 'Off Duty'}.`);
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setBusyId('');
        }
      },
    });
  };

  const toggleRiderAutoAssign = (r) => {
    if (!canEditRiders || busyId) return;
    const next = r.autoAssignEnabled === false;
    const name = r.name || 'Rider';
    setPendingConfirm({
      title: `Turn Auto-Assign ${next ? 'ON' : 'OFF'} for ${name}?`,
      body: next
        ? `Auto-assignment will be enabled for ${name}. Any matching unassigned open orders for today may be assigned to them right away.`
        : `${name} will stop receiving automatic assignments and only take orders you assign manually.`,
      confirmLabel: next ? 'Enable Auto-Assign' : 'Disable Auto-Assign',
      tone: next ? 'primary' : 'amber',
      onConfirm: async () => {
        setBusyId(r.id);
        setError('');
        try {
          const res = await callFn('setRiderRole', { riderId: r.id, autoAssignEnabled: next });
          flashNotice(
            `Auto-assign for ${name}: ${next ? 'Yes' : 'No'}${
              next && res?.assignedOrders > 0 ? ` (${res.assignedOrders} today's open orders assigned)` : ''
            }.`
          );
        } catch (e) {
          setError(errMsg(e));
        } finally {
          setBusyId('');
        }
      },
    });
  };

  const openAreaModal = (r) => {
    setEditingAreasRider(r);
    setDraftAreas(canonicalizeRiderAreas(r.assignedAreas));
    setAreaSearch('');
  };

  const openProfileModal = (r) => {
    setEditingProfileRider(r);
    setProfileForm({
      name: r.name || '',
      phone: r.phone || '',
      email: r.email || '',
      vehicleNumber: r.vehicleNumber || '',
      notes: r.notes || '',
      password: '',
    });
  };

  const saveRiderProfile = async (e) => {
    e.preventDefault();
    if (!editingProfileRider || savingProfile || !canEditRiderDetails) return;
    const cleanName = profileForm.name.trim().replace(/\s+/g, ' ');
    const cleanEmail = profileForm.email.trim().toLowerCase();
    const cleanPhone = profileForm.phone
      .replace(/[\s-]/g, '')
      .replace(/^(\+91|91)(?=\d{10}$)/, '');
    const cleanVehicle = profileForm.vehicleNumber.trim().replace(/\s+/g, ' ').toUpperCase();
    const cleanNotes = profileForm.notes.trim();
    const cleanPassword = profileForm.password;

    if (cleanName.length < 2 || cleanName.length > 60) {
      setError("Enter the rider's name (2 to 60 characters).");
      return;
    }
    if (cleanPhone && !/^[6-9]\d{9}$/.test(cleanPhone)) {
      setError('Enter a valid 10 digit mobile number.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (cleanPassword && (cleanPassword.length < 8 || cleanPassword.length > 64)) {
      setError('The new password must be 8 to 64 characters.');
      return;
    }

    setSavingProfile(true);
    setError('');
    try {
      const payload = {
        riderId: editingProfileRider.id,
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        vehicleNumber: cleanVehicle,
        notes: cleanNotes,
      };
      if (cleanPassword) payload.password = cleanPassword;
      const res = await callFn('adminUpdateRider', payload);
      flashNotice(
        res?.passwordChanged
          ? `Updated ${cleanName}. Password changed and all active Rider App sessions were signed out.`
          : `Updated rider details for ${cleanName}.`
      );
      setEditingProfileRider(null);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setSavingProfile(false);
    }
  };

  const saveAreas = async () => {
    if (!editingAreasRider || savingAreas || !canEditRiders) return;
    setSavingAreas(true);
    setError('');
    try {
      const payload = { riderId: editingAreasRider.id, assignedAreas: draftAreas };
      if (draftAreas.length === 0) payload.autoAssignEnabled = false;
      const res = await callFn('setRiderRole', payload);
      flashNotice(
        `Updated areas for ${editingAreasRider.name || 'Rider'}${
          res?.assignedOrders > 0 ? ` (${res.assignedOrders} open orders assigned)` : ''
        }.`
      );
      setEditingAreasRider(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSavingAreas(false);
    }
  };

  const filteredSystemAreas = useMemo(() => {
    const q = areaSearch.trim().toLowerCase();
    return ALL_AREA_NAMES.filter((name) => !q || name.toLowerCase().includes(q));
  }, [areaSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 12,
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#991b1b',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError('')}
            style={{ border: 'none', background: 'transparent', color: '#991b1b', cursor: 'pointer' }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            color: '#1e3a8a',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {notice}
        </div>
      )}

      {pastDaysAlert && Number(pastDaysAlert.total) > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 16px',
            borderRadius: 14,
            background: '#fff1f2',
            border: '1.5px solid #fda4af',
            color: '#9f1239',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <AlertTriangle size={18} style={{ color: '#be123c', flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 900, color: '#881337' }}>
                Past-Days Overdue Orders Alert · {pastDaysAlert.total} Open ({pastDaysAlert.openPickups || 0} Pickups · {pastDaysAlert.openDeliveries || 0} Deliveries)
              </div>
              <div style={{ fontSize: 12, color: '#9f1239', marginTop: 2 }}>
                {pastDaysAlert.message || `Carry-over orders from earlier days still need action (${pastDaysAlert.status || 'open'}).`}
              </div>
            </div>
          </div>
          {canGlobalAutoAssign && (
            <button
              type="button"
              onClick={() => { setReAutoResult(null); setReAutoResetLocks(false); setReAutoModalOpen(true); }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                borderRadius: 10,
                border: '1px solid #be123c',
                background: '#be123c',
                color: '#ffffff',
                padding: '7px 12px',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={12} /> Re-Auto Assign All
            </button>
          )}
        </div>
      )}

      {/* Top System Auto-Assignment Banner */}
      <div
        className="panel"
        style={{
          padding: 18,
          background: 'linear-gradient(135deg, #eff6ff 0%, #f8fafc 100%)',
          border: '1px solid #bfdbfe',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
        }}
      >
        <div style={{ maxWidth: 640 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Navigation size={17} style={{ color: '#1d4ed8' }} />
            <span style={{ fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
              Area &amp; Proximity Auto-Assignment
            </span>
            <span
              style={{
                borderRadius: 999,
                padding: '2px 10px',
                fontSize: 11,
                fontWeight: 800,
                background: autoAssignConfigOn ? '#1d4ed8' : '#e2e8f0',
                color: autoAssignConfigOn ? '#ffffff' : '#334155',
              }}
            >
              {autoAssignConfigOn ? 'ON' : 'OFF'}
            </span>
          </div>
          <p style={{ marginTop: 6, marginBottom: 0, fontSize: 12.5, color: '#475569', lineHeight: 1.5 }}>
            Backend resolves every order to our 19 system areas and auto-assigns to eligible on-duty riders configured here (or the nearest configured rider by proximity). Riders with no region or Auto-Assign set to No are never auto-assigned.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {canGlobalAutoAssign && (
            <>
              <button
                type="button"
                disabled={globalBusy}
                onClick={() => { setReAutoResult(null); setReAutoResetLocks(false); setReAutoModalOpen(true); }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  borderRadius: 10,
                  border: '1px solid #1d4ed8',
                  background: '#0b1329',
                  color: '#93c5fd',
                  padding: '8px 13px',
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: globalBusy ? 'not-allowed' : 'pointer',
                }}
              >
                <RefreshCw size={13} />
                Re-Auto Assign All
              </button>
              <button
                type="button"
                disabled={globalBusy}
                onClick={runAutoAssignNow}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  borderRadius: 10,
                  border: '1px solid #93c5fd',
                  background: '#ffffff',
                  color: '#1d4ed8',
                  padding: '8px 13px',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: globalBusy ? 'not-allowed' : 'pointer',
                }}
              >
                <RefreshCw size={13} className={globalBusy ? 'spin' : ''} />
                Retry Unassigned
              </button>
              <button
                type="button"
                disabled={globalBusy}
                onClick={toggleGlobalAutoAssign}
                style={{
                  borderRadius: 10,
                  border: 'none',
                  background: autoAssignConfigOn ? '#1e293b' : '#2563eb',
                  color: '#ffffff',
                  padding: '8px 14px',
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: globalBusy ? 'not-allowed' : 'pointer',
                }}
              >
                {autoAssignConfigOn ? 'Turn Auto-Assign OFF' : 'Turn Auto-Assign ON'}
              </button>
            </>
          )}
          {canMassReassign && (
            <button
              type="button"
              disabled={globalBusy || dispatchRiders.length === 0}
              onClick={() => handleOpenMassReassign('')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                borderRadius: 10,
                border: '1px solid #c7d2fe',
                background: '#eef2ff',
                color: '#3730a3',
                padding: '8px 13px',
                fontSize: 12.5,
                fontWeight: 800,
                cursor: globalBusy ? 'not-allowed' : 'pointer',
              }}
            >
              <Route size={13} />
              Mass Reassign
            </button>
          )}
        </div>
      </div>

      {/* View Switcher: Rider Roster vs Live Rider Tracking */}
      <div
        style={{
          display: 'inline-flex',
          alignSelf: 'flex-start',
          gap: 6,
          padding: 4,
          borderRadius: 12,
          border: '1px solid #bfdbfe',
          background: '#eff6ff',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          onClick={() => setViewMode('roster')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            borderRadius: 9,
            border: 'none',
            padding: '7px 14px',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: viewMode === 'roster' ? '#1d4ed8' : 'transparent',
            color: viewMode === 'roster' ? '#ffffff' : '#1e3a8a',
          }}
        >
          <MapPin size={14} />
          Rider Roster &amp; Areas
        </button>
        <button
          type="button"
          onClick={() => setViewMode('live')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            borderRadius: 9,
            border: 'none',
            padding: '7px 14px',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: viewMode === 'live' ? '#1d4ed8' : 'transparent',
            color: viewMode === 'live' ? '#ffffff' : '#1e3a8a',
          }}
        >
          <Radio size={14} />
          Live Rider Tracking
          <span
            style={{
              borderRadius: 999,
              padding: '1px 7px',
              fontSize: 11,
              fontWeight: 800,
              background: viewMode === 'live' ? 'rgba(255,255,255,0.22)' : '#dbeafe',
              color: viewMode === 'live' ? '#ffffff' : '#1e40af',
            }}
          >
            {liveStats.liveNow}
          </span>
        </button>
      </div>

      {viewMode === 'live' ? (
        <>
          <TrackingStatusLegend />
          <LiveTeamMapTab initialEntityFilter="riders" />
        </>
      ) : (
        <>
      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Active Riders</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#0f172a' }}>{stats.total}</div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>{stats.onDutyCount} currently on duty</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Auto-Assign Ready</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#1d4ed8' }}>{stats.eligibleAutoCount}</div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>On duty + regions + Yes</div>
        </div>
        <div className="panel" style={{ padding: 14 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b' }}>Covered System Areas</div>
          <div style={{ marginTop: 4, fontSize: 22, fontWeight: 800, color: '#0f172a' }}>
            {stats.coveredAreasCount} <span style={{ fontSize: 13, color: '#64748b' }}>/ {ALL_AREA_NAMES.length}</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>Rest covered by proximity</div>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', flex: '1 1 360px' }}>
          <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 320 }}>
            <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rider name, phone, area…"
              className="form-input"
              style={{ paddingLeft: 32, margin: 0 }}
            />
          </div>
          <select
            className="form-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter riders by canonical area"
            style={{ width: 'auto', minWidth: 165, margin: 0, fontWeight: 700, fontSize: 12.5 }}
          >
            <option value="all">All Areas (19)</option>
            <option value="no_area">No Area Assigned</option>
            {ALL_AREA_NAMES.map((areaName) => (
              <option key={areaName} value={areaName}>{areaName}</option>
            ))}
          </select>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            ['all', 'All'],
            ['on_duty', 'On Duty'],
            ['auto_on', 'Auto-Assign Ready'],
            ['overdue', `Overdue (${overdueOpenOrdersCount})`],
            ['no_region', 'No Region'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterMode(key)}
              style={{
                borderRadius: 9,
                border: filterMode === key ? '1px solid #2563eb' : '1px solid #e2e8f0',
                background: filterMode === key ? '#eff6ff' : '#ffffff',
                color: filterMode === key ? '#1d4ed8' : '#475569',
                padding: '6px 12px',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Riders Table */}
      {unassignedOpenOrders.length > 0 && (
        <div
          style={{
            marginBottom: 12,
            padding: '10px 14px',
            borderRadius: 12,
            border: '1px solid #93c5fd',
            background: '#eff6ff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 800, color: '#1e3a8a' }}>
            Unassigned Open Orders: {unassignedOpenOrders.length} ({overdueOpenOrdersCount} overdue across fleet)
          </span>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: '#1d4ed8' }}>
            {unassignedOpenOrders.slice(0, 6).map((o) => `#${o.globalOrderNumber || o.id.slice(-6).toUpperCase()}`).join(' · ')}
            {unassignedOpenOrders.length > 6 ? ` +${unassignedOpenOrders.length - 6} more` : ''}
          </span>
        </div>
      )}

      <div className="panel" style={{ overflowX: 'auto' }}>
        {riders === null ? (
          <div className="loading-state" style={{ padding: 32 }}>
            <Loader2 size={18} className="spin" />
            <span>Loading riders…</span>
          </div>
        ) : filteredRiders.length === 0 ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 13, color: '#64748b', fontWeight: 600 }}>
            No matching riders found.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #e2e8f0', background: '#f8fafc', fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#64748b' }}>
                <th style={{ padding: '12px 14px' }}>Rider</th>
                <th style={{ padding: '12px 14px' }}>Duty</th>
                <th style={{ padding: '12px 14px' }}>System Areas (19 max)</th>
                <th style={{ padding: '12px 14px' }}>Auto-Assign (Yes / No)</th>
                <th style={{ padding: '12px 14px', textAlign: 'right' }}>Manage</th>
              </tr>
            </thead>
            <tbody>
              {filteredRiders.map((r) => {
                const areas = canonicalizeRiderAreas(r.assignedAreas);
                const autoToggleOn = r.autoAssignEnabled !== false;
                const willReceiveAuto = autoToggleOn && r.onDuty === true && areas.length > 0;
                const isBusy = busyId === r.id;
                const assignedList = ordersByRiderId.get(r.id) || [];
                const activeAssigned = assignedList.filter((x) => !x.isFuture);
                const pickupCount = assignedList.filter((x) => x.leg === 'pickup').length;
                const deliveryCount = assignedList.filter((x) => x.leg === 'delivery').length;
                const todayPickupCount = activeAssigned.filter((x) => x.leg === 'pickup' && !x.delayInfo?.isOperationalDelay).length;
                const todayDeliveryCount = activeAssigned.filter((x) => x.leg === 'delivery' && !x.delayInfo?.isOperationalDelay).length;
                const upcomingCount = assignedList.length - activeAssigned.length;
                const delayedCount = activeAssigned.filter((x) => x.delayInfo?.isOperationalDelay).length;
                const dailyLoad = dailyLoadByRiderId.get(r.id) || 0;
                const loadPct = Math.min(100, Math.round((dailyLoad / Math.max(1, riderDailyOrderCap)) * 100));
                const rShift = riderShifts[r.id] || null;
                const rType = String(r.riderType || 'b2c').toLowerCase();
                return (
                  <tr
                    key={r.id}
                    onClick={() => setDrawerRiderId(r.id)}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      cursor: 'pointer',
                      background: drawerRiderId === r.id ? '#eff6ff' : 'transparent',
                    }}
                  >
                    <td style={{ padding: '12px 14px', minWidth: 230 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 800, color: '#0f172a' }}>{r.name || 'Rider'}</span>
                        {(rType === 'b2b' || rType === 'both') && (
                          <span style={{ borderRadius: 6, background: '#eef2ff', border: '1px solid #c7d2fe', color: '#3730a3', padding: '1px 6px', fontSize: 10, fontWeight: 800, textTransform: 'uppercase' }}>
                            {rType === 'both' ? 'B2C+B2B' : 'B2B'}
                          </span>
                        )}
                        {r.linkedWorkerId && (
                          <span style={{ borderRadius: 6, background: '#e0f2fe', border: '1px solid #bae6fd', color: '#075985', padding: '1px 6px', fontSize: 10, fontWeight: 800 }}>
                            Worker Linked
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span className="tabular">{maskPhone(r.phone, showRawPhone) || r.email || '—'} · {activeAssigned.length} active</span>
                        {upcomingCount > 0 && (
                          <span style={{ borderRadius: 999, background: '#e0f2fe', color: '#0369a1', padding: '1px 6px', fontSize: 10, fontWeight: 800 }}>
                            {upcomingCount} upcoming
                          </span>
                        )}
                        {delayedCount > 0 && (
                          <span style={{ borderRadius: 999, background: '#fee2e2', color: '#be123c', padding: '1px 6px', fontSize: 10, fontWeight: 800 }}>
                            {delayedCount} delayed
                          </span>
                        )}
                      </div>
                      <div style={{ marginTop: 5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <div style={{ width: 92, height: 6, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${loadPct}%`,
                              height: '100%',
                              background: dailyLoad >= riderDailyOrderCap ? '#be123c' : dailyLoad >= riderDailyOrderCap * 0.8 ? '#d97706' : '#1d4ed8',
                            }}
                          />
                        </div>
                        <span style={{ fontSize: 10.5, fontWeight: 800, color: dailyLoad >= riderDailyOrderCap ? '#be123c' : '#1e3a8a' }}>
                          {dailyLoad} / {riderDailyOrderCap} cap
                        </span>
                        <span style={{ borderRadius: 999, border: '1px solid #7dd3fc', background: '#e0f2fe', color: '#0369a1', padding: '1px 7px', fontSize: 10, fontWeight: 800 }}>
                          Today P:{todayPickupCount} / All:{pickupCount}
                        </span>
                        <span style={{ borderRadius: 999, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#3730a3', padding: '1px 7px', fontSize: 10, fontWeight: 800 }}>
                          Today D:{todayDeliveryCount} / All:{deliveryCount}
                        </span>
                        {rShift?.status && (
                          <span style={{ borderRadius: 999, background: rShift.status === 'checked_in' ? '#dbeafe' : '#f1f5f9', color: rShift.status === 'checked_in' ? '#1e40af' : '#475569', padding: '1px 7px', fontSize: 10, fontWeight: 800 }}>
                            {rShift.status === 'checked_in' ? `In ${formatIstTime(rShift.check_in_at_ms || toMillis(rShift.check_in_at))}` : `Out ${formatIstTime(rShift.check_out_at_ms || toMillis(rShift.check_out_at))}`}
                          </span>
                        )}
                      </div>
                      {(() => {
                        const liveRow = liveRowById.get(r.id);
                        if (!liveRow || !liveRow.updatedAtMs) return null;
                        return (
                          <div style={{ marginTop: 4 }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                borderRadius: 999,
                                border: liveRow.isLive ? '1px solid #93c5fd' : '1px solid #cbd5e1',
                                background: liveRow.isLive ? '#eff6ff' : '#f1f5f9',
                                color: liveRow.isLive ? '#1d4ed8' : '#475569',
                                padding: '1px 7px',
                                fontSize: 10.5,
                                fontWeight: 700,
                              }}
                            >
                              <Radio size={10} />
                              GPS {formatAge(liveRow.ageMs)}
                              {liveRow.distanceKm != null ? ` · ${liveRow.distanceKm.toFixed(1)} km` : ''}
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      {canEditRiders ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => toggleRiderDuty(r)}
                          style={{
                            borderRadius: 999,
                            border: r.onDuty ? '1px solid #93c5fd' : '1px solid #cbd5e1',
                            background: r.onDuty ? '#dbeafe' : '#f1f5f9',
                            color: r.onDuty ? '#1e40af' : '#475569',
                            padding: '4px 11px',
                            fontSize: 11,
                            fontWeight: 800,
                            cursor: isBusy ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </button>
                      ) : (
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: r.onDuty ? '#1e40af' : '#64748b' }}>
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', minWidth: 220 }}>
                      {areas.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {areas.map((a) => (
                            <span
                              key={a}
                              style={{
                                borderRadius: 7,
                                border: '1px solid #dbeafe',
                                background: '#eff6ff',
                                color: '#1e40af',
                                padding: '2px 8px',
                                fontSize: 11,
                                fontWeight: 700,
                              }}
                            >
                              {a}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            borderRadius: 7,
                            background: '#fffbeb',
                            border: '1px solid #fde68a',
                            color: '#b45309',
                            padding: '2px 8px',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          <AlertTriangle size={11} /> No region (not auto-assigned)
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                        {canEditRiders ? (
                          <div
                            style={{
                              display: 'inline-flex',
                              borderRadius: 9,
                              border: '1px solid #cbd5e1',
                              background: '#f8fafc',
                              padding: 2,
                            }}
                          >
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => !autoToggleOn && toggleRiderAutoAssign(r)}
                              style={{
                                borderRadius: 7,
                                border: 'none',
                                padding: '4px 10px',
                                fontSize: 11,
                                fontWeight: 800,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: autoToggleOn ? '#2563eb' : 'transparent',
                                color: autoToggleOn ? '#ffffff' : '#64748b',
                              }}
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => autoToggleOn && toggleRiderAutoAssign(r)}
                              style={{
                                borderRadius: 7,
                                border: 'none',
                                padding: '4px 10px',
                                fontSize: 11,
                                fontWeight: 800,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: !autoToggleOn ? '#334155' : 'transparent',
                                color: !autoToggleOn ? '#ffffff' : '#64748b',
                              }}
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontWeight: 800, color: autoToggleOn ? '#1d4ed8' : '#475569' }}>
                            {autoToggleOn ? 'Yes' : 'No'}
                          </span>
                        )}
                        <span style={{ fontSize: 10.5, color: willReceiveAuto ? '#1d4ed8' : '#64748b', fontWeight: 600 }}>
                          {areas.length === 0
                            ? 'Skipped (no region)'
                            : !autoToggleOn
                              ? 'Manual only'
                              : r.onDuty
                                ? 'Receiving auto-assign'
                                : 'Off duty'}
                        </span>
                      </div>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {onOpenRiderDispatch && (
                          <button
                            type="button"
                            onClick={() => onOpenRiderDispatch(r.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              borderRadius: 9,
                              border: '1px solid #93c5fd',
                              background: '#eff6ff',
                              color: '#1e3a8a',
                              padding: '6px 10px',
                              fontSize: 11.5,
                              fontWeight: 800,
                              cursor: 'pointer',
                            }}
                          >
                            Dispatch
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDrawerRiderId(r.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            borderRadius: 9,
                            border: '1px solid #1d4ed8',
                            background: '#1d4ed8',
                            color: '#ffffff',
                            padding: '6px 11px',
                            fontSize: 11.5,
                            fontWeight: 800,
                            cursor: 'pointer',
                          }}
                        >
                          View Orders ({assignedList.length})
                        </button>
                        {canEditRiderDetails && (
                          <button
                            type="button"
                            onClick={() => openProfileModal(r)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              borderRadius: 9,
                              border: '1px solid #cbd5e1',
                              background: '#ffffff',
                              color: '#1e293b',
                              padding: '6px 11px',
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Pencil size={12} />
                            Edit Details
                          </button>
                        )}
                        {canEditRiders && (
                          <button
                            type="button"
                            onClick={() => openAreaModal(r)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              borderRadius: 9,
                              border: '1px solid #bfdbfe',
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              padding: '6px 11px',
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <MapPin size={12} />
                            Edit Areas
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}

      {/* Admin / Dev Rider Profile Edit Modal */}
      {editingProfileRider && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 65,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => !savingProfile && setEditingProfileRider(null)}
        >
          <form
            className="panel"
            style={{ width: '100%', maxWidth: 500, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={saveRiderProfile}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                  <Pencil size={15} style={{ color: '#2563eb' }} />
                  <span>Edit Rider Details · {editingProfileRider.name || 'Rider'}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: '#64748b' }}>
                  Update rider name, mobile, login email, vehicle info, notes, or password.
                </p>
              </div>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => setEditingProfileRider(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                <div>
                  <label className="form-label">Full Name *</label>
                  <input
                    className="form-input"
                    required
                    maxLength={60}
                    value={profileForm.name}
                    onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Mobile Number</label>
                  <input
                    className="form-input"
                    inputMode="numeric"
                    placeholder="10 digits"
                    value={profileForm.phone}
                    onChange={(e) => setProfileForm((p) => ({ ...p, phone: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Email (Login) *</label>
                  <input
                    type="email"
                    className="form-input"
                    required
                    maxLength={120}
                    value={profileForm.email}
                    onChange={(e) => setProfileForm((p) => ({ ...p, email: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="form-label">Vehicle Number</label>
                  <input
                    className="form-input"
                    maxLength={30}
                    placeholder="e.g. MH12 AB 1234"
                    value={profileForm.vehicleNumber}
                    onChange={(e) => setProfileForm((p) => ({ ...p, vehicleNumber: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="form-label">Notes (optional)</label>
                <input
                  className="form-input"
                  maxLength={300}
                  placeholder="Optional note for admin/ops"
                  value={profileForm.notes}
                  onChange={(e) => setProfileForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>

              {isAdmin && (
                <div style={{ borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: '#92400e', lineHeight: 1.4 }}>
                    Admin Password Reset: Entering a new password signs out all active Rider App sessions immediately.
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    className="form-input"
                    maxLength={64}
                    placeholder="New password (leave blank to keep current)"
                    value={profileForm.password}
                    onChange={(e) => setProfileForm((p) => ({ ...p, password: e.target.value }))}
                  />
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => setEditingProfileRider(null)}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="btn-primary"
                  style={{ padding: '8px 18px', fontSize: 12.5 }}
                >
                  {savingProfile ? 'Saving…' : 'Save Details'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Strict 19-System-Area Picker Modal */}
      {editingAreasRider && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => !savingAreas && setEditingAreasRider(null)}
        >
          <div
            className="panel"
            style={{ width: '100%', maxWidth: 540, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                  <UserCheck size={16} style={{ color: '#2563eb' }} />
                  <span>Assign System Areas · {editingAreasRider.name}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: '#64748b' }}>
                  Only our 19 system areas are selectable. Uncovered areas route to the nearest auto-assign rider by proximity.
                </p>
              </div>
              <button
                type="button"
                disabled={savingAreas}
                onClick={() => setEditingAreasRider(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                className="form-input"
                value={areaSearch}
                onChange={(e) => setAreaSearch(e.target.value)}
                placeholder="Search system area…"
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, maxHeight: 250, overflowY: 'auto', padding: 10, borderRadius: 12, border: '1px solid #e2e8f0', background: '#f8fafc' }}>
                {filteredSystemAreas.map((areaName) => {
                  const selected = draftAreas.some(
                    (a) => normalizeAreaKey(a) === normalizeAreaKey(areaName)
                  );
                  const otherOwner = areaOwnerMap.get(areaName);
                  const locked = Boolean(otherOwner && !selected);
                  return (
                    <button
                      key={areaName}
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        setDraftAreas((prev) =>
                          selected
                            ? prev.filter((a) => normalizeAreaKey(a) !== normalizeAreaKey(areaName))
                            : [...prev, areaName]
                        );
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        borderRadius: 9,
                        padding: '6px 11px',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: locked ? 'not-allowed' : 'pointer',
                        border: selected
                          ? '1px solid #2563eb'
                          : '1px solid #cbd5e1',
                        background: selected
                          ? '#2563eb'
                          : locked
                            ? '#e2e8f0'
                            : '#ffffff',
                        color: selected
                          ? '#ffffff'
                          : locked
                            ? '#94a3b8'
                            : '#1e293b',
                      }}
                    >
                      {selected && <Check size={12} />}
                      <span>{areaName}</span>
                      {locked && <span style={{ fontSize: 10.5 }}>· {otherOwner}</span>}
                    </button>
                  );
                })}
              </div>

              {draftAreas.length === 0 && (
                <div style={{ borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', padding: '8px 12px', fontSize: 12, fontWeight: 700, color: '#b45309' }}>
                  No system region selected: this rider will NOT receive auto-assigned orders.
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={() => setDraftAreas([])}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Clear Regions
                </button>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={saveAreas}
                  className="btn-primary"
                  style={{ padding: '8px 18px', fontSize: 12.5 }}
                >
                  {savingAreas ? 'Saving…' : 'Save Areas'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rider Assigned Orders Slide-Over Drawer (Strictly Bluish) */}
      {drawerRider && (() => {
        const dAreas = canonicalizeRiderAreas(drawerRider.assignedAreas);
        const dKeySet = new Set(
          [drawerRider.id, drawerRider.uid, drawerRider.riderId].map((v) => String(v || '').trim()).filter(Boolean)
        );
        const today = todayIst();
        const wrapOrderForDrawer = (o) => {
          const delayInfo = classifyOrderDelay(o, { referenceDay: today });
          const leg = getOrderLeg(o);
          const isFuture =
            (leg === 'pickup' && Boolean(delayInfo.pickupDay && delayInfo.pickupDay > today)) ||
            (leg === 'delivery' && Boolean(delayInfo.dropDay && delayInfo.dropDay > today) && !delayInfo.isOperationalDelay);
          return {
            order: o,
            leg,
            address: getOrderAddress(o),
            area: getOrderArea(o),
            bags: getOrderBagCodes(o),
            overdue: delayInfo.isOperationalDelay,
            isFuture,
            delayInfo,
          };
        };
        const dOrders = ordersByRiderId.get(drawerRider.id) || [];
        const dInStore = allNonClosedOrders
          .filter((o) => isOrderInStore(o) && orderMatchesRiderKeys(o, dKeySet))
          .map(wrapOrderForDrawer);
        const dHistoryMap = new Map();
        [...dOrders, ...dInStore].forEach((x) => dHistoryMap.set(x.order.id, x));
        drawerDbOrders.forEach((o) => {
          if (orderMatchesRiderKeys(o, dKeySet) && !dHistoryMap.has(o.id)) {
            dHistoryMap.set(o.id, wrapOrderForDrawer(o));
          }
        });
        const dHistory = [...dHistoryMap.values()];
        const dQ = drawerOrderSearch.trim().toLowerCase().replace(/^#/, '');
        const matchDrawerQ = (x) => {
          if (!dQ) return true;
          const o = x.order || {};
          return [
            o.globalOrderNumber,
            o.id,
            o.userName,
            o.customerName,
            o.userMobile,
            o.customerNumber,
            x.area,
            x.address,
            ...(x.bags || []),
          ].some((v) => String(v || '').toLowerCase().includes(dQ));
        };
        const dPickups = dOrders.filter((x) => x.leg === 'pickup' && !x.isFuture && matchDrawerQ(x)).sort(compareDelayedOrders);
        const dDeliveries = dOrders.filter((x) => x.leg === 'delivery' && !x.isFuture && matchDrawerQ(x)).sort(compareDelayedOrders);
        const dInStoreFiltered = dInStore.filter(matchDrawerQ);
        const dUpcoming = dOrders
          .filter((x) => x.isFuture && matchDrawerQ(x))
          .sort((a, b) =>
            String(a.delayInfo?.pickupDay || a.delayInfo?.dropDay || '').localeCompare(
              String(b.delayInfo?.pickupDay || b.delayInfo?.dropDay || '')
            )
          );
        const dHistoryFiltered = dHistory.filter(matchDrawerQ);
        const dLoad = dailyLoadByRiderId.get(drawerRider.id) || 0;
        const dLoadPct = Math.min(100, Math.round((dLoad / Math.max(1, riderDailyOrderCap)) * 100));
        const dShift = riderShifts[drawerRider.id] || null;
        const dType = String(drawerRider.riderType || 'b2c').toLowerCase();
        const renderDrawerCard = ({ order: o, address, area, bags: oBags, overdue, isFuture, delayInfo }) => {
          const isExpanded = expandedOrderId === o.id;
          const services = formatOrderServices(o);
          const totalLabel = formatOrderTotal(o);
          const phone = o.userMobile || o.customerNumber || o.phoneNumber || '';
          const pSlot = o.pickupSlot || (typeof o.pickupTime === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(o.pickupTime) ? o.pickupTime : '');
          const dSlot = o.dropSlot || (typeof o.dropTime === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(o.dropTime) ? o.dropTime : '');
          const badgeColors = isFuture
            ? { bg: '#0284c7', fg: '#ffffff', label: `UPCOMING · ${formatShortIstDate(delayInfo?.pickupDay || delayInfo?.dropDay)}` }
            : delayInfo?.category === 'pickup_delay'
              ? { bg: '#be123c', fg: '#ffffff', label: `Pickup Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
              : delayInfo?.category === 'processing_delay'
                ? { bg: '#b45309', fg: '#ffffff', label: `Processing Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
                : delayInfo?.category === 'delivery_delay'
                  ? { bg: '#c2410c', fg: '#ffffff', label: `Delivery Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
                  : delayInfo?.isCustomerHold
                    ? { bg: '#312e81', fg: '#e0e7ff', label: delayInfo.delayText }
                    : null;
          return (
            <div
              key={`${o._collection || 'cartdetails'}-${o.id}`}
              style={{
                background: delayInfo?.category === 'pickup_delay' ? '#fff1f2' : overdue ? '#fffbeb' : isFuture ? '#f0f9ff' : '#ffffff',
                border: `1px solid ${delayInfo?.category === 'pickup_delay' ? '#fda4af' : overdue ? '#fcd34d' : isFuture ? '#bae6fd' : '#bfdbfe'}`,
                borderRadius: 11,
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                onClick={() => setExpandedOrderId(isExpanded ? '' : o.id)}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong style={{ fontFamily: 'monospace', fontSize: 13.5, color: '#0b1329' }}>
                    #{o.globalOrderNumber || o.id.slice(-6).toUpperCase()}
                  </strong>
                  {area && (
                    <span style={{ borderRadius: 6, background: '#dbeafe', color: '#1e3a8a', padding: '1px 7px', fontSize: 10.5, fontWeight: 800 }}>
                      {area}
                    </span>
                  )}
                  {badgeColors && (
                    <span style={{ borderRadius: 6, background: badgeColors.bg, color: badgeColors.fg, padding: '1px 7px', fontSize: 10, fontWeight: 900 }}>
                      {badgeColors.label}
                    </span>
                  )}
                  <span style={{ borderRadius: 6, background: '#f1f5f9', color: '#334155', padding: '1px 7px', fontSize: 10, fontWeight: 700, textTransform: 'capitalize' }}>
                    {o.status || 'pending'}
                  </span>
                  {totalLabel !== '—' && (
                    <span style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 800, color: '#1e3a8a' }}>
                      {totalLabel}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedOrderId(isExpanded ? '' : o.id);
                  }}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 7, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#334155', padding: '3px 8px', fontSize: 10.5, fontWeight: 800, cursor: 'pointer' }}
                >
                  <Eye size={11} /> {isExpanded ? 'Hide' : 'Details'}
                  {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                <span>{o.userName || o.customerName || 'Customer'}</span>
                {phone && (
                  <a
                    href={`tel:${phone}`}
                    onClick={(e) => e.stopPropagation()}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: 'monospace', fontSize: 11, color: '#1d4ed8', textDecoration: 'none' }}
                  >
                    <Phone size={10} /> {phone}
                  </a>
                )}
              </div>
              {/* Front-screen dates strip (always visible without clicking Details) */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                  background: '#eff6ff',
                  border: '1px solid #dbeafe',
                  borderRadius: 8,
                  padding: '5px 8px',
                  fontSize: 11,
                  color: '#1e3a8a',
                }}
              >
                <span>Booked: <strong>{formatShortIstDateTime(delayInfo?.bookedMs)}</strong></span>
                <span style={{ color: '#93c5fd' }}>|</span>
                <span>Pickup: <strong>{formatShortIstDate(delayInfo?.pickupDay)}</strong>{pSlot ? ` (${pSlot})` : ''}</span>
                <span style={{ color: '#93c5fd' }}>|</span>
                <span>Delivery: <strong>{formatShortIstDate(delayInfo?.dropDay)}</strong>{dSlot ? ` (${dSlot})` : ''}</span>
              </div>
              {address && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, fontSize: 11.5, color: '#475569' }}>
                  <MapPin size={11} style={{ color: '#2563eb', flexShrink: 0, marginTop: 2 }} />
                  <span>{address}</span>
                </div>
              )}
              {oBags.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {oBags.map((code) => (
                    <span key={code} style={{ borderRadius: 5, background: '#1e3a8a', color: '#dbeafe', padding: '1px 6px', fontFamily: 'monospace', fontSize: 10, fontWeight: 800 }}>
                      {code}
                    </span>
                  ))}
                </div>
              )}

              {isExpanded && (
                <div style={{ marginTop: 4, padding: 10, borderRadius: 9, background: '#f8fafc', border: '1px solid #dbeafe', fontSize: 11, color: '#334155', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b' }}>Order ID</div>
                      <div style={{ fontFamily: 'monospace', fontWeight: 700, wordBreak: 'break-all' }}>{o.id}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b' }}>Bill / Payment</div>
                      <div style={{ fontWeight: 700 }}>
                        {totalLabel} · {o.paymentStatus || (o.paymentDone ? 'Paid' : 'Unpaid')}
                        {o.paymentMethod ? ` (${o.paymentMethod})` : ''}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b' }}>Pickup / Drop</div>
                      <div style={{ fontWeight: 600 }}>
                        {delayInfo?.pickupDay || o.pickupDate || '—'} → {delayInfo?.dropDay || o.dropDate || '—'}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b' }}>Clothes / Weight</div>
                      <div style={{ fontWeight: 600 }}>
                        {o.clothesCount ?? o.totalClothes ?? '—'} pcs · {o.weight ?? o.totalWeight ?? '—'} kg
                      </div>
                    </div>
                  </div>
                  {services.length > 0 && (
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b', marginBottom: 4 }}>Services</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {services.map((svc, idx) => (
                          <span key={idx} style={{ borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', padding: '2px 7px', fontSize: 10.5, fontWeight: 600 }}>
                            {svc}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {(o.instructions || o.notes || o.specialInstructions) && (
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 900, textTransform: 'uppercase', color: '#64748b' }}>Notes</div>
                      <div>{o.instructions || o.notes || o.specialInstructions}</div>
                    </div>
                  )}
                </div>
              )}

              {canEditRiders && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, borderTop: '1px solid #e2e8f0', paddingTop: 8, marginTop: 2 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickReassignErr('');
                      setQuickReassignOrder({ order: o, toRiderId: '' });
                    }}
                    style={{ borderRadius: 7, border: '1px solid #93c5fd', background: '#eff6ff', color: '#1d4ed8', padding: '4px 9px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                  >
                    Reassign
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUnassignReason('');
                      setUnassignTarget(o);
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 7, border: '1px solid #fcd34d', background: '#fffbeb', color: '#b45309', padding: '4px 9px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                  >
                    <UserMinus size={11} /> Unassign
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setStatusTarget({
                        order: o,
                        nextStatus: String(o.status || 'pending').toLowerCase(),
                        reason: '',
                      })
                    }
                    style={{ borderRadius: 7, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#334155', padding: '4px 9px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                  >
                    Status
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCancelTarget({
                        order: o,
                        step: 1,
                        reason: '',
                      })
                    }
                    style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 7, border: '1px solid #fecdd3', background: '#fff1f2', color: '#be123c', padding: '4px 9px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                  >
                    <Slash size={11} /> Cancel Order
                  </button>
                  {canDeleteOrders && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          order: o,
                          step: 1,
                          reason: '',
                          confirmWord: '',
                        })
                      }
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, borderRadius: 7, border: '1px solid #dc2626', background: '#dc2626', color: '#ffffff', padding: '4px 9px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                    >
                      <Trash2 size={11} /> Delete
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        };

        return (
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(11, 19, 41, 0.58)', backdropFilter: 'blur(2px)', display: 'flex', justifyContent: 'flex-end' }}
            onClick={() => setDrawerRiderId('')}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ width: '100%', maxWidth: 640, height: '100%', background: '#ffffff', display: 'flex', flexDirection: 'column', boxShadow: '-12px 0 40px rgba(11, 19, 41, 0.3)' }}
            >
              {/* Drawer Header */}
              <div style={{ padding: '16px 20px', background: '#0b1329', color: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 17 }}>{drawerRider.name || 'Rider'}</strong>
                    <span style={{ borderRadius: 999, padding: '2px 9px', fontSize: 10.5, fontWeight: 800, background: drawerRider.onDuty ? '#2563eb' : '#334155', color: '#ffffff' }}>
                      {drawerRider.onDuty ? 'On Duty' : 'Off Duty'}
                    </span>
                    <span style={{ borderRadius: 999, padding: '2px 8px', fontSize: 10, fontWeight: 800, background: '#1e3a8a', color: '#bfdbfe', textTransform: 'uppercase' }}>
                      {dType === 'both' ? 'B2C + B2B' : dType}
                    </span>
                    {drawerRider.linkedWorkerId && (
                      <span style={{ borderRadius: 999, padding: '2px 8px', fontSize: 10, fontWeight: 800, background: '#0369a1', color: '#e0f2fe' }}>
                        Worker: {drawerRider.linkedWorkerId}
                      </span>
                    )}
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    {drawerRider.phone ? maskPhone(drawerRider.phone, showRawPhone) : 'No phone'} · {drawerRider.email || ''}
                  </div>
                  {dAreas.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                      {dAreas.map((a) => (
                        <span key={a} style={{ borderRadius: 6, background: 'rgba(59,130,246,0.2)', border: '1px solid rgba(147,197,253,0.45)', color: '#dbeafe', padding: '2px 7px', fontSize: 10.5, fontWeight: 700 }}>
                          {a}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => setDrawerRiderId('')} style={{ border: 'none', background: 'rgba(255,255,255,0.12)', color: '#f8fafc', borderRadius: 8, padding: 6, cursor: 'pointer' }}>
                  <X size={17} />
                </button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 14, background: '#f8fafc' }}>
                {/* Daily Load Bar */}
                <div style={{ background: '#ffffff', border: '1px solid #bfdbfe', borderRadius: 12, padding: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase', color: '#1e3a8a' }}>
                      Daily Order Load ({dPickups.length} pickups · {dDeliveries.length} drops · {dUpcoming.length} upcoming)
                    </span>
                    <span style={{ fontSize: 13, fontWeight: 900, color: dLoad >= riderDailyOrderCap ? '#be123c' : '#1d4ed8' }}>
                      {dLoad} / {riderDailyOrderCap}{dLoad >= riderDailyOrderCap ? ' (AT CAP)' : ''}
                    </span>
                  </div>
                  <div style={{ width: '100%', height: 9, borderRadius: 999, background: '#dbeafe', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${dLoadPct}%`,
                        height: '100%',
                        background: dLoad >= riderDailyOrderCap ? '#be123c' : dLoad >= riderDailyOrderCap * 0.8 ? '#d97706' : '#1d4ed8',
                      }}
                    />
                  </div>
                  {(canMassReassign || onOpenRiderDispatch) && dOrders.length > 0 && (
                    <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                      {onOpenRiderDispatch && (
                        <button
                          type="button"
                          onClick={() => onOpenRiderDispatch(drawerRider.id)}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 9, border: '1px solid #93c5fd', background: '#eff6ff', color: '#1d4ed8', padding: '6px 12px', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
                        >
                          Open in Dispatch Board
                        </button>
                      )}
                      {canMassReassign && (
                        <button
                          type="button"
                          onClick={() => handleOpenMassReassign(drawerRider.id)}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 9, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#3730a3', padding: '6px 12px', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
                        >
                          <Route size={13} /> Mass Reassign All ({dOrders.length})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Shift Card (rider_shifts) */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 12, padding: 13, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase', color: '#1e3a8a' }}>
                      <Clock size={13} /> Today&apos;s Shift ({todayIst()})
                    </span>
                    <span style={{ borderRadius: 999, padding: '2px 9px', fontSize: 10.5, fontWeight: 800, background: dShift?.status === 'checked_in' ? '#dbeafe' : '#f1f5f9', color: dShift?.status === 'checked_in' ? '#1e40af' : '#475569' }}>
                      {dShift?.status === 'checked_in' ? 'Checked In' : dShift?.status === 'checked_out' ? 'Checked Out' : 'Not Logged'}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, fontSize: 11.5 }}>
                    <div style={{ background: '#f8fafc', borderRadius: 8, padding: '6px 9px', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 800, color: '#64748b' }}>CHECK-IN</div>
                      <div style={{ fontWeight: 800, color: '#0f172a', marginTop: 2 }}>{dShift ? formatIstTime(dShift.check_in_at_ms || toMillis(dShift.check_in_at)) : '—'}</div>
                    </div>
                    <div style={{ background: '#f8fafc', borderRadius: 8, padding: '6px 9px', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 800, color: '#64748b' }}>CHECK-OUT</div>
                      <div style={{ fontWeight: 800, color: '#0f172a', marginTop: 2 }}>{dShift ? formatIstTime(dShift.check_out_at_ms || toMillis(dShift.check_out_at)) : '—'}</div>
                    </div>
                    <div style={{ background: '#f8fafc', borderRadius: 8, padding: '6px 9px', border: '1px solid #e2e8f0' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 800, color: '#64748b' }}>WORKED</div>
                      <div style={{ fontWeight: 800, color: '#1d4ed8', marginTop: 2 }}>{dShift?.worked_minutes ? `${Math.floor(dShift.worked_minutes / 60)}h ${dShift.worked_minutes % 60}m` : '—'}</div>
                    </div>
                  </div>
                  {dShift?.note && <div style={{ fontSize: 11, color: '#475569' }}>Note: {dShift.note}</div>}
                  {canEditRiders && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                      <input
                        className="form-input"
                        style={{ flex: 1, minWidth: 160, margin: 0, fontSize: 11.5 }}
                        placeholder="Optional shift note…"
                        value={shiftDraftNote}
                        onChange={(e) => setShiftDraftNote(e.target.value)}
                      />
                      <button
                        type="button"
                        disabled={shiftBusy}
                        onClick={() => handleUpdateShiftStatus(drawerRider, 'checked_in')}
                        style={{ borderRadius: 8, border: '1px solid #1d4ed8', background: '#1d4ed8', color: '#fff', padding: '6px 10px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                      >
                        Check In
                      </button>
                      <button
                        type="button"
                        disabled={shiftBusy}
                        onClick={() => handleUpdateShiftStatus(drawerRider, 'checked_out')}
                        style={{ borderRadius: 8, border: '1px solid #cbd5e1', background: '#f1f5f9', color: '#334155', padding: '6px 10px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                      >
                        Check Out
                      </button>
                    </div>
                  )}
                </div>

                {/* Order Search & Tabs inside Rider Profile */}
                <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ position: 'relative' }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
                    <input
                      type="text"
                      className="form-input"
                      style={{ margin: 0, paddingLeft: 32, fontSize: 12.5 }}
                      placeholder="Search #order (e.g. #3574), customer, phone, area, bag…"
                      value={drawerOrderSearch}
                      onChange={(e) => setDrawerOrderSearch(e.target.value)}
                    />
                    {drawerDbLoading && (
                      <Loader2 size={13} className="spin" style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', color: '#2563eb' }} />
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {[
                      ['active', `Active (${dPickups.length + dDeliveries.length})`],
                      ['in_store', `In Store (${dInStoreFiltered.length})`],
                      ['upcoming', `Upcoming (${dUpcoming.length})`],
                      ['history', `History / All (${dHistoryFiltered.length})`],
                    ].map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setDrawerTab(id)}
                        style={{
                          borderRadius: 8,
                          border: `1px solid ${drawerTab === id ? '#1d4ed8' : '#cbd5e1'}`,
                          background: drawerTab === id ? '#1e3a8a' : '#f8fafc',
                          color: drawerTab === id ? '#ffffff' : '#334155',
                          padding: '5px 10px',
                          fontSize: 11.5,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {(drawerTab === 'in_store' || dQ) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase', color: '#0369a1' }}>
                      In Store · Picked Up ({dInStoreFiltered.length})
                    </div>
                    {dInStoreFiltered.length === 0 ? (
                      <div style={{ background: '#ffffff', border: '1px dashed #cbd5e1', borderRadius: 10, padding: 14, fontSize: 12, color: '#64748b', textAlign: 'center' }}>
                        No in-store orders linked to this rider.
                      </div>
                    ) : (
                      dInStoreFiltered.map(renderDrawerCard)
                    )}
                  </div>
                )}

                {drawerTab === 'history' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase', color: '#1e3a8a' }}>
                      History / All Linked Orders ({dHistoryFiltered.length})
                    </div>
                    {dHistoryFiltered.length === 0 ? (
                      <div style={{ background: '#ffffff', border: '1px dashed #cbd5e1', borderRadius: 10, padding: 14, fontSize: 12, color: '#64748b', textAlign: 'center' }}>
                        No matching orders found for this rider.
                      </div>
                    ) : (
                      dHistoryFiltered.map(renderDrawerCard)
                    )}
                  </div>
                )}

                {/* Active Pickups & Deliveries (due today & overdue only) */}
                {(drawerTab === 'active' || dQ) && [
                  { key: 'pickups', title: `Assigned Pickups · Due Today & Overdue (${dPickups.length})`, items: dPickups, accent: '#0284c7' },
                  { key: 'deliveries', title: `Assigned Deliveries · Due Today & Overdue (${dDeliveries.length})`, items: dDeliveries, accent: '#4338ca' },
                ].map((grp) => (
                  <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase', color: grp.accent }}>
                      {grp.title}
                    </div>
                    {grp.items.length === 0 ? (
                      <div style={{ background: '#ffffff', border: '1px dashed #cbd5e1', borderRadius: 10, padding: 14, fontSize: 12, color: '#64748b', textAlign: 'center' }}>
                        No active {grp.key} due today or overdue.
                      </div>
                    ) : (
                      grp.items.map(renderDrawerCard)
                    )}
                  </div>
                ))}

                {/* Upcoming / Future Scheduled Orders */}
                {(drawerTab === 'upcoming' || (drawerTab === 'active' && dUpcoming.length > 0)) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid #dbeafe', paddingTop: 10 }}>
                    <button
                      type="button"
                      onClick={() => setUpcomingOpen((v) => !v)}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        width: '100%',
                        border: '1px solid #bae6fd',
                        background: '#f0f9ff',
                        color: '#0369a1',
                        borderRadius: 10,
                        padding: '9px 12px',
                        fontSize: 11.5,
                        fontWeight: 900,
                        textTransform: 'uppercase',
                        cursor: 'pointer',
                      }}
                    >
                      <span>Upcoming / Scheduled (Future) ({dUpcoming.length})</span>
                      {upcomingOpen || drawerTab === 'upcoming' ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                    {(upcomingOpen || drawerTab === 'upcoming') && dUpcoming.map(renderDrawerCard)}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Quick Reassign Single Order Modal */}
      {quickReassignOrder && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.6)', padding: 16 }}
          onClick={() => !quickReassignBusy && setQuickReassignOrder(null)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 460, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: '#0b1329', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>
                Reassign Order #{quickReassignOrder.order.globalOrderNumber || quickReassignOrder.order.id.slice(-6).toUpperCase()}
              </strong>
              <button type="button" onClick={() => setQuickReassignOrder(null)} style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <select
                className="form-input"
                value={quickReassignOrder.toRiderId}
                onChange={(e) => setQuickReassignOrder((prev) => ({ ...prev, toRiderId: e.target.value }))}
              >
                <option value="">Select target rider…</option>
                {dispatchRiders.map((r) => {
                  const load = dailyLoadByRiderId.get(r.id) || 0;
                  const full = load >= riderDailyOrderCap;
                  return (
                    <option key={r.id} value={r.id} disabled={full || r.id === drawerRiderId}>
                      {r.name} ({r.onDuty ? 'On Duty' : 'Off Duty'}) · {load}/{riderDailyOrderCap}{full ? ' FULL' : ''}
                    </option>
                  );
                })}
              </select>
              {quickReassignErr && (
                <div style={{ fontSize: 12, fontWeight: 700, color: '#be123c', background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: 8, padding: '8px 10px' }}>
                  {quickReassignErr}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="jb-btn" disabled={quickReassignBusy} onClick={() => setQuickReassignOrder(null)}>Cancel</button>
                <button type="button" className="btn-primary" disabled={quickReassignBusy || !quickReassignOrder.toRiderId} onClick={handleQuickReassignOrder}>
                  {quickReassignBusy ? 'Reassigning…' : 'Confirm Reassign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Unassign Order Confirmation Modal */}
      {unassignTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 92, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.65)', padding: 16 }}
          onClick={() => !unassignBusy && setUnassignTarget(null)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 460, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: '#0b1329', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>
                Unassign Order #{unassignTarget.globalOrderNumber || unassignTarget.id.slice(-6).toUpperCase()}?
              </strong>
              <button type="button" onClick={() => !unassignBusy && setUnassignTarget(null)} style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', borderRadius: 10, padding: '10px 12px', fontWeight: 600 }}>
                Removes this order from <strong>{drawerRider?.name || 'this rider'}</strong> and moves it back to the Unassigned queue. Auto-assign will skip it until manually assigned.
              </div>
              <input
                className="form-input"
                type="text"
                value={unassignReason}
                onChange={(e) => setUnassignReason(e.target.value)}
                placeholder="Reason (optional, e.g. rider overloaded)"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="jb-btn" disabled={unassignBusy} onClick={() => setUnassignTarget(null)}>Keep Assigned</button>
                <button
                  type="button"
                  disabled={unassignBusy}
                  onClick={handleConfirmUnassignOrder}
                  style={{ borderRadius: 9, border: 'none', background: '#d97706', color: '#fff', padding: '8px 14px', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}
                >
                  {unassignBusy ? 'Unassigning…' : 'Confirm Unassign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Change Status Modal */}
      {statusTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 92, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.65)', padding: 16 }}
          onClick={() => !statusBusy && setStatusTarget(null)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 460, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: '#0b1329', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>
                Change Status · #{statusTarget.order.globalOrderNumber || statusTarget.order.id.slice(-6).toUpperCase()}
              </strong>
              <button type="button" onClick={() => !statusBusy && setStatusTarget(null)} style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              <select
                className="form-input"
                value={statusTarget.nextStatus}
                onChange={(e) => setStatusTarget((p) => ({ ...p, nextStatus: e.target.value }))}
              >
                {MANUAL_STATUSES.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
              <input
                className="form-input"
                type="text"
                value={statusTarget.reason}
                onChange={(e) => setStatusTarget((p) => ({ ...p, reason: e.target.value }))}
                placeholder="Note (optional)"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="jb-btn" disabled={statusBusy} onClick={() => setStatusTarget(null)}>Cancel</button>
                <button type="button" className="btn-primary" disabled={statusBusy} onClick={handleConfirmOrderStatus}>
                  {statusBusy ? 'Updating…' : 'Update Status'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Restricted 2-Step Cancel Order Modal */}
      {cancelTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 94, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.7)', padding: 16 }}
          onClick={() => !cancelBusy && setCancelTarget(null)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 480, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: '#881337', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#fecdd3' }}>
                  Step {cancelTarget.step} of 2 · Destructive Action
                </div>
                <strong style={{ fontSize: 14 }}>
                  Cancel Order #{cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6).toUpperCase()}?
                </strong>
              </div>
              <button type="button" onClick={() => !cancelBusy && setCancelTarget(null)} style={{ border: 'none', background: 'transparent', color: '#fecdd3', cursor: 'pointer' }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              {cancelTarget.step === 1 ? (
                <>
                  <div style={{ background: '#fff1f2', border: '1px solid #fecdd3', color: '#881337', borderRadius: 10, padding: '10px 12px', fontWeight: 600 }}>
                    Warning: Cancelling marks this order as <strong>cancelled</strong> everywhere, removes it from {drawerRider?.name || 'the rider'}&apos;s load immediately, and releases any linked jute bags &amp; rack slots.
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {CANCEL_REASON_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setCancelTarget((p) => ({ ...p, reason: preset }))}
                        style={{
                          borderRadius: 8,
                          border: `1px solid ${cancelTarget.reason === preset ? '#be123c' : '#cbd5e1'}`,
                          background: cancelTarget.reason === preset ? '#be123c' : '#f8fafc',
                          color: cancelTarget.reason === preset ? '#fff' : '#334155',
                          padding: '4px 8px',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    className="form-input"
                    type="text"
                    value={cancelTarget.reason}
                    onChange={(e) => setCancelTarget((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Cancellation reason (min 3 characters)…"
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="jb-btn" onClick={() => setCancelTarget(null)}>Go Back</button>
                    <button
                      type="button"
                      disabled={cancelTarget.reason.trim().length < 3}
                      onClick={() => setCancelTarget((p) => ({ ...p, step: 2 }))}
                      style={{ borderRadius: 9, border: 'none', background: '#be123c', color: '#fff', padding: '8px 14px', fontSize: 12, fontWeight: 800, cursor: 'pointer', opacity: cancelTarget.reason.trim().length < 3 ? 0.45 : 1 }}
                    >
                      Continue to Final Warning
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ background: '#fff1f2', border: '2px solid #fb7185', color: '#881337', borderRadius: 10, padding: 12, fontWeight: 700 }}>
                    Final confirmation: permanently cancel Order #{cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6).toUpperCase()}?
                    <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600 }}>Reason: &ldquo;{cancelTarget.reason.trim()}&rdquo;</div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="jb-btn" disabled={cancelBusy} onClick={() => setCancelTarget((p) => ({ ...p, step: 1 }))}>Back</button>
                    <button
                      type="button"
                      disabled={cancelBusy}
                      onClick={handleConfirmCancelOrder}
                      style={{ borderRadius: 9, border: 'none', background: '#9f1239', color: '#fff', padding: '8px 14px', fontSize: 12, fontWeight: 900, cursor: 'pointer' }}
                    >
                      {cancelBusy ? 'Cancelling…' : 'Yes, Cancel Order Permanently'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Restricted 2-Step Permanent Delete Order Modal */}
      {deleteTarget && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 95, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.72)', padding: 16 }}
          onClick={() => !deleteBusy && setDeleteTarget(null)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 460, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: '#991b1b', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#fecaca' }}>
                  Step {deleteTarget.step} of 2 · Permanent Deletion
                </div>
                <strong style={{ fontSize: 14 }}>
                  Delete Order #{deleteTarget.order.globalOrderNumber || deleteTarget.order.id.slice(-6).toUpperCase()}?
                </strong>
              </div>
              <button type="button" onClick={() => !deleteBusy && setDeleteTarget(null)} style={{ border: 'none', background: 'transparent', color: '#fecaca', cursor: 'pointer' }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              {deleteTarget.step === 1 ? (
                <>
                  <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', borderRadius: 10, padding: '10px 12px', fontWeight: 600 }}>
                    Danger: Permanently erases this order from Firestore, updates rider counts immediately, frees any linked jute bags &amp; rack slots, and logs the record in <strong>Deletion Reports</strong>.
                  </div>
                  <input
                    className="form-input"
                    type="text"
                    value={deleteTarget.reason}
                    onChange={(e) => setDeleteTarget((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Deletion reason (e.g., test / duplicate order, min 3 chars)…"
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="jb-btn" onClick={() => setDeleteTarget(null)}>Cancel</button>
                    <button
                      type="button"
                      disabled={deleteTarget.reason.trim().length < 3}
                      onClick={() => setDeleteTarget((p) => ({ ...p, step: 2 }))}
                      style={{ borderRadius: 9, border: 'none', background: '#dc2626', color: '#fff', padding: '8px 14px', fontSize: 12, fontWeight: 800, cursor: 'pointer', opacity: deleteTarget.reason.trim().length < 3 ? 0.45 : 1 }}
                    >
                      Continue to Final Warning
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ background: '#fef2f2', border: '2px solid #f87171', color: '#7f1d1d', borderRadius: 10, padding: 12, fontWeight: 700 }}>
                    Type <span style={{ fontFamily: 'monospace', background: '#fecaca', padding: '1px 6px', borderRadius: 4 }}>DELETE</span> below to permanently erase Order #{deleteTarget.order.globalOrderNumber || deleteTarget.order.id.slice(-6).toUpperCase()}.
                    <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600 }}>Reason: &ldquo;{deleteTarget.reason.trim()}&rdquo;</div>
                  </div>
                  <input
                    className="form-input"
                    type="text"
                    autoFocus
                    value={deleteTarget.confirmWord}
                    onChange={(e) => setDeleteTarget((p) => ({ ...p, confirmWord: e.target.value }))}
                    placeholder="Type DELETE to confirm"
                    style={{ fontFamily: 'monospace', fontWeight: 900, textTransform: 'uppercase' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="jb-btn" disabled={deleteBusy} onClick={() => setDeleteTarget((p) => ({ ...p, step: 1 }))}>Back</button>
                    <button
                      type="button"
                      disabled={deleteBusy || deleteTarget.confirmWord.trim().toUpperCase() !== 'DELETE'}
                      onClick={handleConfirmDeleteOrder}
                      style={{ borderRadius: 9, border: 'none', background: '#b91c1c', color: '#fff', padding: '8px 14px', fontSize: 12, fontWeight: 900, cursor: 'pointer', opacity: deleteTarget.confirmWord.trim().toUpperCase() !== 'DELETE' ? 0.45 : 1 }}
                    >
                      {deleteBusy ? 'Deleting…' : 'Permanently Delete Order'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Re-Auto Assign All Modal (Strictly Bluish) */}
      {reAutoModalOpen && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 85, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.6)', padding: 16 }}
          onClick={() => !reAutoBusy && setReAutoModalOpen(false)}
        >
          <div className="panel" style={{ width: '100%', maxWidth: 500, background: '#fff', borderRadius: 16, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '16px 20px', background: '#0b1329', color: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 900, fontSize: 15 }}>
                <RefreshCw size={16} color="#93c5fd" /> Re-Auto Assign All Orders
              </div>
              <button type="button" disabled={reAutoBusy} onClick={() => setReAutoModalOpen(false)} style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: '#334155', lineHeight: 1.5 }}>
                Re-runs area-based dispatch across all open pickups and deliveries while enforcing the daily rider order cap (<strong>{riderDailyOrderCap}</strong>/rider).
              </p>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px', borderRadius: 10, border: '1px solid #bfdbfe', background: '#eff6ff', fontSize: 12.5, fontWeight: 700, color: '#1e3a8a', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={reAutoResetLocks}
                  onChange={(e) => setReAutoResetLocks(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>Reset manual assignment locks (also re-balance orders that were manually assigned earlier)</span>
              </label>

              {reAutoResult && (
                <div style={{ borderRadius: 12, border: '1px solid #93c5fd', background: '#eff6ff', padding: 12, fontSize: 12, color: '#0f172a', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontWeight: 900, color: '#1e3a8a' }}>Last Run Summary</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                    <div><strong>{reAutoResult.reassigned ?? 0}</strong> reassigned</div>
                    <div><strong>{reAutoResult.unchanged ?? 0}</strong> unchanged</div>
                    <div><strong>{reAutoResult.queuedAtCap ?? 0}</strong> queued at cap</div>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#475569' }}>
                    Cap: {reAutoResult.cap ?? riderDailyOrderCap} · Past-day overdue: {reAutoResult.pastDayOverdueCount ?? 0}
                  </div>
                  {Array.isArray(reAutoResult.overCapRiders) && reAutoResult.overCapRiders.length > 0 && (
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: '#b45309' }}>
                      Over-cap riders: {reAutoResult.overCapRiders.join(', ')}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="jb-btn" disabled={reAutoBusy} onClick={() => setReAutoModalOpen(false)}>Close</button>
                <button type="button" className="btn-primary" disabled={reAutoBusy} onClick={handleConfirmReAutoAssign}>
                  {reAutoBusy ? 'Running…' : 'Run Re-Auto Assign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mass Reassign Rider Modal (Strictly Bluish) */}
      {massModal && (() => {
        const fromOrders = ordersByRiderId.get(massModal.fromRiderId) || [];
        return (
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 85, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(11, 19, 41, 0.6)', padding: 16 }}
            onClick={() => !massBusy && setMassModal(null)}
          >
            <div className="panel" style={{ width: '100%', maxWidth: 540, maxHeight: '90vh', overflowY: 'auto', background: '#fff', borderRadius: 16 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ padding: '16px 20px', background: '#0b1329', color: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 900, fontSize: 15 }}>
                  <Route size={16} color="#93c5fd" /> Mass Reassign Rider Orders
                </div>
                <button type="button" disabled={massBusy} onClick={() => setMassModal(null)} style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer' }}>
                  <X size={18} />
                </button>
              </div>
              <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label className="form-label">From Rider</label>
                  <select
                    className="form-input"
                    value={massModal.fromRiderId}
                    onChange={(e) => {
                      setMassModal({ fromRiderId: e.target.value });
                      setMassSelectedOrderIds([]);
                    }}
                  >
                    {dispatchRiders.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({(ordersByRiderId.get(r.id) || []).length} open orders)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label">Reassign Mode</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {[
                      ['auto_by_area', 'Auto-Distribute by Area'],
                      ['to_rider', 'Move to Specific Rider'],
                    ].map(([mId, mLabel]) => (
                      <button
                        key={mId}
                        type="button"
                        onClick={() => setMassMode(mId)}
                        style={{
                          padding: '9px 10px',
                          borderRadius: 10,
                          border: massMode === mId ? '1.5px solid #1d4ed8' : '1px solid #cbd5e1',
                          background: massMode === mId ? '#eff6ff' : '#ffffff',
                          color: massMode === mId ? '#1e3a8a' : '#475569',
                          fontSize: 12,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        {mLabel}
                      </button>
                    ))}
                  </div>
                </div>

                {massMode === 'to_rider' && (
                  <div>
                    <label className="form-label">Target Rider</label>
                    <select className="form-input" value={massToRiderId} onChange={(e) => setMassToRiderId(e.target.value)}>
                      <option value="">Select recipient rider…</option>
                      {dispatchRiders.filter((r) => r.id !== massModal.fromRiderId).map((r) => {
                        const load = dailyLoadByRiderId.get(r.id) || 0;
                        return (
                          <option key={r.id} value={r.id} disabled={load >= riderDailyOrderCap}>
                            {r.name} ({r.onDuty ? 'On Duty' : 'Off Duty'}) · {load}/{riderDailyOrderCap}{load >= riderDailyOrderCap ? ' FULL' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                {fromOrders.length > 0 && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span className="form-label" style={{ margin: 0 }}>
                        Orders to Move ({massSelectedOrderIds.length > 0 ? `${massSelectedOrderIds.length} selected` : `ALL ${fromOrders.length}`})
                      </span>
                      {massSelectedOrderIds.length > 0 && (
                        <button type="button" onClick={() => setMassSelectedOrderIds([])} style={{ border: 'none', background: 'none', color: '#1d4ed8', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                          Select All
                        </button>
                      )}
                    </div>
                    <div style={{ maxHeight: 150, overflowY: 'auto', border: '1px solid #cbd5e1', borderRadius: 10, padding: 8, display: 'flex', flexDirection: 'column', gap: 5, background: '#f8fafc' }}>
                      {fromOrders.map(({ order: o, leg, area }) => {
                        const checked = massSelectedOrderIds.includes(o.id);
                        return (
                          <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: '#0f172a', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setMassSelectedOrderIds((prev) =>
                                  checked ? prev.filter((id) => id !== o.id) : [...prev, o.id]
                                )
                              }
                            />
                            <strong style={{ fontFamily: 'monospace' }}>#{o.globalOrderNumber || o.id.slice(-6)}</strong>
                            <span style={{ textTransform: 'uppercase', fontSize: 10, fontWeight: 800, color: '#1d4ed8' }}>{leg}</span>
                            {area && <span style={{ color: '#475569' }}>· {area}</span>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, border: '1px solid #fde68a', background: '#fffbeb', fontSize: 12, fontWeight: 700, color: '#92400e', cursor: 'pointer' }}>
                  <input type="checkbox" checked={massMarkUnavailable} onChange={(e) => setMassMarkUnavailable(e.target.checked)} />
                  Mark this rider Off Duty / Unavailable after moving orders
                </label>

                {massResult && (
                  <div style={{ borderRadius: 10, border: '1px solid #93c5fd', background: '#eff6ff', padding: 11, fontSize: 12, color: '#1e3a8a' }}>
                    <strong>Result:</strong> Moved {massResult.moved ?? 0} order(s) · {massResult.queuedAtCap ?? 0} queued at cap (cap {massResult.cap ?? riderDailyOrderCap}).
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="jb-btn" disabled={massBusy} onClick={() => setMassModal(null)}>Close</button>
                  <button type="button" className="btn-primary" disabled={massBusy || fromOrders.length === 0} onClick={handleConfirmMassReassign}>
                    {massBusy ? 'Moving…' : 'Confirm Mass Reassign'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {pendingConfirm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 80,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(15, 23, 42, 0.55)',
            padding: 16,
          }}
          onClick={() => setPendingConfirm(null)}
        >
          <div
            className="panel"
            style={{ width: '100%', maxWidth: 420, background: '#ffffff', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 50px rgba(15,23,42,0.22)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', background: pendingConfirm.tone === 'amber' ? '#fffbeb' : '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                <AlertTriangle size={16} style={{ color: pendingConfirm.tone === 'amber' ? '#d97706' : '#2563eb' }} />
                <span>{pendingConfirm.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                style={{ border: 'none', background: 'transparent', color: '#64748b', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 18 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: '#334155' }}>
                {pendingConfirm.body}
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
                <button
                  type="button"
                  onClick={() => setPendingConfirm(null)}
                  style={{ borderRadius: 9, border: '1px solid #e2e8f0', background: '#ffffff', color: '#475569', padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fn = pendingConfirm.onConfirm;
                    setPendingConfirm(null);
                    fn?.();
                  }}
                  style={{
                    borderRadius: 9,
                    border: 'none',
                    background: pendingConfirm.tone === 'amber' ? '#d97706' : '#2563eb',
                    color: '#ffffff',
                    padding: '8px 16px',
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {pendingConfirm.confirmLabel || 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
