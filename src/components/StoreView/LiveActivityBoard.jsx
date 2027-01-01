import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { collection, getDocs, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Coffee,
  Download,
  ExternalLink,
  FileText,
  Layers,
  MapPin,
  Navigation,
  Package,
  Phone,
  RotateCcw,
  Search,
  Truck,
  User,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { db, maskPhone } from '../../firebase';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { bagDisplayCode, effectiveOrderStatus, isTerminalOrderStatus, stageMeta } from '../../lib/darkStore';
import { isActiveDispatchRider, isPureStoreWalkIn, isTestOrderLike } from '../../lib/walkIn';
import { resolveActiveLegAndRider } from '../../lib/orders';
import { classifyOrderDelay, todayIstDay } from '../../lib/delayClassification';
import { fmtDay } from '../Ops/shared';
import { collectRiderPartialTrips, fmtInrPlain } from '../../lib/partialDelivery';
import {
  MAP_THEME_OPTIONS,
  applyLeafletEsriBasemap,
  readIsDarkTheme,
} from '../../lib/mapThemes';
import {
  formatBreakPolicySummary,
  formatHhmm12,
  hhmmToMins,
  inferWorkerRoleId,
  resolveWorkerSchedule,
  WORKER_ROLE_LABELS,
} from '../../lib/orderBagDetails';
import { STORE_HQ, resolveActivatedArea, extractOrderCoordinates } from '../../lib/puneAreas';
import { downloadCsvFile, downloadExcelWorkbook, printActivityReportPdf } from '../../lib/reportExport';
import { MetricFormulaEye } from '../ui';
import { getExplainerItem } from '../../lib/managerExplainers';

const formatSourceAppLabel = (ev) => {
  const raw = String(ev?.actor_app || ev?.portal || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.includes('store')) return 'Store App';
  if (raw.includes('rider')) return 'Rider App';
  if (raw.includes('manager')) return 'Manager Web';
  if (raw.includes('admin')) return 'Admin Web';
  if (raw.includes('user') || raw.includes('customer')) return 'Customer App';
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
};

const LOG_LABELS = {
  check_in: 'Checked In',
  break_start: 'Started Break',
  break_end: 'Returned from Break',
  check_out: 'Checked Out',
  checked_out_stale: 'Auto-Closed Stale Shift',
  block_check_out: 'Finished Shift Block',
  role_switched: 'Switched Active Role',
  self_reopen_shift: 'Restarted Shift on App',
  shift_reopened: 'Re-Check-In Allowed',
  signed_out_while_checked_in: 'Signed Out While Checked In',
  slot_override_rack_full: 'Rack Full · Moved Rack',
  slot_override_undone: 'Undid Rack Move',
  bag_swapped: 'Swapped Bag',
  bag_added_split: 'Added Split Bag',
  bag_moved_order: 'Moved Bag to Order',
  qr_pasted: 'Pasted New QR',
  qr_paste_undone: 'Undid QR Paste',
  bag_code_replaced: 'Linked Old -> New QR',
};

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

function fmtDistance(m) {
  if (!Number.isFinite(m)) return '—';
  if (m < 1000) return `${Math.round(m)}m`;
  return `${(m / 1000).toFixed(2)} km`;
}

function shiftDateIst(offsetDays = 0) {
  return new Date(Date.now() + 5.5 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
}

function fmtAgo(ms, nowMs) {
  if (!ms) return '';
  const mins = Math.max(0, Math.round((nowMs - ms) / 60000));
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function buildWorkerGpsTrail(shift, logs = []) {
  const points = [];
  const pushPt = (raw, label, kind) => {
    if (!raw || raw.lat == null || raw.lng == null) return;
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const tsMs =
      Number(raw.tsMs || raw.capturedAtMs || 0) ||
      (typeof raw.at === 'number' ? raw.at : 0) ||
      (raw.timestamp ? tsToDate(raw.timestamp)?.getTime() || 0 : 0);
    const acc = Number(raw.acc ?? raw.accuracy ?? 0);
    points.push({
      lat,
      lng,
      tsMs,
      accuracy: Number.isFinite(acc) ? acc : 0,
      label,
      kind,
      distFromHqM: haversineMeters(STORE_HQ.lat, STORE_HQ.lng, lat, lng),
      mapsUrl: raw.mapsUrl || `https://www.google.com/maps?q=${lat},${lng}`,
    });
  };
  if (shift) {
    pushPt(shift.check_in_location, 'Check-In', 'check_in');
    pushPt(shift.break_start_location, 'Break Started', 'break_start');
    pushPt(shift.break_end_location, 'Returned from Break', 'break_end');
    pushPt(shift.check_out_location, 'Check-Out', 'check_out');
    if (Array.isArray(shift.location_pings)) {
      for (const p of shift.location_pings) {
        const k = String(p?.kind || 'auto_15m');
        const lbl = k === 'auto_15m' || k === 'ping' ? '15m Auto Ping' : k === 'role_switched' ? 'Role Switch' : LOG_LABELS[k] || k;
        pushPt(p, lbl, k);
      }
    }
  }
  for (const l of logs || []) {
    if (l?.location?.lat != null && l?.location?.lng != null) {
      pushPt(
        {
          ...l.location,
          capturedAtMs: l.location.capturedAtMs || Number(l.timestampMs || 0) || tsToDate(l.timestamp)?.getTime() || 0,
        },
        LOG_LABELS[l.action] || l.action || 'Event',
        l.action || 'log',
      );
    }
  }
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

function tsToDate(val) {
  if (!val) return null;
  if (typeof val?.toDate === 'function') return val.toDate();
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'number' && Number.isFinite(val)) return new Date(val < 1e12 ? val * 1000 : val);
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtTime(val) {
  const d = tsToDate(val);
  if (!d) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtDuration(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

function istNowMins() {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function toIstDay(val) {
  const d = tsToDate(val);
  if (!d) return '';
  return new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function workerCanHandleBag(worker, bag) {
  const role = String(worker?.store_role || '').toLowerCase();
  const roles = new Set([role, ...(Array.isArray(worker?.roles) ? worker.roles : [])]);
  if (roles.has('manager')) return true;
  const lane = String(bag?.service_lane || 'wash_fold');
  const stage = String(bag?.bag_stage || 'at_store_intake');
  if (roles.has('washer')) {
    if (lane === 'iron_only') return false;
    if (lane === 'shoes') return stage === 'at_store_intake' || stage === 'sun_drying' || stage === 'in_wash_dry';
    return stage === 'at_store_intake' || stage === 'pre_treating' || stage === 'in_wash_dry';
  }
  if (roles.has('ironing_folding')) {
    if (lane === 'iron_only' && stage === 'at_store_intake') return true;
    return stage === 'ready_for_finishing' || stage === 'in_finishing';
  }
  if (roles.has('shoe_tech')) {
    return lane === 'shoes' && (stage === 'at_store_intake' || stage === 'in_wash_dry' || stage === 'sun_drying');
  }
  if (roles.has('tagging')) return stage === 'at_store_intake';
  return false;
}

function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

// Quiet Linear / Revolut dot-token column definitions (zero colored banners)
const WORKER_COLUMNS = [
  {
    id: 'working',
    title: 'Working',
    subtitle: 'Active on floor',
    dotColor: 'var(--ck-ok)',
  },
  {
    id: 'idle',
    title: 'Signed In',
    subtitle: 'Available / between shifts',
    dotColor: 'var(--ck-accent-2)',
  },
  {
    id: 'on_break',
    title: 'On Break',
    subtitle: 'Timed break active',
    dotColor: 'var(--ck-warn)',
  },
  {
    id: 'signed_out',
    title: 'Off Shift',
    subtitle: 'Checked out / off floor',
    dotColor: 'var(--ck-text-muted)',
  },
];

const RIDER_COLUMNS = [
  {
    id: 'pickup',
    title: 'On Pickup',
    subtitle: 'Active pickup legs',
    dotColor: 'var(--ck-accent-2)',
  },
  {
    id: 'delivery',
    title: 'Out for Delivery',
    subtitle: 'Ready & dispatch legs',
    dotColor: 'var(--ck-violet)',
  },
  {
    id: 'available',
    title: 'Available',
    subtitle: 'Online for assignment',
    dotColor: 'var(--ck-ok)',
  },
  {
    id: 'offline',
    title: 'Off Duty',
    subtitle: 'No active session',
    dotColor: 'var(--ck-text-muted)',
  },
];

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function WorkerGpsLeafletTrailMap({ trail = [], activePt = null, onSelectPin, selectedDate }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const tileLayersRef = useRef([]);
  const overlaysRef = useRef([]);
  const [mapTheme, setMapTheme] = useState('auto');
  const [isDark, setIsDark] = useState(() => readIsDarkTheme());

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => {
      setIsDark(readIsDarkTheme());
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;
    const initialLat = activePt?.lat ?? STORE_HQ.lat;
    const initialLng = activePt?.lng ?? STORE_HQ.lng;
    const map = L.map(containerRef.current, {
      center: [initialLat, initialLng],
      zoom: 15,
      zoomControl: true,
      attributionControl: true,
    });
    mapRef.current = map;
    applyLeafletEsriBasemap(L, map, mapTheme, isDark, tileLayersRef);
    const resizeTimer = window.setTimeout(() => {
      try { map.invalidateSize(); } catch { /* ignore */ }
    }, 120);
    return () => {
      window.clearTimeout(resizeTimer);
      overlaysRef.current = [];
      tileLayersRef.current = [];
      try { map.remove(); } catch { /* ignore */ }
      mapRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    applyLeafletEsriBasemap(L, map, mapTheme, isDark, tileLayersRef);
  }, [mapTheme, isDark]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    overlaysRef.current.forEach((layer) => {
      try { map.removeLayer(layer); } catch { /* ignore */ }
    });
    overlaysRef.current = [];

    const hqIcon = L.divIcon({
      className: 'ck-gps-hq-pin',
      html: `<div style="width:22px;height:22px;border-radius:999px;background:#14161a;border:2px solid #58a6ff;color:#58a6ff;font-size:9px;font-weight:900;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.45);">HQ</div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
    const hqMarker = L.marker([STORE_HQ.lat, STORE_HQ.lng], { icon: hqIcon })
      .bindPopup(`<strong>Andes Store HQ</strong><br/><span style="font-size:11px;">Reference origin</span>`)
      .addTo(map);
    overlaysRef.current.push(hqMarker);

    const latLngs = trail.map((p) => [p.lat, p.lng]);
    if (latLngs.length >= 2) {
      const polyline = L.polyline(latLngs, {
        color: '#2589f5',
        weight: 3.5,
        opacity: 0.9,
        lineJoin: 'round',
        lineCap: 'round',
      }).addTo(map);
      overlaysRef.current.push(polyline);
    }

    trail.forEach((p, idx) => {
      const isSelected = Boolean(
        activePt &&
        activePt.tsMs === p.tsMs &&
        activePt.lat === p.lat &&
        activePt.lng === p.lng,
      );
      const bg = isSelected ? '#2589f5' : '#14161a';
      const border = isSelected ? '#fafafa' : '#58a6ff';
      const text = isSelected ? '#fafafa' : '#58a6ff';
      const size = isSelected ? 28 : 22;
      const pinIcon = L.divIcon({
        className: 'ck-gps-trail-pin',
        html: `<div style="width:${size}px;height:${size}px;border-radius:999px;background:${bg};border:2px solid ${border};color:${text};font-size:${isSelected ? 12 : 10}px;font-weight:900;display:flex;align-items:center;justify-content:center;box-shadow:${isSelected ? '0 0 0 4px rgba(37,137,245,0.36),' : ''}0 2px 8px rgba(0,0,0,0.5);">${idx + 1}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });
      const marker = L.marker([p.lat, p.lng], {
        icon: pinIcon,
        zIndexOffset: isSelected ? 500 : idx,
      })
        .bindPopup(
          `<div style="font-size:12px;line-height:1.4;"><strong>#${idx + 1} · ${escapeHtml(p.label)}</strong><br/>` +
          `Time: ${escapeHtml(fmtTime(p.tsMs))} · ±${Math.round(p.accuracy)}m<br/>` +
          `${escapeHtml(fmtDistance(p.distFromHqM))} from HQ</div>`,
        )
        .addTo(map);
      marker.on('click', () => onSelectPin?.(idx));
      overlaysRef.current.push(marker);
    });

    if (latLngs.length >= 2) {
      const bounds = L.latLngBounds(latLngs);
      bounds.extend([STORE_HQ.lat, STORE_HQ.lng]);
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });
    } else if (latLngs.length === 1) {
      map.setView(latLngs[0], 15);
    } else {
      map.setView([STORE_HQ.lat, STORE_HQ.lng], 15);
    }
  }, [trail, activePt, onSelectPin]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activePt) return;
    try {
      map.panTo([activePt.lat, activePt.lng], { animate: true, duration: 0.35 });
    } catch { /* ignore */ }
  }, [activePt]);

  return (
    <div
      className="ck-surface"
      style={{
        borderRadius: 12,
        overflow: 'hidden',
        border: '1px solid var(--ck-border-strong)',
        background: 'var(--ck-surface-2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          padding: '8px 10px',
          borderBottom: '1px solid var(--ck-border)',
          background: 'var(--ck-surface)',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
          <MapPin size={12} style={{ color: 'var(--ck-accent-2)' }} />
          <span>Interactive Esri Map · {fmtDay(selectedDate)}</span>
        </div>
        <div style={{ display: 'inline-flex', gap: 3, padding: 2, borderRadius: 8, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)' }}>
          {MAP_THEME_OPTIONS.map((opt) => {
            const active = mapTheme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMapTheme(opt.id)}
                style={{
                  border: 'none',
                  borderRadius: 6,
                  padding: '3px 8px',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: active ? 'var(--ck-accent)' : 'transparent',
                  color: active ? '#fafafa' : 'var(--ck-text-dim)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
      <div
        ref={containerRef}
        aria-label="Worker GPS trail interactive map"
        style={{ width: '100%', height: 260, background: isDark ? '#0b0c0f' : '#f4f4f6' }}
      />
    </div>
  );
}

function getOrderFullAddress(order, bag = null) {
  if (!order && !bag) return '';
  const candidates = [
    order?.location?.userEnteredAddress,
    order?.location?.address,
    typeof order?.deliveryAddress === 'string' ? order.deliveryAddress : order?.deliveryAddress?.address || order?.deliveryAddress?.addressLine,
    order?.address,
    order?.formattedAddress,
    order?.pickupAddress,
    order?.customerAddress,
    bag?.area_zone,
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s) return s;
  }
  return '';
}

function getOrderCanonicalArea(order, bag = null) {
  const addr = getOrderFullAddress(order, bag);
  const coords = extractOrderCoordinates(order, bag);
  return (
    resolveActivatedArea({
      areaKey: order?.areaKey || order?.area || '',
      text: addr,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    }) || String(order?.area || bag?.area_zone || '').trim()
  );
}

export default function LiveActivityBoard({
  workers = [],
  shifts = [],
  activityLogs = [],
  bagHistory = [],
  riders = [],
  riderShifts = {},
  riderDailyOrderCap = 20,
  orders = [],
  bags = [],
  selectedDate,
  onDateChange,
  isToday = true,
  loadingHistory = false,
  canEdit = false,
  riderLiveLocations = {},
  onEditWorkerBreak,
  onReopenShift,
  onDismissSignOutWarning,
  onInspectBag,
  isAdmin = false,
  isDeveloper = false,
}) {
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const { openCustomer, openOrderEditor } = useOpsNavigation();
  const [boardType, setBoardType] = useState('both');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [selectedEntity, setSelectedEntity] = useState(null);
  const [drawerTab, setDrawerTab] = useState('overview');
  const [selectedPinIdx, setSelectedPinIdx] = useState(-1);
  const [workerHistoryRows, setWorkerHistoryRows] = useState([]);
  const [loadingWorkerHistory, setLoadingWorkerHistory] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useOverlayEscape(Boolean(selectedEntity), () => setSelectedEntity(null));

  useEffect(() => {
    setDrawerTab('overview');
    setSelectedPinIdx(-1);
    setWorkerHistoryRows([]);
  }, [selectedEntity?.id, selectedEntity?.type]);

  useEffect(() => {
    if (drawerTab !== 'history' || !selectedEntity || selectedEntity.type !== 'worker') return undefined;
    let alive = true;
    setLoadingWorkerHistory(true);
    getDocs(query(collection(db, 'worker_shifts'), where('workerId', '==', selectedEntity.id)))
      .then((snap) => {
        if (!alive) return;
        const rows = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() || {}) }))
          .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
          .slice(0, 30);
        setWorkerHistoryRows(rows);
      })
      .catch(() => { if (alive) setWorkerHistoryRows([]); })
      .finally(() => { if (alive) setLoadingWorkerHistory(false); });
    return () => { alive = false; };
  }, [drawerTab, selectedEntity]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const shiftByWorker = useMemo(() => {
    const m = new Map();
    for (const s of shifts || []) {
      if (s.workerId) m.set(s.workerId, s);
    }
    return m;
  }, [shifts]);

  const activeBags = useMemo(
    () => (bags || []).filter((b) => ['assigned', 'at_store', 'out_for_delivery', 'in_use'].includes(String(b?.status || '').toLowerCase())),
    [bags],
  );

  const actorNameById = useMemo(() => {
    const m = new Map();
    for (const w of workers || []) {
      const name = String(w.name || '').trim();
      if (!name) continue;
      if (w.id) {
        m.set(String(w.id).trim().toLowerCase(), name);
        m.set(`worker_${String(w.id).trim()}`.toLowerCase(), name);
      }
      if (w.uid) m.set(String(w.uid).trim().toLowerCase(), name);
      if (w.internal_email) m.set(String(w.internal_email).trim().toLowerCase(), name);
    }
    for (const r of riders || []) {
      const name = String(r.name || '').trim();
      if (!name) continue;
      if (r.id) m.set(String(r.id).trim().toLowerCase(), name);
      if (r.uid) m.set(String(r.uid).trim().toLowerCase(), name);
      if (r.email) m.set(String(r.email).trim().toLowerCase(), name);
    }
    return m;
  }, [workers, riders]);

  const orderByIdMap = useMemo(() => {
    const m = new Map();
    for (const o of orders || []) {
      if (o?.id) m.set(String(o.id).trim(), o);
    }
    return m;
  }, [orders]);

  const formatActorDisplay = (ev) => {
    if (ev?.worker_name && String(ev.worker_name).trim()) return String(ev.worker_name).trim();
    const rawActor = String(ev?.actor_id || ev?.by || '').trim();
    if (rawActor) {
      const mapped = actorNameById.get(rawActor.toLowerCase());
      if (mapped) return mapped;
      if (rawActor.includes('@')) return rawActor.split('@')[0];
      if (!/^[A-Za-z0-9_-]{18,}$/.test(rawActor)) return rawActor;
    }
    return 'Store App';
  };

  const formatOrderRef = (orderId, orderNumber) => {
    const cleanNum = String(orderNumber ?? '').trim().replace(/^#/, '');
    if (cleanNum && /^\d{1,10}$/.test(cleanNum)) return `#${cleanNum}`;
    const oid = String(orderId || '').trim();
    if (!oid) return cleanNum ? `Ref ${cleanNum}` : '';
    const ord = orderByIdMap.get(oid);
    if (ord?.globalOrderNumber && /^\d{1,10}$/.test(String(ord.globalOrderNumber).trim())) {
      return `#${String(ord.globalOrderNumber).trim()}`;
    }
    return `Ref ${cleanNum || oid.slice(-6).toUpperCase()}`;
  };

  const formatRoleLabel = (role) => {
    const raw = String(role || '').trim();
    if (!raw) return 'Staff';
    const mapped = WORKER_ROLE_LABELS[inferWorkerRoleId(raw)];
    if (mapped) return mapped;
    return raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  };

  const auditEvents = useMemo(() => {
    const auditTypes = new Set([
      'slot_override_rack_full',
      'slot_override_undone',
      'bag_swapped',
      'bag_added_split',
      'bag_moved_order',
      'qr_pasted',
      'qr_paste_undone',
      'bag_code_replaced',
    ]);
    return (bagHistory || [])
      .filter((ev) => auditTypes.has(ev.event || ev.action))
      .sort((a, b) => Number(tsToDate(b.timestamp || b.at)?.getTime() || 0) - Number(tsToDate(a.timestamp || a.at)?.getTime() || 0));
  }, [bagHistory]);

  const gpsTrailByWorkerId = useMemo(() => {
    const m = new Map();
    for (const w of workers || []) {
      const sh = shiftByWorker.get(w.id) || null;
      const myLogs = (activityLogs || [])
        .filter((l) => l.workerId === w.id)
        .sort((a, b) => Number(tsToDate(b.timestamp || b.timestampMs)?.getTime() || 0) - Number(tsToDate(a.timestamp || a.timestampMs)?.getTime() || 0));
      const trail = buildWorkerGpsTrail(sh, myLogs);
      m.set(w.id, {
        trail,
        lastPingMs: trail.length > 0 ? trail[trail.length - 1].tsMs : 0,
      });
    }
    return m;
  }, [workers, shiftByWorker, activityLogs]);

  const workerCards = useMemo(() => {
    const curIstMins = istNowMins();
    const orderById = new Map();
    for (const o of orders || []) {
      if (o?.id) orderById.set(o.id, o);
    }
    return (workers || []).map((w) => {
      const sh = shiftByWorker.get(w.id) || null;
      const email = String(w.internal_email || '').toLowerCase();
      const myLogs = (activityLogs || [])
        .filter((l) => l.workerId === w.id)
        .sort((a, b) => Number(tsToDate(b.timestamp || b.timestampMs)?.getTime() || 0) - Number(tsToDate(a.timestamp || a.timestampMs)?.getTime() || 0));

      const myBagEvents = (bagHistory || [])
        .filter((ev) => {
          const evWid = String(ev.worker_id || '').trim();
          const evActor = String(ev.actor_id || '').toLowerCase();
          const evWName = String(ev.worker_name || '').toLowerCase();
          return (
            evWid === w.id ||
            evActor === `worker_${w.id}`.toLowerCase() ||
            (email && evActor === email) ||
            (w.name && evWName === w.name.toLowerCase())
          );
        })
        .sort((a, b) => Number(tsToDate(b.timestamp || b.at)?.getTime() || 0) - Number(tsToDate(a.timestamp || a.at)?.getTime() || 0));

      const completedOrderIds = new Set();
      const touchedOrderIds = new Set();
      for (const ev of myBagEvents) {
        if (ev.order_id) {
          touchedOrderIds.add(String(ev.order_id));
          if (ev.event === 'ready_for_dispatch' || ev.event === 'ready_for_finishing' || ev.event === 'tagged') {
            completedOrderIds.add(String(ev.order_id));
          }
        }
      }

      const st = String(sh?.status || '').toLowerCase();
      const checkedOut = st === 'checked_out' || Boolean(sh?.check_out_at && st !== 'between_blocks' && st !== 'reopened');
      const betweenBlocks = st === 'between_blocks';
      const reopened = st === 'reopened' && !checkedOut;
      const onBreak = Boolean(sh?.break_start_at && !sh?.break_end_at && !checkedOut && !reopened);
      const checkedIn = Boolean(sh?.check_in_at && !checkedOut && !reopened && !betweenBlocks);

      const schedule = resolveWorkerSchedule(w);
      const breakPolicyText = formatBreakPolicySummary(w);
      const isNoBreak = breakPolicyText === 'No breaks' || sh?.break_policy_mode === 'no_break';
      const rawAllow =
        sh?.break_allowance_mins !== undefined && sh?.break_allowance_mins !== null
          ? Number(sh.break_allowance_mins)
          : (w.break_window_allowance_mins !== undefined && w.break_window_allowance_mins !== null
              ? Number(w.break_window_allowance_mins)
              : (w.break_duration_mins !== undefined && w.break_duration_mins !== null
                  ? Number(w.break_duration_mins)
                  : (w.break_allowance_mins !== undefined && w.break_allowance_mins !== null
                      ? Number(w.break_allowance_mins)
                      : 60)));
      const allowance = isNoBreak ? 0 : (Number.isFinite(rawAllow) ? Math.max(0, rawAllow) : 60);
      const grace = Number(w.break_grace_mins || 0);
      let activeBreakMins = 0;
      if (onBreak && sh?.break_start_at) {
        const bs = tsToDate(sh.break_start_at);
        if (bs) activeBreakMins = Math.max(0, Math.round((nowMs - bs.getTime()) / 60000));
      }
      const recordedBreakMins = Number(sh?.break_minutes || 0);
      const totalBreakMins = onBreak ? recordedBreakMins + activeBreakMins : recordedBreakMins;
      const breakOverdue = allowance > 0 && (Boolean(sh?.break_overdue) || totalBreakMins > allowance + grace);
      const gpsEntry = gpsTrailByWorkerId.get(w.id);
      const gpsTrail = gpsEntry?.trail || [];
      const lastPingMs = gpsEntry?.lastPingMs || 0;
      const winStart = hhmmToMins(w.break_window_start);
      const winEnd = hhmmToMins(w.break_window_end);
      let breakOutsideWindow = Boolean(sh?.break_outside_window);
      if (onBreak && sh?.break_start_at && winStart != null && winEnd != null) {
        const bsDate = tsToDate(sh.break_start_at);
        if (bsDate) {
          const istD = new Date(bsDate.getTime() + 5.5 * 3600e3);
          const bsMins = istD.getUTCHours() * 60 + istD.getUTCMinutes();
          if (bsMins < winStart || bsMins > winEnd) breakOutsideWindow = true;
        }
      }

      const activeCheckInDate = tsToDate(sh?.check_in_at);
      const sessionElapsed = (checkedIn || onBreak) && activeCheckInDate ? Math.max(0, Math.round((nowMs - activeCheckInDate.getTime()) / 60000)) : 0;
      const recordedBreakInBlock = Math.max(0, Number(sh?.break_minutes || 0) - Number(sh?.prior_break_minutes || 0));
      const workedMins = isToday && (checkedIn || onBreak)
        ? Number(sh?.prior_worked_minutes || 0) + Math.max(0, sessionElapsed - recordedBreakInBlock - activeBreakMins)
        : Number(sh?.worked_minutes || sh?.prior_worked_minutes || 0);

      const latestLogDate = tsToDate(myLogs[0]?.timestamp || myLogs[0]?.timestampMs);
      const latestBagDate = tsToDate(myBagEvents[0]?.timestamp || myBagEvents[0]?.at);
      const lastEventDate = latestLogDate && latestBagDate ? (latestLogDate > latestBagDate ? latestLogDate : latestBagDate) : (latestLogDate || latestBagDate);
      const minsSinceLast = lastEventDate ? Math.max(0, Math.round((nowMs - lastEventDate.getTime()) / 60000)) : 999;

      const bagsDone = Math.max(Number(sh?.bags_processed || 0), myBagEvents.length);
      let column = 'signed_out';
      let subStatus = checkedOut ? 'Checked Out' : 'Not Signed In';
      if (!isToday && (onBreak || checkedIn || betweenBlocks || reopened)) {
        column = 'signed_out';
        subStatus = onBreak ? 'Unclosed Break' : 'Shift Not Closed';
      } else if (onBreak) {
        column = 'on_break';
        subStatus = betweenBlocks ? 'Break Between Shifts' : 'On Break';
      } else if (checkedIn) {
        const recentlyCheckedIn = activeCheckInDate && Math.round((nowMs - activeCheckInDate.getTime()) / 60000) <= 45;
        const activeOnBags = bagsDone > 0 || (latestBagDate && Math.round((nowMs - latestBagDate.getTime()) / 60000) <= 60);
        if (activeOnBags || recentlyCheckedIn || minsSinceLast <= 45) {
          column = 'working';
          subStatus = bagsDone > 0 ? 'Active Floor Work' : 'Checked In';
        } else {
          column = 'idle';
          subStatus = `Idle (${minsSinceLast}m)`;
        }
      } else if (betweenBlocks || reopened) {
        column = 'idle';
        subStatus = reopened ? 'Re-Check-In Allowed' : 'Between Shift Blocks';
      }

      const timeline = [
        ...myLogs.map((l) => ({
          id: `log_${l.id}`,
          kind: 'shift',
          time: l.timestamp || l.timestampMs,
          title: LOG_LABELS[l.action] || l.action,
          detail: l.note || '',
          location: l.location || null,
        })),
        ...myBagEvents.map((ev) => {
          const evKey = ev.event || ev.action || '';
          const titlePrefix = LOG_LABELS[evKey] || stageMeta(ev.event).label || evKey || 'Bag Action';
          const moveDesc = ev.previous_slot_id && ev.slot_id ? `${ev.previous_slot_id} -> ${ev.slot_id}` : ev.slot_id ? `Rack ${ev.slot_id}` : '';
          const occCount = Array.isArray(ev.slot_occupancy_before) ? ev.slot_occupancy_before.length : 0;
          const evOrdId = String(ev.order_id || '').trim();
          const evOrd = evOrdId ? orderById.get(evOrdId) || null : null;
          return {
            id: `bag_${ev.id}`,
            kind: 'bag',
            time: ev.timestamp || ev.at,
            title: `${titlePrefix} · ${ev.bag_code || ev.bag_id || ''}`,
            orderId: evOrdId,
            orderNumber: ev.order_number || evOrd?.globalOrderNumber || '',
            customerName: ev.customer_name || ev.current_customer_name || evOrd?.userName || evOrd?.customerName || '',
            order: evOrd,
            detail: [
              ev.order_number ? `Order #${ev.order_number}` : '',
              moveDesc,
              occCount > 0 ? `Rack had ${occCount} bag${occCount === 1 ? '' : 's'}` : '',
              ev.cloth_count ? `${ev.cloth_count} pcs` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            location: null,
          };
        }),
      ].sort((a, b) => Number(tsToDate(b.time)?.getTime() || 0) - Number(tsToDate(a.time)?.getTime() || 0));

      const pendingItems = [];
      const isInactive = String(w.status || 'active').toLowerCase() === 'inactive';
      if (!isInactive) {
        const schedStart = schedule?.overviewStart || w.shift_start || '09:00';
        const schedEnd = schedule?.overviewEnd || w.shift_end || '19:00';
        const shiftStartMins = hhmmToMins(schedStart);
        const shiftEndMins = hhmmToMins(schedEnd);
        if (!sh?.first_check_in_at && !sh?.check_in_at) {
          if (!isToday || (shiftStartMins != null && curIstMins > shiftStartMins + 15)) {
            pendingItems.push(`No check-in logged (shift starts ${schedStart})`);
          }
        }
        if ((checkedIn || onBreak) && (!isToday || (shiftEndMins != null && curIstMins > shiftEndMins + 30))) {
          pendingItems.push(isToday ? `Past shift end (${schedEnd}) without check-out` : 'Shift check-out missing for this date');
        }
        if (sh?.signed_out_warning) {
          pendingItems.push('Signed out of Store App while still checked in');
        }
        if (breakOverdue) {
          pendingItems.push(`Break exceeded limit (${totalBreakMins}m used vs ${allowance}m${grace ? `+${grace}m` : ''} allowed)`);
        }
        if (breakOutsideWindow && w.break_window_start && w.break_window_end) {
          pendingItems.push(`Break started outside allowed window (${w.break_window_start}–${w.break_window_end})`);
        }
        if (betweenBlocks) {
          pendingItems.push(`Waiting to check in for Block ${(Number(sh?.active_block_index) || 0) + 1}`);
        }
        const totalBlocks = Array.isArray(w.shift_blocks) ? w.shift_blocks.length : 0;
        const doneBlocks = Array.isArray(sh?.completed_blocks) ? sh.completed_blocks.length : 0;
        if (totalBlocks > 0 && doneBlocks < totalBlocks && (checkedOut || !isToday)) {
          pendingItems.push(`Completed ${doneBlocks}/${totalBlocks} scheduled shift blocks`);
        }
      }

      const explicitlyAssignedBags = activeBags.filter(
        (b) => String(b.assigned_worker_id || '').trim() === String(w.id),
      );
      const rolePendingBags = activeBags.filter((b) => workerCanHandleBag(w, b));
      const mergedQueueMap = new Map();
      for (const b of [...explicitlyAssignedBags, ...rolePendingBags]) {
        if (!mergedQueueMap.has(b.id)) {
          const ord = b.current_order_id ? orderById.get(b.current_order_id) || null : null;
          mergedQueueMap.set(b.id, {
            bag: b,
            order: ord,
            explicit: String(b.assigned_worker_id || '').trim() === String(w.id),
            fullAddress: getOrderFullAddress(ord, b),
            area: getOrderCanonicalArea(ord, b),
          });
        }
      }
      const activeQueueEntries = Array.from(mergedQueueMap.values()).slice(0, 20);
      if (isToday && !checkedOut && !isInactive && rolePendingBags.length > 0 && w.store_role !== 'b2b') {
        pendingItems.push(`${rolePendingBags.length} queued bag${rolePendingBags.length === 1 ? '' : 's'} waiting in ${w.role || w.store_role} queue`);
      }

      return {
        type: 'worker',
        id: w.id,
        worker: w,
        shift: sh,
        name: w.name || w.id,
        roleLabel: w.role || w.store_role || 'Floor',
        column,
        subStatus,
        isInactive,
        workedMins,
        bagsDone,
        ordersCompleted: completedOrderIds.size || touchedOrderIds.size,
        totalBreakMins,
        breakAllowance: allowance,
        isNoBreak,
        breakPolicyText,
        breakOverdue,
        breakOutsideWindow,
        schedule,
        gpsTrail,
        lastPingMs,
        signedOutWarn: Boolean(sh?.signed_out_warning),
        checkInTime: sh?.first_check_in_at || sh?.check_in_at || null,
        checkOutTime: sh?.check_out_at || null,
        lastLocation: sh?.check_out_location || sh?.last_location || sh?.check_in_location || null,
        timeline,
        pendingItems,
        rolePendingBags: rolePendingBags.slice(0, 12),
        explicitlyAssignedBags,
        activeQueueEntries,
      };
    });
  }, [workers, shiftByWorker, gpsTrailByWorkerId, activityLogs, bagHistory, activeBags, orders, isToday, nowMs]);

  const riderCards = useMemo(() => {
    const bagByOrder = new Map();
    for (const b of bags || []) {
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      if (!bagByOrder.has(oid)) bagByOrder.set(oid, []);
      bagByOrder.get(oid).push(b);
    }

    return (riders || [])
      .filter((r) => isActiveDispatchRider(r))
      .map((r) => {
        const rid = r.id;
        const rEmail = String(r.email || '').toLowerCase();
        const loc = riderLiveLocations?.[rid] || null;
        const locMs = tsToDate(loc?.updatedAt || loc?.timestamp)?.getTime() || 0;
        const gpsStale = isToday && locMs > 0 && (nowMs - locMs) > 12 * 60e3;
        const myOrders = (orders || []).filter(
          (o) => o.riderId === rid || o.pickupRiderId === rid || o.deliveryRiderId === rid,
        );
        const isDeliveredDone = (st) =>
          st === 'delivered' ||
          st === 'delivered_at_next_door' ||
          st === 'delivered at next door' ||
          st === 'completed';

        const completedOrders = myOrders.filter((o) => {
          const st = effectiveOrderStatus(o);
          const doneDay = toIstDay(o.deliveredAt || o.updatedAt);
          const pickedDay = toIstDay(o.pickedUpAt || o.updatedAt);
          if (isDeliveredDone(st) && doneDay === selectedDate) return true;
          if (pickedDay === selectedDate && (o.riderId === rid || o.pickupRiderId === rid) && ['picked up', 'reached laundry facility', 'processing', 'ready for delivery'].some((k) => st.includes(k))) return true;
          return false;
        });
        const partialInfo = collectRiderPartialTrips(r, orders, { dateFrom: selectedDate, dateTo: selectedDate });

        const todayKey = todayIstDay(nowMs);
        const activeTodayLegEntries = [];
        for (const o of orders || []) {
          if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) continue;
          if (isTestOrderLike(o) || isPureStoreWalkIn(o)) continue;
          const legInfo = resolveActiveLegAndRider(o);
          if (!legInfo.leg || legInfo.riderId !== rid) continue;
          const dInfo = classifyOrderDelay(o, { referenceDay: todayKey, nowMs });
          const isFuture =
            (legInfo.leg === 'pickup' && Boolean(dInfo?.pickupDay && dInfo.pickupDay > todayKey)) ||
            (legInfo.leg === 'delivery' && Boolean(dInfo?.dropDay && dInfo.dropDay > todayKey) && !dInfo?.isOperationalDelay);
          if (isFuture) continue;
          activeTodayLegEntries.push({ order: o, leg: legInfo.leg, dInfo });
        }

        const pendingPickups = activeTodayLegEntries.filter((x) => x.leg === 'pickup').map((x) => x.order);
        const activeDeliveries = activeTodayLegEntries.filter((x) => x.leg === 'delivery').map((x) => x.order);
        const openAssignedMap = new Map();
        for (const entry of activeTodayLegEntries) {
          const o = entry.order;
          if (!openAssignedMap.has(o.id)) {
            const ordBags = bagByOrder.get(o.id) || [];
            openAssignedMap.set(o.id, {
              order: o,
              leg: entry.leg,
              bags: ordBags,
              fullAddress: getOrderFullAddress(o, ordBags[0] || null),
              area: getOrderCanonicalArea(o, ordBags[0] || null),
              isOverdue: Boolean(entry.dInfo?.isOperationalDelay),
            });
          }
        }
        const inTransitDeliveries = activeDeliveries.filter((o) => {
          const st = effectiveOrderStatus(o);
          return st.includes('out for delivery') || st.includes('delivery partner') || st.includes('partial');
        });
        const queuedReadyDeliveries = activeDeliveries.filter((o) => {
          const st = effectiveOrderStatus(o);
          return st.includes('ready for delivery') && !st.includes('out for delivery') && !st.includes('delivery partner');
        });
        const assignedOpenOrders = Array.from(openAssignedMap.values()).sort((a, b) => {
          const score = (entry) => {
            const st = effectiveOrderStatus(entry.order);
            if (st.includes('out for delivery') || st.includes('delivery partner')) return 0;
            if (entry.leg === 'pickup') return 1;
            if (st.includes('partial')) return 2;
            return 3;
          };
          return score(a) - score(b);
        });
        const rShift = riderShifts?.[rid] || null;
        const dailyLoad = assignedOpenOrders.length;

        const myBagScans = (bagHistory || []).filter((ev) => {
          const a = String(ev.actor_id || '').toLowerCase();
          return ev.rider_id === rid || a === rid.toLowerCase() || (rEmail && a === rEmail);
        });

        const outBags = (bags || []).filter(
          (b) => String(b.status || '').toLowerCase() === 'out_for_delivery' && inTransitDeliveries.some((o) => o.id === b.current_order_id),
        );

        let column = r.onDuty ? 'available' : 'offline';
        let subStatus = r.onDuty ? 'Online / Ready' : 'Off Duty';
        if (inTransitDeliveries.length > 0 || outBags.length > 0) {
          column = 'delivery';
          subStatus = `${inTransitDeliveries.length || outBags.length} Out for Delivery${gpsStale ? ' (GPS stale)' : ''}`;
        } else if (pendingPickups.length > 0 && assignedOpenOrders[0]?.leg === 'pickup') {
          column = 'pickup';
          subStatus = `${pendingPickups.length} Pickup Leg${pendingPickups.length === 1 ? '' : 's'}${queuedReadyDeliveries.length > 0 ? ` · ${queuedReadyDeliveries.length} queued` : ''}`;
        } else if (inTransitDeliveries.length > 0 || outBags.length > 0) {
          column = r.onDuty ? 'available' : 'offline';
          subStatus = `${inTransitDeliveries.length || outBags.length} Delivery (GPS stale)`;
        } else if (pendingPickups.length > 0) {
          column = 'pickup';
          subStatus = `${pendingPickups.length} Pickup Leg${pendingPickups.length === 1 ? '' : 's'}`;
        } else if (queuedReadyDeliveries.length > 0) {
          column = 'available';
          subStatus = `${queuedReadyDeliveries.length} Ready (Queued)`;
        }

        const timeline = [
          ...completedOrders.map((o) => ({
            id: `ord_${o.id}`,
            kind: 'order',
            time: o.deliveredAt || o.pickedUpAt || o.updatedAt,
            title: `Order #${o.globalOrderNumber || o.id} · ${o.status}`,
            orderId: o.id,
            orderNumber: o.globalOrderNumber || o.id.slice(-6).toUpperCase(),
            customerName: o.userName || o.customerName || 'Customer',
            customerPhone: o.userMobile || o.phoneNumber || '',
            order: o,
            detail: `${o.userName || o.customerName || 'Customer'}${bagByOrder.get(o.id)?.length ? ` · ${bagByOrder.get(o.id).map(bagDisplayCode).join(', ')}` : ''}`,
            location: null,
          })),
          ...partialInfo.trips.map((t, idx) => ({
            id: `part_${t.orderId}_${idx}`,
            kind: 'order',
            time: t.atMs || null,
            title: `Part delivery #${t.globalOrderNumber || t.orderId.slice(-6).toUpperCase()} (${t.bagIds.length} bag${t.bagIds.length === 1 ? '' : 's'})`,
            orderId: t.orderId,
            orderNumber: t.globalOrderNumber || t.orderId.slice(-6).toUpperCase(),
            customerName: t.userName || 'Customer',
            customerPhone: '',
            detail: `${t.bagIds.join(', ') || 'Bags'} · Paid ₹${fmtInrPlain(t.amountPaid)}${t.amountLeft > 0 ? ` · Left ₹${fmtInrPlain(t.amountLeft)}` : ''}${t.reasonText ? ` · ${t.reasonText}` : ''}`,
            location: null,
          })),
          ...myBagScans.map((ev) => ({
            id: `bag_${ev.id}`,
            kind: 'bag',
            time: ev.timestamp || ev.at,
            title: `Bag ${ev.bag_code || ev.bag_id || ''} · ${ev.event || ev.action || 'Scan'}`,
            orderId: String(ev.order_id || '').trim(),
            orderNumber: ev.order_number || '',
            customerName: ev.customer_name || ev.current_customer_name || '',
            detail: ev.order_id ? `Order ${formatOrderRef(ev.order_id, ev.order_number)}` : '',
            location: null,
          })),
        ].sort((a, b) => Number(tsToDate(b.time)?.getTime() || 0) - Number(tsToDate(a.time)?.getTime() || 0));

        const pendingItems = [];
        for (const o of pendingPickups) {
          pendingItems.push(`Pickup pending: #${o.globalOrderNumber || o.id} (${o.userName || o.customerName || 'Customer'} · ${o.area || ''})`);
        }
        for (const o of activeDeliveries) {
          pendingItems.push(`Delivery pending: #${o.globalOrderNumber || o.id} (${o.userName || o.customerName || 'Customer'} · ${o.area || ''})`);
        }

        return {
          type: 'rider',
          id: rid,
          rider: r,
          name: r.name || r.email || rid,
          phone: r.phone || '',
          areas: Array.isArray(r.assignedAreas) ? r.assignedAreas : [],
          onDuty: Boolean(r.onDuty),
          column,
          subStatus,
          ordersCompleted: completedOrders.length,
          partialTrips: partialInfo.totalTrips,
          partialCollected: partialInfo.totalCollected,
          bagsDone: myBagScans.length,
          pendingCount: pendingPickups.length + activeDeliveries.length,
          assignedOpenOrders,
          dailyLoad,
          riderShift: rShift,
          timeline,
          pendingItems,
          activeBags: outBags,
        };
      });
  }, [riders, riderShifts, riderLiveLocations, orders, bags, bagHistory, selectedDate, isToday, nowMs]);

  const filteredWorkers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workerCards.filter((c) => {
      if (roleFilter !== 'all' && String(c.worker?.store_role || '') !== roleFilter) return false;
      if (!q) return true;
      return [c.name, c.roleLabel, c.worker?.internal_email, c.subStatus]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [workerCards, search, roleFilter]);

  const filteredRiders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return riderCards.filter((c) => {
      if (!q) return true;
      return [c.name, c.phone, ...(c.areas || []), c.subStatus]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [riderCards, search]);

  const activeEntity = useMemo(() => {
    if (!selectedEntity) return null;
    if (selectedEntity.type === 'worker') return workerCards.find((c) => c.id === selectedEntity.id) || null;
    return riderCards.find((c) => c.id === selectedEntity.id) || null;
  }, [selectedEntity, workerCards, riderCards]);

  const buildEodData = () => {
    const workerHeaders = [
      'Date (IST)',
      'Worker',
      'Role',
      'Status',
      'First Check-In',
      'Check-Out',
      'Net Worked',
      'Break Used (m)',
      'Break Policy',
      'Break Compliance',
      'Orders Completed',
      'Bags Processed',
      'What Was Done',
      'Not Done / Missed / Pending',
    ];
    const workerRows = filteredWorkers.map((c) => [
      selectedDate,
      c.name,
      c.roleLabel,
      c.subStatus,
      fmtTime(c.checkInTime),
      fmtTime(c.checkOutTime),
      fmtDuration(c.workedMins),
      c.totalBreakMins,
      c.breakPolicyText,
      c.breakOverdue ? 'Overdue' : c.breakOutsideWindow ? 'Outside Window' : 'OK',
      c.ordersCompleted,
      c.bagsDone,
      c.timeline.slice(0, 6).map((t) => `${fmtTime(t.time)} ${t.title}`).join('; ') || 'No floor activity logged',
      c.pendingItems.join('; ') || 'None',
    ]);

    const timelineHeaders = ['Date (IST)', 'Person', 'Type', 'Time (IST)', 'Action', 'Details', 'GPS'];
    const timelineRows = [];
    for (const c of filteredWorkers) {
      for (const t of c.timeline) {
        const loc = t.location;
        timelineRows.push([
          selectedDate,
          c.name,
          'Worker',
          fmtTime(t.time),
          t.title,
          t.detail || '',
          loc?.lat != null ? `${Number(loc.lat).toFixed(5)}, ${Number(loc.lng).toFixed(5)}` : '',
        ]);
      }
    }
    for (const r of filteredRiders) {
      for (const t of r.timeline) {
        timelineRows.push([selectedDate, r.name, 'Rider', fmtTime(t.time), t.title, t.detail || '', '']);
      }
    }

    const riderHeaders = [
      'Date (IST)',
      'Rider',
      'Phone',
      'Areas',
      'Board Column',
      'Orders Completed',
      'Part Delivery Trips',
      'Part Delivery Collected (₹)',
      'Bag Scans',
      'Pending Pickups / Deliveries',
    ];
    const riderRows = filteredRiders.map((r) => [
      selectedDate,
      r.name,
      r.phone || '—',
      r.areas.join(', ') || '—',
      r.subStatus,
      r.ordersCompleted,
      r.partialTrips || 0,
      r.partialCollected || 0,
      r.bagsDone,
      r.pendingItems.join('; ') || 'None',
    ]);

    return { workerHeaders, workerRows, timelineHeaders, timelineRows, riderHeaders, riderRows };
  };

  const handleExportCsv = () => {
    const { workerHeaders, workerRows } = buildEodData();
    downloadCsvFile(`andes_eod_workers_${selectedDate}.csv`, [workerHeaders, ...workerRows]);
  };

  const handleExportExcel = () => {
    const { workerHeaders, workerRows, timelineHeaders, timelineRows, riderHeaders, riderRows } = buildEodData();
    downloadExcelWorkbook(`andes_eod_activity_${selectedDate}.xls`, [
      { name: 'Workers EOD', rows: [workerHeaders, ...workerRows] },
      { name: 'Activity Timeline', rows: [timelineHeaders, ...timelineRows] },
      { name: 'Riders EOD', rows: [riderHeaders, ...riderRows] },
    ]);
  };

  const handleExportPdf = () => {
    const { workerHeaders, workerRows } = buildEodData();
    const totalOrders = filteredWorkers.reduce((s, c) => s + c.ordersCompleted, 0);
    const totalBags = filteredWorkers.reduce((s, c) => s + c.bagsDone, 0);
    const activeCount = filteredWorkers.filter((c) => c.column !== 'signed_out').length;
    printActivityReportPdf({
      title: `Andes Store EOD Activity Report · ${selectedDate}`,
      subtitle: `Store Workers & Floor Productivity (${isToday ? 'Live Snapshot' : 'Historical Report'})`,
      metaItems: [
        { label: 'Workers', value: filteredWorkers.length },
        { label: 'On Shift', value: activeCount },
        { label: 'Orders Done', value: totalOrders },
        { label: 'Bags Processed', value: totalBags },
      ],
      headers: workerHeaders,
      rows: workerRows,
    });
  };

  const workerRolesList = useMemo(
    () => Array.from(new Set((workers || []).map((w) => w.store_role).filter(Boolean))),
    [workers],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Clean Control Header */}
      <div className="ck-bento" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, letterSpacing: '-0.015em', color: 'var(--ck-text)' }}>
                Live Activity
              </h2>
              {isToday ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 600, color: 'var(--ck-ok)' }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--ck-ok)' }} />
                  Live
                </span>
              ) : (
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ck-warn)' }}>
                  History · {fmtDay(selectedDate)}
                </span>
              )}
              {!canEdit && (
                <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)', padding: '2px 7px', borderRadius: 999, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
                  View only
                </span>
              )}
              {loadingHistory && <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Syncing…</span>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', marginTop: 2 }}>
              Select any team member to review shifts, assigned queues, GPS trail, and activity log.
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button type="button" className="ck-btn-secondary" style={{ padding: '6px 11px', fontSize: 12 }} onClick={handleExportCsv}>
              <Download size={12} /> CSV
            </button>
            <button type="button" className="ck-btn-secondary" style={{ padding: '6px 11px', fontSize: 12 }} onClick={handleExportExcel}>
              <Download size={12} /> Excel
            </button>
            <button type="button" className="ck-btn-primary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={handleExportPdf}>
              <FileText size={12} /> EOD PDF
            </button>
          </div>
        </div>

        {/* Calm Segmented Toolbar */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 12, borderTop: '1px solid var(--ck-border)' }}>
          <div style={{ display: 'inline-flex', gap: 2, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-rail)', padding: 3, maxWidth: '100%', overflowX: 'auto' }}>
            {[
              { id: 'workers', label: 'Workers', count: loadingHistory ? null : filteredWorkers.length },
              { id: 'riders', label: 'Riders', count: loadingHistory ? null : filteredRiders.length },
              { id: 'both', label: 'Both', count: null },
              { id: 'audit', label: 'Audit Feed', count: loadingHistory ? null : auditEvents.length },
            ].map((opt) => {
              const active = boardType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBoardType(opt.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                    borderRadius: 7,
                    padding: '5px 10px',
                    fontSize: 12,
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    background: active ? 'var(--ck-surface-2)' : 'transparent',
                    color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                    transition: 'background 120ms ease, color 120ms ease, border-color 120ms ease',
                  }}
                >
                  <span>{opt.label}</span>
                  {opt.count != null && (
                    <span className="tabular" style={{ fontSize: 10.5, color: active ? 'var(--ck-text-dim)' : 'var(--ck-text-muted)' }}>
                      {opt.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 180 }}>
            <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
            <input
              className="ck-input"
              style={{ paddingLeft: 30, fontSize: 12, paddingTop: 6, paddingBottom: 6 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, role, area…"
            />
          </div>

          {boardType !== 'riders' && (
            <select
              className="ck-input"
              style={{ width: 'auto', fontSize: 12, fontWeight: 600, paddingTop: 6, paddingBottom: 6 }}
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              <option value="all">All Roles</option>
              {workerRolesList.map((r) => (
                <option key={r} value={r}>{formatRoleLabel(r)}</option>
              ))}
            </select>
          )}

          <div style={{ display: 'inline-flex', gap: 2, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-rail)', padding: 3 }}>
            {[
              { offset: 0, label: 'Today' },
              { offset: -1, label: 'Yesterday' },
            ].map(({ offset, label }) => {
              const target = shiftDateIst(offset);
              const active = selectedDate === target;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => onDateChange?.(target)}
                  style={{
                    border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                    borderRadius: 7,
                    padding: '4px 9px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: active ? 'var(--ck-surface-2)' : 'transparent',
                    color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', borderRadius: 9, padding: '5px 10px', fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
            <Calendar size={12} style={{ color: 'var(--ck-text-muted)' }} />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => e.target.value && onDateChange?.(e.target.value)}
              style={{ border: 'none', background: 'transparent', fontFamily: 'ui-monospace, monospace', fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text)', outline: 'none' }}
            />
          </label>
        </div>

        {/* Unified Monochrome Summary Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 1, background: 'var(--ck-border)', border: '1px solid var(--ck-border)', borderRadius: 11, overflow: 'hidden' }}>
          {[
            { label: 'Working', val: filteredWorkers.filter((c) => c.column === 'working' || c.column === 'idle').length, dot: 'var(--ck-ok)' },
            { label: 'On Break', val: filteredWorkers.filter((c) => c.column === 'on_break').length, dot: filteredWorkers.some((c) => c.column === 'on_break') ? 'var(--ck-warn)' : null },
            { label: 'Off Shift', val: filteredWorkers.filter((c) => c.column === 'signed_out').length, dot: null },
            { label: 'Worked Hours', val: fmtDuration(filteredWorkers.reduce((s, c) => s + c.workedMins, 0)), dot: null },
            { label: 'Bags Done', val: filteredWorkers.reduce((s, c) => s + c.bagsDone, 0), dot: null },
            { label: 'GPS Pings', val: filteredWorkers.reduce((s, c) => s + (c.gpsTrail?.length || 0), 0), dot: null },
          ].map((k) => (
            <div key={k.label} style={{ background: 'var(--ck-surface-2)', padding: '9px 12px', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
                {k.dot && <span style={{ width: 6, height: 6, borderRadius: 999, background: k.dot, flexShrink: 0 }} />}
                <span>{k.label}</span>
              </div>
              <div className="tabular" style={{ fontSize: 17, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2, letterSpacing: '-0.02em' }}>
                {k.val}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Store Workers Kanban */}
      {(boardType === 'workers' || boardType === 'both') && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: '0 2px', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
              Store Floor Workers <span className="tabular" style={{ color: 'var(--ck-text-muted)', marginLeft: 4 }}>{filteredWorkers.length}</span>
            </span>
            <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
              {filteredWorkers.reduce((s, c) => s + c.ordersCompleted, 0)} orders · {filteredWorkers.reduce((s, c) => s + c.bagsDone, 0)} bags
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(256px, 1fr))', gap: 12, alignItems: 'start' }}>
            {WORKER_COLUMNS.map((col) => {
              const colCards = filteredWorkers.filter((c) => c.column === col.id);
              return (
                <div key={col.id} style={{ background: 'var(--ck-rail)', borderRadius: 14, padding: 10, border: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 240 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 4px 6px', borderBottom: '1px solid var(--ck-border)' }} title={col.subtitle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 999, background: col.dotColor, flexShrink: 0 }} />
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', whiteSpace: 'nowrap' }}>{col.title}</span>
                    </div>
                    <span className="tabular" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-muted)', padding: '1px 7px', borderRadius: 999, background: 'var(--ck-surface-2)' }}>
                      {colCards.length}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {colCards.length === 0 ? (
                      <div style={{ border: '1px dashed var(--ck-border)', borderRadius: 10, padding: '22px 12px', textAlign: 'center', fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                        No workers
                      </div>
                    ) : (
                      colCards.map((c) => {
                        const lastEv = c.timeline[0];
                        return (
                          <div
                            key={c.id}
                            role="button"
                            tabIndex={0}
                            className="ck-bento-interactive"
                            onClick={() => setSelectedEntity({ type: 'worker', id: c.id })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedEntity({ type: 'worker', id: c.id });
                              }
                            }}
                            style={{
                              width: '100%',
                              textAlign: 'left',
                              background: 'var(--ck-surface)',
                              border: '1px solid var(--ck-border)',
                              borderRadius: 12,
                              padding: '12px 13px',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 10,
                              transition: 'border-color 140ms ease, background 140ms ease',
                            }}
                          >
                            {/* Identity Row */}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                                <div style={{ position: 'relative', width: 32, height: 32, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700, color: 'var(--ck-text)', flexShrink: 0, letterSpacing: '0.02em' }}>
                                  {getInitials(c.name)}
                                  <span style={{ position: 'absolute', right: -1, bottom: -1, width: 9, height: 9, borderRadius: 999, background: col.dotColor, border: '2px solid var(--ck-surface)' }} />
                                </div>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {c.name}
                                    </span>
                                    {c.signedOutWarn && (
                                      <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--ck-danger)', flexShrink: 0 }} title="Signed out while checked in" />
                                    )}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {c.roleLabel}{c.isInactive ? ' · Inactive' : ''}
                                  </div>
                                </div>
                              </div>
                              <span className="tabular" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)', flexShrink: 0 }}>
                                {fmtDuration(c.workedMins)}
                              </span>
                            </div>

                            {/* Clean Inline Metrics */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, padding: '7px 10px', borderRadius: 9, background: 'var(--ck-surface-2)' }}>
                              <div>
                                <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Orders</div>
                                <div className="tabular" style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>{c.ordersCompleted}</div>
                              </div>
                              <div>
                                <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Bags</div>
                                <div className="tabular" style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>{c.bagsDone}</div>
                              </div>
                              <div>
                                <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Break</div>
                                <div
                                  className="tabular"
                                  style={{
                                    fontSize: 13,
                                    fontWeight: 600,
                                    color: c.breakOverdue
                                      ? 'var(--ck-danger)'
                                      : col.id === 'on_break' || c.breakOutsideWindow
                                        ? 'var(--ck-warn)'
                                        : 'var(--ck-text)',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {c.isNoBreak ? 'Off' : `${c.totalBreakMins}m`}
                                </div>
                              </div>
                            </div>

                            {/* Quiet Schedule & Single Attention Line */}
                            {(c.schedule || c.pendingItems.length > 0 || c.signedOutWarn) && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {c.schedule && (
                                  <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {c.schedule.overviewRangeLabel}{c.schedule.isMultiShift ? ` · ${c.schedule.shiftCount} shifts` : ''}
                                    </span>
                                    {(c.worker?.linked_staff_email || c.worker?.linked_staff_uid) && (
                                      <span style={{ fontSize: 10, color: 'var(--ck-accent-2)', flexShrink: 0 }}>Linked</span>
                                    )}
                                  </div>
                                )}
                                {c.pendingItems.length > 0 && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--ck-danger)', fontWeight: 500 }}>
                                    <span style={{ width: 5, height: 5, borderRadius: 999, background: 'var(--ck-danger)', flexShrink: 0 }} />
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.pendingItems[0]}</span>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Hairline Footer */}
                            <div style={{ paddingTop: 8, borderTop: '1px solid var(--ck-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--ck-text-muted)' }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                                {lastEv?.orderId ? (
                                  <>
                                    {fmtTime(lastEv.time)} ·{' '}
                                    <button
                                      type="button"
                                      className="ck-link-btn tabular"
                                      style={{ color: 'var(--ck-text-dim)', fontWeight: 600, fontSize: 11 }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openOrderEditor(lastEv.orderId);
                                      }}
                                    >
                                      #{lastEv.orderNumber || lastEv.orderId.slice(-6).toUpperCase()}
                                    </button>
                                    {lastEv.customerName ? (
                                      <>
                                        {' · '}
                                        <button
                                          type="button"
                                          className="ck-link-btn"
                                          style={{ color: 'var(--ck-text-muted)', fontSize: 11 }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            openCustomer({
                                              name: lastEv.customerName,
                                              orderId: lastEv.orderId,
                                              order: lastEv.order || null,
                                            });
                                          }}
                                        >
                                          {lastEv.customerName}
                                        </button>
                                      </>
                                    ) : null}
                                  </>
                                ) : (
                                  lastEv ? `${fmtTime(lastEv.time)} · ${lastEv.title}` : c.subStatus
                                )}
                              </span>
                              {c.gpsTrail?.length > 0 && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--ck-text-dim)', fontWeight: 500, flexShrink: 0, fontSize: 10.5 }} title="Last GPS ping age">
                                  <MapPin size={10} /> {c.lastPingMs ? `GPS ${fmtAgo(c.lastPingMs, nowMs)}` : c.gpsTrail.length}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Delivery Riders Kanban */}
      {(boardType === 'riders' || boardType === 'both') && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: '0 2px', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
              Delivery Riders <span className="tabular" style={{ color: 'var(--ck-text-muted)', marginLeft: 4 }}>{filteredRiders.length}</span>
            </span>
            <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
              {filteredRiders.reduce((s, r) => s + r.ordersCompleted, 0)} completed · {filteredRiders.reduce((s, r) => s + r.pendingCount, 0)} open legs
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(256px, 1fr))', gap: 12, alignItems: 'start' }}>
            {RIDER_COLUMNS.map((col) => {
              const colCards = filteredRiders.filter((c) => c.column === col.id);
              return (
                <div key={col.id} style={{ background: 'var(--ck-rail)', borderRadius: 14, padding: 10, border: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 220 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 4px 6px', borderBottom: '1px solid var(--ck-border)' }} title={col.subtitle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 999, background: col.dotColor, flexShrink: 0 }} />
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', whiteSpace: 'nowrap' }}>{col.title}</span>
                    </div>
                    <span className="tabular" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-muted)', padding: '1px 7px', borderRadius: 999, background: 'var(--ck-surface-2)' }}>
                      {colCards.length}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {colCards.length === 0 ? (
                      <div style={{ border: '1px dashed var(--ck-border)', borderRadius: 10, padding: '22px 12px', textAlign: 'center', fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                        No riders
                      </div>
                    ) : (
                      colCards.map((r) => {
                        const loadPct = Math.min(100, Math.round((r.dailyLoad / Math.max(1, riderDailyOrderCap)) * 100));
                        const loadColor = r.dailyLoad >= riderDailyOrderCap ? 'var(--ck-danger)' : r.dailyLoad >= Math.ceil(riderDailyOrderCap * 0.8) ? 'var(--ck-warn)' : 'var(--ck-accent)';
                        return (
                          <div
                            key={r.id}
                            role="button"
                            tabIndex={0}
                            className="ck-bento-interactive"
                            onClick={() => setSelectedEntity({ type: 'rider', id: r.id })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedEntity({ type: 'rider', id: r.id });
                              }
                            }}
                            style={{
                              width: '100%',
                              textAlign: 'left',
                              background: 'var(--ck-surface)',
                              border: '1px solid var(--ck-border)',
                              borderRadius: 12,
                              padding: '12px 13px',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 10,
                              transition: 'border-color 140ms ease, background 140ms ease',
                            }}
                          >
                            {/* Identity Row */}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                                <div style={{ position: 'relative', width: 32, height: 32, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700, color: 'var(--ck-text)', flexShrink: 0 }}>
                                  {getInitials(r.name)}
                                  <span style={{ position: 'absolute', right: -1, bottom: -1, width: 9, height: 9, borderRadius: 999, background: col.dotColor, border: '2px solid var(--ck-surface)' }} />
                                </div>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {r.name}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {r.areas.length > 0 ? r.areas.join(', ') : 'No assigned areas'}
                                  </div>
                                </div>
                              </div>
                              <span className="tabular" style={{ fontSize: 11, fontWeight: 600, color: r.dailyLoad >= riderDailyOrderCap ? 'var(--ck-danger)' : 'var(--ck-text-dim)', flexShrink: 0 }}>
                                {r.dailyLoad}/{riderDailyOrderCap}
                              </span>
                            </div>

                            {/* Quiet Load Progress + Metrics */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '7px 10px', borderRadius: 9, background: 'var(--ck-surface-2)' }}>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                                <div>
                                  <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Done</div>
                                  <div className="tabular" style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>{r.ordersCompleted}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Open</div>
                                  <div className="tabular" style={{ fontSize: 13, fontWeight: 600, color: r.assignedOpenOrders.length > 0 ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}>{r.assignedOpenOrders.length}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Bags out</div>
                                  <div className="tabular" style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>{r.activeBags.length}</div>
                                </div>
                              </div>
                              <div style={{ height: 3, borderRadius: 999, background: 'var(--ck-border-strong)', overflow: 'hidden' }}>
                                <div style={{ width: `${loadPct}%`, height: '100%', background: loadColor, borderRadius: 999 }} />
                              </div>
                            </div>

                            <div style={{ paddingTop: 8, borderTop: '1px solid var(--ck-border)', fontSize: 11, color: 'var(--ck-text-muted)', display: 'flex', justifyContent: 'space-between', gap: 8, overflow: 'hidden' }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                                {r.assignedOpenOrders?.[0] ? (
                                  <>
                                    <span
                                      className={`ck-pill ck-pill-xs ${r.assignedOpenOrders[0].leg === 'pickup' ? 'ck-pill-blue' : 'ck-pill-ok'}`}
                                      style={{ marginRight: 4, fontSize: 9, padding: '0 4px' }}
                                    >
                                      {r.assignedOpenOrders[0].leg === 'pickup' ? 'PKP' : 'DEL'}
                                    </span>
                                    <button
                                      type="button"
                                      className="ck-link-btn tabular"
                                      style={{ color: 'var(--ck-text-dim)', fontWeight: 600, fontSize: 11 }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openOrderEditor(r.assignedOpenOrders[0].order.id);
                                      }}
                                    >
                                      {formatOrderRef(r.assignedOpenOrders[0].order.id, r.assignedOpenOrders[0].order.globalOrderNumber)}
                                    </button>
                                    {' · '}
                                    <button
                                      type="button"
                                      className="ck-link-btn"
                                      style={{ color: 'var(--ck-text-muted)', fontSize: 11 }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const ord = r.assignedOpenOrders[0].order;
                                        openCustomer({
                                          userId: ord.userId || ord.uid || '',
                                          name: ord.userName || ord.customerName || 'Customer',
                                          phone: ord.userMobile || ord.phoneNumber || '',
                                          address: r.assignedOpenOrders[0].fullAddress || '',
                                          orderId: ord.id,
                                          order: ord,
                                        });
                                      }}
                                    >
                                      {r.assignedOpenOrders[0].order.userName || r.assignedOpenOrders[0].order.customerName || 'Customer'}
                                    </button>
                                  </>
                                ) : r.timeline[0]?.orderId ? (
                                  <>
                                    {fmtTime(r.timeline[0].time)} ·{' '}
                                    <button
                                      type="button"
                                      className="ck-link-btn tabular"
                                      style={{ color: 'var(--ck-text-dim)', fontWeight: 600, fontSize: 11 }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openOrderEditor(r.timeline[0].orderId);
                                      }}
                                    >
                                      #{r.timeline[0].orderNumber || r.timeline[0].orderId.slice(-6).toUpperCase()}
                                    </button>
                                  </>
                                ) : (
                                  r.riderShift?.check_in_at ? `In ${fmtTime(r.riderShift.check_in_at_ms || r.riderShift.check_in_at)}` : r.subStatus
                                )}
                              </span>
                              {r.phone && <span className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', flexShrink: 0 }}>{maskPhone(r.phone, showRawPhone)}</span>}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Floor Slot Overrides & Bag Audit Feed */}
      {boardType === 'audit' && (
        <div className="ck-bento" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--ck-border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              <span>Rack Overrides &amp; Bag Audit Feed</span>
              <MetricFormulaEye {...(getExplainerItem('team_live', 'rack_override_audit') || {})} />
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 2 }}>
              Rack-full moves, undos, swaps, splits, and QR confirmations on {fmtDay(selectedDate)}.
            </div>
          </div>
          {auditEvents.length === 0 ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--ck-text-muted)', fontSize: 12 }}>
              No rack overrides or bag audit events logged for {fmtDay(selectedDate)}.
            </div>
          ) : (
            <div>
              {auditEvents.map((ev, idx) => {
                const evKey = ev.event || ev.action || '';
                const badgeLabel = LOG_LABELS[evKey] || evKey;
                const isUndo = evKey === 'slot_override_undone' || evKey === 'qr_paste_undone';
                const isRackFull = evKey === 'slot_override_rack_full';
                const matchedBag = (bags || []).find((b) => b.id === ev.bag_id);
                const occ = Array.isArray(ev.slot_occupancy_before) ? ev.slot_occupancy_before : [];
                return (
                  <div
                    key={ev.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      borderTop: idx === 0 ? 'none' : '1px solid var(--ck-border)',
                      padding: '10px 16px',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ width: 6, height: 6, borderRadius: 999, background: isUndo ? 'var(--ck-violet)' : isRackFull ? 'var(--ck-warn)' : 'var(--ck-accent-2)', flexShrink: 0 }} />
                        <span style={{ fontWeight: 600, color: 'var(--ck-text)' }}>{badgeLabel}</span>
                        <button
                          type="button"
                          onClick={() => matchedBag && onInspectBag?.(matchedBag)}
                          className="ck-link-btn tabular"
                          style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 600, color: 'var(--ck-accent-2)', fontSize: 11.5 }}
                        >
                          {ev.bag_code || (matchedBag ? bagDisplayCode(matchedBag) : ev.bag_id || 'Bag')}
                        </button>
                        {ev.previous_slot_id && ev.slot_id ? (
                          <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                            {ev.previous_slot_id} → {ev.slot_id}
                          </span>
                        ) : ev.slot_id ? (
                          <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                            {ev.slot_id}
                          </span>
                        ) : null}
                        {occ.length > 0 && (
                          <span style={{ fontSize: 11, color: 'var(--ck-danger)' }}>
                            had {occ.length} bag{occ.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', paddingLeft: 14 }}>
                        {(() => {
                          const actor = formatActorDisplay(ev);
                          const srcApp = formatSourceAppLabel(ev);
                          const showSrc = srcApp && !actor.toLowerCase().includes(srcApp.toLowerCase());
                          return showSrc ? `${actor} (${srcApp})` : actor;
                        })()}
                        {ev.order_id ? (
                          <>
                            {' · '}
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              style={{ color: 'var(--ck-text-dim)', fontWeight: 600, fontSize: 11 }}
                              onClick={() => openOrderEditor(ev.order_id)}
                            >
                              {formatOrderRef(ev.order_id, ev.order_number)}
                            </button>
                          </>
                        ) : null}
                        {ev.replaced_bag_id ? ` · Replaced ${ev.replaced_bag_id}` : ''}
                      </div>
                    </div>
                    <span className="tabular" style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--ck-text-muted)' }}>
                      {fmtTime(ev.timestamp || ev.at)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Detail Slide-over Inspector Drawer (portaled at zIndex 9100 below CustomerDrawer 9250 & OrderEditor 9300) */}
      {activeEntity && (() => {
        const colList = activeEntity.type === 'worker' ? WORKER_COLUMNS : RIDER_COLUMNS;
        const entityCol = colList.find((c) => c.id === activeEntity.column);
        const dotColor = entityCol?.dotColor || 'var(--ck-text-muted)';
        const drawerNode = (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeEntity.name}
          style={{ position: 'fixed', inset: 0, zIndex: 9100, background: 'var(--ck-backdrop)', backdropFilter: 'blur(4px)', display: 'flex', justifyContent: 'flex-end' }}
          onClick={() => setSelectedEntity(null)}
        >
          <div
            style={{ width: '100%', maxWidth: 520, height: '100%', background: 'var(--ck-rail)', borderLeft: '1px solid var(--ck-border-strong)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--ck-shadow-lg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Quiet Revolut-style Inspector Header */}
            <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-rail)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <div style={{ position: 'relative', width: 42, height: 42, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', display: 'grid', placeItems: 'center', fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', flexShrink: 0 }}>
                    {getInitials(activeEntity.name)}
                    <span style={{ position: 'absolute', right: 0, bottom: 0, width: 11, height: 11, borderRadius: 999, background: dotColor, border: '2px solid var(--ck-rail)' }} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--ck-text)' }}>{activeEntity.name}</strong>
                      {!canEdit && (
                        <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--ck-text-muted)', padding: '1px 6px', borderRadius: 999, border: '1px solid var(--ck-border)' }}>
                          View only
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>{activeEntity.type === 'worker' ? activeEntity.roleLabel : 'Delivery Rider'}</span>
                      <span>·</span>
                      <span style={{ color: 'var(--ck-text-dim)' }}>{activeEntity.subStatus}</span>
                      {activeEntity.type === 'rider' && activeEntity.areas.length > 0 && (
                        <>
                          <span>·</span>
                          <span>{activeEntity.areas.join(', ')}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <button type="button" onClick={() => setSelectedEntity(null)} className="ck-icon-btn" style={{ width: 30, height: 30 }} aria-label="Close">
                  <X size={15} />
                </button>
              </div>

              {activeEntity.type === 'worker' && canEdit && (onEditWorkerBreak || (isToday && activeEntity.column === 'signed_out' && activeEntity.shift?.check_out_at && onReopenShift) || (activeEntity.signedOutWarn && onDismissSignOutWarning)) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {onEditWorkerBreak && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5 }}
                      onClick={() => onEditWorkerBreak(activeEntity.worker)}
                    >
                      <Coffee size={12} /> Break Policy
                    </button>
                  )}
                  {isToday && activeEntity.column === 'signed_out' && activeEntity.shift?.check_out_at && onReopenShift && (
                    <button
                      type="button"
                      className="ck-btn-primary"
                      style={{ padding: '5px 10px', fontSize: 11.5 }}
                      onClick={() => onReopenShift(activeEntity.worker)}
                    >
                      <RotateCcw size={12} /> Allow Re-Check-In
                    </button>
                  )}
                  {activeEntity.signedOutWarn && onDismissSignOutWarning && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5, color: 'var(--ck-danger)', borderColor: 'var(--ck-danger-border)' }}
                      onClick={() => onDismissSignOutWarning(activeEntity.worker)}
                    >
                      Dismiss Sign-Out Warning
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Clean Underline Tabs */}
            {activeEntity.type === 'worker' && (
              <div style={{ display: 'flex', gap: 4, padding: '0 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-rail)' }}>
                {[
                  { id: 'overview', label: 'Overview' },
                  { id: 'location', label: `Location (${activeEntity.gpsTrail?.length || 0})` },
                  { id: 'history', label: '30-Day History' },
                ].map((t) => {
                  const active = drawerTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setDrawerTab(t.id)}
                      style={{
                        border: 'none',
                        background: 'none',
                        cursor: 'pointer',
                        padding: '10px 10px',
                        fontSize: 12,
                        fontWeight: 600,
                        borderBottom: `2px solid ${active ? 'var(--ck-accent)' : 'transparent'}`,
                        color: active ? 'var(--ck-text)' : 'var(--ck-text-muted)',
                        marginBottom: -1,
                        transition: 'color 120ms ease, border-color 120ms ease',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 18, fontSize: 12, background: 'var(--ck-canvas)' }}>
              {activeEntity.type === 'worker' && drawerTab === 'location' ? (() => {
                const trail = activeEntity.gpsTrail || [];
                const activePt = selectedPinIdx >= 0 && selectedPinIdx < trail.length ? trail[selectedPinIdx] : (trail.length > 0 ? trail[trail.length - 1] : null);
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}>GPS Trail · {selectedDate}</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Check-in, breaks, check-out &amp; 15m background pings</div>
                      </div>
                      {trail.length >= 2 && (
                        <a
                          href={`https://www.google.com/maps/dir/${trail.slice(-10).map((p) => `${p.lat},${p.lng}`).join('/')}`}
                          target="_blank"
                          rel="noreferrer"
                          className="ck-btn-secondary"
                          style={{ padding: '5px 10px', fontSize: 11, textDecoration: 'none' }}
                        >
                          <Navigation size={11} /> Full Route
                        </a>
                      )}
                    </div>

                    <WorkerGpsLeafletTrailMap
                      trail={trail}
                      activePt={activePt}
                      onSelectPin={setSelectedPinIdx}
                      selectedDate={selectedDate}
                    />

                    {trail.length === 0 ? (
                      <div style={{ border: '1px dashed var(--ck-border)', borderRadius: 12, padding: 24, textAlign: 'center', color: 'var(--ck-text-muted)' }}>
                        No GPS points recorded for {activeEntity.name} on {selectedDate}.
                      </div>
                    ) : (
                      <div style={{ border: '1px solid var(--ck-border)', borderRadius: 12, overflow: 'hidden', background: 'var(--ck-surface)' }}>
                        {trail.map((p, idx) => {
                          const isSel = activePt === p;
                          return (
                            <div
                              key={`${p.tsMs}_${idx}`}
                              onClick={() => setSelectedPinIdx(idx)}
                              style={{
                                cursor: 'pointer',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 10,
                                padding: '9px 12px',
                                borderTop: idx === 0 ? 'none' : '1px solid var(--ck-border)',
                                background: isSel ? 'var(--ck-surface-2)' : 'transparent',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                                <span className="tabular" style={{ width: 20, height: 20, borderRadius: 999, background: isSel ? 'var(--ck-accent)' : 'var(--ck-surface-2)', color: isSel ? '#f5f7fa' : 'var(--ck-text-dim)', fontSize: 10.5, fontWeight: 700, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                                  {idx + 1}
                                </span>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>
                                    {p.label} <span className="tabular" style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--ck-text-muted)', fontSize: 11, fontWeight: 500, marginLeft: 4 }}>{fmtTime(p.tsMs)}</span>
                                  </div>
                                  <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginTop: 1 }}>
                                    ±{Math.round(p.accuracy)}m · {fmtDistance(p.distFromHqM)} from HQ
                                  </div>
                                </div>
                              </div>
                              <a href={p.mapsUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none', flexShrink: 0 }}>
                                <ExternalLink size={11} /> Pin
                              </a>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })() : activeEntity.type === 'worker' && drawerTab === 'history' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {loadingWorkerHistory ? (
                    <div style={{ padding: 28, textAlign: 'center', color: 'var(--ck-text-muted)' }}>Loading past 30 days…</div>
                  ) : (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 1, background: 'var(--ck-border)', border: '1px solid var(--ck-border)', borderRadius: 12, overflow: 'hidden' }}>
                        {[
                          { label: 'Days', val: workerHistoryRows.length },
                          { label: 'Hours', val: fmtDuration(workerHistoryRows.reduce((s, r) => s + (Number(r.worked_minutes) || 0), 0)) },
                          { label: 'Bags', val: workerHistoryRows.reduce((s, r) => s + (Number(r.bags_processed) || 0), 0) },
                          { label: 'GPS', val: workerHistoryRows.reduce((s, r) => s + (Array.isArray(r.location_pings) ? r.location_pings.length : 0), 0) },
                        ].map((m) => (
                          <div key={m.label} style={{ background: 'var(--ck-surface)', padding: '10px 12px' }}>
                            <div style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)' }}>{m.label}</div>
                            <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>{m.val}</div>
                          </div>
                        ))}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Select any date to inspect its GPS trail.</div>
                      {workerHistoryRows.length === 0 ? (
                        <div style={{ padding: 20, textAlign: 'center', color: 'var(--ck-text-muted)' }}>No shift history found.</div>
                      ) : (
                        <div style={{ border: '1px solid var(--ck-border)', borderRadius: 12, overflow: 'hidden', background: 'var(--ck-surface)' }}>
                          {workerHistoryRows.map((r, idx) => {
                            const pingsCount = Array.isArray(r.location_pings) ? r.location_pings.length : 0;
                            return (
                              <button
                                key={r.id}
                                type="button"
                                onClick={() => {
                                  if (r.date) {
                                    onDateChange?.(r.date);
                                    setDrawerTab('location');
                                  }
                                }}
                                style={{
                                  width: '100%',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  border: 'none',
                                  borderTop: idx === 0 ? 'none' : '1px solid var(--ck-border)',
                                  background: 'transparent',
                                  padding: '10px 14px',
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                }}
                              >
                                <div>
                                  <div className="tabular" style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 600, color: 'var(--ck-text)', fontSize: 12 }}>
                                    {r.date} <span style={{ fontFamily: 'var(--ck-font)', fontSize: 11, fontWeight: 500, color: 'var(--ck-text-muted)' }}>· {WORKER_ROLE_LABELS[inferWorkerRoleId(r.storeRole)] || r.storeRole || 'floor'}</span>
                                  </div>
                                  <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                                    In {fmtTime(r.first_check_in_at || r.check_in_at)} · Out {r.check_out_at ? fmtTime(r.check_out_at) : (r.status === 'checked_out_stale' ? 'Auto-closed' : 'Active')}
                                  </div>
                                </div>
                                <div style={{ textAlign: 'right' }}>
                                  <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', fontSize: 12.5 }}>{fmtDuration(r.worked_minutes || 0)}</div>
                                  <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{r.bags_processed || 0} bags · {pingsCount} GPS</div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <>
                  {/* Unified 4-Cell Monochrome Metric Bar */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 1, background: 'var(--ck-border)', border: '1px solid var(--ck-border)', borderRadius: 12, overflow: 'hidden' }}>
                    {activeEntity.type === 'worker' ? (
                      [
                        { label: 'Worked', val: fmtDuration(activeEntity.workedMins), tone: 'var(--ck-text)' },
                        { label: 'Orders', val: activeEntity.ordersCompleted, tone: 'var(--ck-text)' },
                        { label: 'Bags', val: activeEntity.bagsDone, tone: 'var(--ck-text)' },
                        { label: 'Break', val: activeEntity.isNoBreak ? 'Off' : `${activeEntity.totalBreakMins}m`, tone: activeEntity.breakOverdue ? 'var(--ck-danger)' : activeEntity.column === 'on_break' ? 'var(--ck-warn)' : 'var(--ck-text)' },
                      ].map((m) => (
                        <div key={m.label} style={{ background: 'var(--ck-surface)', padding: '11px 12px' }}>
                          <div style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)' }}>{m.label}</div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: m.tone, marginTop: 2 }}>{m.val}</div>
                        </div>
                      ))
                    ) : (
                      [
                        { label: 'Done', val: activeEntity.ordersCompleted, tone: 'var(--ck-text)' },
                        { label: 'Load', val: `${activeEntity.dailyLoad}/${riderDailyOrderCap}`, tone: activeEntity.dailyLoad >= riderDailyOrderCap ? 'var(--ck-danger)' : 'var(--ck-text)' },
                        { label: 'Open', val: activeEntity.pendingCount, tone: 'var(--ck-text)' },
                        { label: 'Scans', val: activeEntity.bagsDone, tone: 'var(--ck-text)' },
                      ].map((m) => (
                        <div key={m.label} style={{ background: 'var(--ck-surface)', padding: '11px 12px' }}>
                          <div style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)' }}>{m.label}</div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: m.tone, marginTop: 2 }}>{m.val}</div>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Shift & Policy Details Card */}
                  {activeEntity.type === 'worker' && (
                    <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                        Shift &amp; Policy
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px 16px', fontSize: 12 }}>
                        <div>
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Check-In</div>
                          <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{fmtTime(activeEntity.checkInTime)}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Check-Out</div>
                          <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{fmtTime(activeEntity.checkOutTime)}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Schedule</div>
                          <div style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{activeEntity.schedule?.overviewRangeLabel || '—'}</div>
                        </div>
                        <div>
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Break Policy</div>
                          <div style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{activeEntity.breakPolicyText}</div>
                        </div>
                      </div>
                      {activeEntity.schedule?.isMultiShift && (
                        <div style={{ borderTop: '1px solid var(--ck-border)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {activeEntity.schedule.shifts.map((s) => (
                            <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                              <span>Shift {s.number} · {s.label}</span>
                              <span className="tabular">{formatHhmm12(s.start)} – {formatHhmm12(s.end)} · {s.breakText}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

              {activeEntity.type === 'rider' && (
                <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                      Duty &amp; Daily Load
                    </span>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: activeEntity.onDuty ? 'var(--ck-ok)' : 'var(--ck-text-muted)' }}>
                      {activeEntity.riderShift?.status === 'checked_in' ? 'Checked In' : activeEntity.riderShift?.status === 'checked_out' ? 'Checked Out' : activeEntity.onDuty ? 'On Duty' : 'Off Duty'}
                    </span>
                  </div>
                  <div style={{ width: '100%', height: 4, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(100, Math.round((activeEntity.dailyLoad / Math.max(1, riderDailyOrderCap)) * 100))}%`,
                        background: activeEntity.dailyLoad >= riderDailyOrderCap ? 'var(--ck-danger)' : activeEntity.dailyLoad >= riderDailyOrderCap * 0.8 ? 'var(--ck-warn)' : 'var(--ck-accent)',
                      }}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, fontSize: 11.5 }}>
                    <div>
                      <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Check-In</div>
                      <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{activeEntity.riderShift ? fmtTime(activeEntity.riderShift.check_in_at_ms || activeEntity.riderShift.check_in_at) : '—'}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Check-Out</div>
                      <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{activeEntity.riderShift ? fmtTime(activeEntity.riderShift.check_out_at_ms || activeEntity.riderShift.check_out_at) : '—'}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>Phone</div>
                      <div className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{activeEntity.phone ? maskPhone(activeEntity.phone, showRawPhone) : '—'}</div>
                    </div>
                  </div>
                </div>
              )}

              {/* Active Queue (Workers) */}
              {activeEntity.type === 'worker' && activeEntity.activeQueueEntries?.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                    Active Queue · {activeEntity.activeQueueEntries.length}
                  </div>
                  <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, overflow: 'hidden', maxHeight: 260, overflowY: 'auto' }}>
                    {activeEntity.activeQueueEntries.map(({ bag: qb, order: qo, explicit, fullAddress, area }, idx) => (
                      <div
                        key={qb.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onInspectBag?.(qb)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onInspectBag?.(qb);
                          }
                        }}
                        style={{
                          padding: '10px 14px',
                          borderTop: idx === 0 ? 'none' : '1px solid var(--ck-border)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, color: 'var(--ck-text)' }}>{bagDisplayCode(qb)}</strong>
                            {qb.slot_id && <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--ck-accent-2)' }}>{qb.slot_id}</span>}
                            {explicit && <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--ck-ok)' }}>· Assigned</span>}
                            {area && <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>· {area}</span>}
                          </div>
                          <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{stageMeta(qb.bag_stage).label}</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openCustomer({
                                userId: qo?.userId || qo?.uid || qb.user_id || '',
                                name: qb.current_customer_name || qo?.userName || qo?.customerName || 'Customer',
                                phone: qo?.userMobile || qo?.phoneNumber || qb.current_customer_phone || '',
                                address: fullAddress,
                                orderId: qo?.id || qb.current_order_id || '',
                                order: qo || null,
                              });
                            }}
                          >
                            {qb.current_customer_name || qo?.userName || qo?.customerName || 'Customer'}
                          </button>
                          {(qo?.id || qb.current_order_id) && (
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--ck-accent-2)', fontWeight: 600 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openOrderEditor(qo?.id || qb.current_order_id);
                              }}
                            >
                              #{qo?.globalOrderNumber || String(qb.current_order_id).slice(0, 8)}
                            </button>
                          )}
                        </div>
                        {fullAddress && (
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{fullAddress}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Assigned Open Orders (Riders) */}
              {activeEntity.type === 'rider' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                    Assigned Open Orders · {activeEntity.assignedOpenOrders?.length || 0}
                  </div>
                  {(activeEntity.assignedOpenOrders || []).length === 0 ? (
                    <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '12px 14px', fontSize: 12, color: 'var(--ck-text-muted)' }}>
                      No open orders assigned right now.
                    </div>
                  ) : (
                    <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, overflow: 'hidden', maxHeight: 280, overflowY: 'auto' }}>
                      {activeEntity.assignedOpenOrders.map(({ order: o, leg, bags: ordBags, fullAddress, area, isOverdue }, idx) => (
                        <div
                          key={o.id}
                          style={{
                            borderTop: idx === 0 ? 'none' : '1px solid var(--ck-border)',
                            padding: '10px 14px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 3,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="ck-link-btn tabular"
                                style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 600, color: 'var(--ck-accent-2)' }}
                                onClick={() => openOrderEditor(o.id)}
                              >
                                #{o.globalOrderNumber || o.id.slice(0, 8)}
                              </button>
                              <span style={{ fontSize: 11, color: leg === 'delivery' ? 'var(--ck-violet)' : 'var(--ck-text-dim)', textTransform: 'capitalize', fontWeight: 500 }}>{leg}</span>
                              {area && <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>· {area}</span>}
                              {isOverdue && <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-danger)' }}>· Overdue</span>}
                            </div>
                            <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{o.status}</span>
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                              onClick={() => openCustomer({
                                userId: o.userId || o.uid || '',
                                name: o.userName || o.customerName || 'Customer',
                                phone: o.userMobile || o.phoneNumber || '',
                                address: fullAddress,
                                orderId: o.id,
                                order: o,
                              })}
                            >
                              {o.userName || o.customerName || 'Customer'}
                            </button>
                            {o.userMobile || o.phoneNumber ? <span style={{ color: 'var(--ck-text-muted)' }}>· {maskPhone(o.userMobile || o.phoneNumber, showRawPhone)}</span> : null}
                          </div>
                          {fullAddress && (
                            <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{fullAddress}</div>
                          )}
                          {ordBags.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                              {ordBags.map((b) => (
                                <button
                                  key={b.id}
                                  type="button"
                                  onClick={() => onInspectBag?.(b)}
                                  style={{
                                    border: '1px solid var(--ck-border-strong)',
                                    background: 'var(--ck-surface-2)',
                                    color: 'var(--ck-text-dim)',
                                    borderRadius: 5,
                                    padding: '1px 6px',
                                    fontFamily: 'ui-monospace, monospace',
                                    fontSize: 10,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {bagDisplayCode(b)}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Attention & Pending (calm neutral when clear!) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                  Attention &amp; Pending{activeEntity.pendingItems.length > 0 ? ` · ${activeEntity.pendingItems.length}` : ''}
                </div>
                {activeEntity.pendingItems.length === 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '11px 14px', fontSize: 12, color: 'var(--ck-text-dim)' }}>
                    <CheckCircle2 size={14} style={{ color: 'var(--ck-ok)', flexShrink: 0 }} />
                    <span>All clear · No missed steps or overdue alerts.</span>
                  </div>
                ) : (
                  <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '11px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {activeEntity.pendingItems.map((msg, idx) => (
                      <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: 'var(--ck-text)' }}>
                        <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--ck-danger)', marginTop: 5, flexShrink: 0 }} />
                        <span>{msg}</span>
                      </div>
                    ))}
                    {activeEntity.type === 'worker' && activeEntity.rolePendingBags?.length > 0 && (
                      <div style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid var(--ck-border)' }}>
                        <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginBottom: 6 }}>Queued bags for this role:</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {activeEntity.rolePendingBags.map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => onInspectBag?.(b)}
                              className="ck-btn-secondary"
                              style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 600, padding: '3px 8px', fontSize: 11 }}
                            >
                              {bagDisplayCode(b)}{b.slot_id ? ` · ${b.slot_id}` : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Clean Vertical Activity Timeline */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                  Activity Timeline · {selectedDate} ({activeEntity.timeline.length})
                </div>
                {activeEntity.timeline.length === 0 ? (
                  <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '18px 14px', textAlign: 'center', color: 'var(--ck-text-muted)' }}>
                    No events recorded on {selectedDate}.
                  </div>
                ) : (
                  <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: '12px 14px' }}>
                    {activeEntity.timeline.map((ev, idx) => {
                      const loc = ev.location;
                      const mapUrl = loc?.lat != null && loc?.lng != null ? (loc.mapsUrl || `https://www.google.com/maps?q=${loc.lat},${loc.lng}`) : '';
                      const isLast = idx === activeEntity.timeline.length - 1;
                      const evDot = ev.kind === 'shift' ? 'var(--ck-ok)' : ev.kind === 'order' ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)';
                      return (
                        <div key={ev.id} style={{ display: 'flex', gap: 12, position: 'relative', paddingBottom: isLast ? 0 : 12 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 10, flexShrink: 0, paddingTop: 5 }}>
                            <span style={{ width: 7, height: 7, borderRadius: 999, background: evDot, flexShrink: 0 }} />
                            {!isLast && <span style={{ width: 1, flex: 1, background: 'var(--ck-border)', marginTop: 4 }} />}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                              <span style={{ fontWeight: 600, color: 'var(--ck-text)', fontSize: 12 }}>{ev.title}</span>
                              <span className="tabular" style={{ fontFamily: 'ui-monospace, monospace', fontSize: 10.5, color: 'var(--ck-text-muted)', flexShrink: 0 }}>{fmtTime(ev.time)}</span>
                            </div>
                            {ev.detail && <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>{ev.detail}</div>}
                            {(ev.orderId || ev.customerName || mapUrl) && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 3, fontSize: 11 }}>
                                {ev.orderId && (
                                  <button
                                    type="button"
                                    className="ck-link-btn tabular"
                                    style={{ color: 'var(--ck-accent-2)', fontWeight: 600, fontSize: 11 }}
                                    onClick={() => openOrderEditor(ev.orderId)}
                                  >
                                    #{ev.orderNumber || ev.orderId.slice(-6).toUpperCase()}
                                  </button>
                                )}
                                {ev.customerName && (
                                  <button
                                    type="button"
                                    className="ck-link-btn"
                                    style={{ color: 'var(--ck-text-dim)', fontWeight: 500, fontSize: 11 }}
                                    onClick={() => openCustomer({
                                      userId: ev.order?.userId || ev.order?.uid || '',
                                      name: ev.customerName,
                                      phone: ev.customerPhone || ev.order?.userMobile || '',
                                      orderId: ev.orderId || '',
                                      order: ev.order || null,
                                    })}
                                  >
                                    {ev.customerName}
                                  </button>
                                )}
                                {mapUrl && (
                                  <a href={mapUrl} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-dim)', textDecoration: 'none' }}>
                                    <ExternalLink size={10} /> Map
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
                </>
              )}
            </div>
          </div>
        </div>
        );
        return typeof document !== 'undefined' ? createPortal(drawerNode, document.body) : drawerNode;
      })()}
    </div>
  );
}
