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
import { db } from '../../firebase';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { bagDisplayCode, effectiveOrderStatus, isTerminalOrderStatus, stageMeta } from '../../lib/darkStore';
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

// Carbon / Andes Blue semantic column tokens (zero navy, zero forest green)
const WORKER_COLUMNS = [
  {
    id: 'working',
    title: 'Currently Working',
    subtitle: 'Active floor processing',
    accent: 'var(--ck-accent)',
    headerBg: 'var(--ck-accent-soft)',
    headerBorder: 'var(--ck-accent-border)',
    headerText: 'var(--ck-accent-2)',
    icon: UserCheck,
  },
  {
    id: 'idle',
    title: 'Signed In / Idle',
    subtitle: 'Checked in or between blocks',
    accent: '#38bdf8',
    headerBg: 'rgba(56, 189, 248, 0.12)',
    headerBorder: 'rgba(56, 189, 248, 0.28)',
    headerText: 'var(--ck-accent-2)',
    icon: Clock,
  },
  {
    id: 'on_break',
    title: 'On Break',
    subtitle: 'Timed break active',
    accent: 'var(--ck-warn)',
    headerBg: 'var(--ck-warn-soft)',
    headerBorder: 'var(--ck-warn-border)',
    headerText: 'var(--ck-warn)',
    icon: Coffee,
  },
  {
    id: 'signed_out',
    title: 'Signed Out / Off Shift',
    subtitle: 'Checked out or off floor',
    accent: 'var(--ck-text-muted)',
    headerBg: 'var(--ck-surface-2)',
    headerBorder: 'var(--ck-border-strong)',
    headerText: 'var(--ck-text-dim)',
    icon: UserX,
  },
];

const RIDER_COLUMNS = [
  {
    id: 'pickup',
    title: 'On Pickup',
    subtitle: 'Active pickup legs',
    accent: '#38bdf8',
    headerBg: 'rgba(56, 189, 248, 0.12)',
    headerBorder: 'rgba(56, 189, 248, 0.28)',
    headerText: 'var(--ck-accent-2)',
    icon: Truck,
  },
  {
    id: 'delivery',
    title: 'Out for Delivery',
    subtitle: 'Ready & dispatch legs',
    accent: 'var(--ck-violet)',
    headerBg: 'var(--ck-violet-soft)',
    headerBorder: 'var(--ck-violet-border)',
    headerText: 'var(--ck-violet)',
    icon: Package,
  },
  {
    id: 'available',
    title: 'Available / On Duty',
    subtitle: 'Online for assignment',
    accent: 'var(--ck-accent)',
    headerBg: 'var(--ck-accent-soft)',
    headerBorder: 'var(--ck-accent-border)',
    headerText: 'var(--ck-accent-2)',
    icon: UserCheck,
  },
  {
    id: 'offline',
    title: 'Off Duty / Signed Out',
    subtitle: 'Inactive right now',
    accent: 'var(--ck-text-muted)',
    headerBg: 'var(--ck-surface-2)',
    headerBorder: 'var(--ck-border-strong)',
    headerText: 'var(--ck-text-dim)',
    icon: UserX,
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
      const isSelected = activePt === p;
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
          <span>Interactive Esri Map · {selectedDate}</span>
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
  onEditWorkerBreak,
  onReopenShift,
  onDismissSignOutWarning,
  onInspectBag,
}) {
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
      const gpsTrail = buildWorkerGpsTrail(sh, myLogs);
      const lastPingMs = gpsTrail.length > 0 ? gpsTrail[gpsTrail.length - 1].tsMs : 0;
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
      const workedMins = isToday && (checkedIn || onBreak)
        ? Number(sh?.worked_minutes || 0) + Math.max(0, sessionElapsed - activeBreakMins)
        : Number(sh?.worked_minutes || 0);

      const latestLogDate = tsToDate(myLogs[0]?.timestamp || myLogs[0]?.timestampMs);
      const latestBagDate = tsToDate(myBagEvents[0]?.timestamp || myBagEvents[0]?.at);
      const lastEventDate = latestLogDate && latestBagDate ? (latestLogDate > latestBagDate ? latestLogDate : latestBagDate) : (latestLogDate || latestBagDate);
      const minsSinceLast = lastEventDate ? Math.max(0, Math.round((nowMs - lastEventDate.getTime()) / 60000)) : 999;

      const bagsDone = Math.max(Number(sh?.bags_processed || 0), myBagEvents.length);
      let column = 'signed_out';
      let subStatus = checkedOut ? 'Checked Out' : 'Not Signed In';
      if (onBreak) {
        column = 'on_break';
        subStatus = betweenBlocks ? 'Break Between Shifts' : 'On Break';
      } else if (checkedIn) {
        const recentlyCheckedIn = activeCheckInDate && Math.round((nowMs - activeCheckInDate.getTime()) / 60000) <= 45;
        const activeOnBags = bagsDone > 0 || (latestBagDate && Math.round((nowMs - latestBagDate.getTime()) / 60000) <= 60);
        if (!isToday) {
          column = bagsDone > 0 ? 'working' : 'idle';
          subStatus = 'Shift Not Closed';
        } else if (activeOnBags || recentlyCheckedIn || minsSinceLast <= 45) {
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
        const shiftStartMins = hhmmToMins(w.shift_start || '09:00');
        const shiftEndMins = hhmmToMins(w.shift_end || '19:00');
        if (!sh?.first_check_in_at && !sh?.check_in_at) {
          if (!isToday || (shiftStartMins != null && curIstMins > shiftStartMins + 15)) {
            pendingItems.push(`No check-in logged (shift starts ${w.shift_start || '09:00'})`);
          }
        }
        if ((checkedIn || onBreak) && (!isToday || (shiftEndMins != null && curIstMins > shiftEndMins + 30))) {
          pendingItems.push(isToday ? `Past shift end (${w.shift_end || '19:00'}) without check-out` : 'Shift check-out missing for this date');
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
  }, [workers, shiftByWorker, activityLogs, bagHistory, activeBags, orders, isToday, nowMs]);

  const riderCards = useMemo(() => {
    const bagByOrder = new Map();
    for (const b of bags || []) {
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      if (!bagByOrder.has(oid)) bagByOrder.set(oid, []);
      bagByOrder.get(oid).push(b);
    }

    return (riders || [])
      .filter((r) => !r.removedAt)
      .map((r) => {
        const rid = r.id;
        const rEmail = String(r.email || '').toLowerCase();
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

        const pendingPickups = myOrders.filter((o) => {
          const st = effectiveOrderStatus(o);
          if (isTerminalOrderStatus(st)) return false;
          return (o.riderId === rid || o.pickupRiderId === rid) && (st.includes('placed') || st.includes('pending') || st.includes('pickup partner') || st === 'assigned');
        });
        const activeDeliveries = myOrders.filter((o) => {
          const st = effectiveOrderStatus(o);
          if (isTerminalOrderStatus(st)) return false;
          return (o.deliveryRiderId === rid || (!o.deliveryRiderId && o.riderId === rid)) && (st.includes('delivery partner') || st.includes('out for delivery') || st.includes('ready for delivery') || st.includes('partial'));
        });
        const openAssignedMap = new Map();
        for (const o of [...pendingPickups, ...activeDeliveries]) {
          const st = effectiveOrderStatus(o);
          if (isTerminalOrderStatus(st)) continue;
          if (!openAssignedMap.has(o.id)) {
            const ordBags = bagByOrder.get(o.id) || [];
            const isDel = st.includes('delivery partner') || st.includes('out for delivery') || st.includes('ready for delivery') || st.includes('partial');
            openAssignedMap.set(o.id, {
              order: o,
              leg: isDel ? 'delivery' : 'pickup',
              bags: ordBags,
              fullAddress: getOrderFullAddress(o, ordBags[0] || null),
              area: getOrderCanonicalArea(o, ordBags[0] || null),
              isOverdue: Boolean(o.priorityReason === 'sla_overdue' || (String(o.dropDate || o.pickupDate || '') && String(o.dropDate || o.pickupDate || '').slice(0, 10) < selectedDate)),
            });
          }
        }
        const assignedOpenOrders = Array.from(openAssignedMap.values());
        const rShift = riderShifts?.[rid] || null;
        const dailyLoad = assignedOpenOrders.length;

        const myBagScans = (bagHistory || []).filter((ev) => {
          const a = String(ev.actor_id || '').toLowerCase();
          return ev.rider_id === rid || a === rid.toLowerCase() || (rEmail && a === rEmail);
        });

        const outBags = (bags || []).filter(
          (b) => String(b.status || '').toLowerCase() === 'out_for_delivery' && activeDeliveries.some((o) => o.id === b.current_order_id),
        );

        let column = r.onDuty ? 'available' : 'offline';
        let subStatus = r.onDuty ? 'Online / Ready' : 'Off Duty';
        if (activeDeliveries.length > 0 || outBags.length > 0) {
          column = 'delivery';
          subStatus = `${activeDeliveries.length} Delivery Leg${activeDeliveries.length === 1 ? '' : 's'}`;
        } else if (pendingPickups.length > 0) {
          column = 'pickup';
          subStatus = `${pendingPickups.length} Pickup Leg${pendingPickups.length === 1 ? '' : 's'}`;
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
          ...myBagScans.map((ev) => ({
            id: `bag_${ev.id}`,
            kind: 'bag',
            time: ev.timestamp || ev.at,
            title: `Bag ${ev.bag_code || ev.bag_id || ''} · ${ev.event || ev.action || 'Scan'}`,
            orderId: String(ev.order_id || '').trim(),
            orderNumber: ev.order_number || '',
            customerName: ev.customer_name || ev.current_customer_name || '',
            detail: ev.order_id ? `Order #${ev.order_id}` : '',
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
  }, [riders, riderShifts, orders, bags, bagHistory, selectedDate]);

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Control Header */}
      <div className="ck-bento" style={{ padding: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>
                Live Worker &amp; Rider Activity Board (Trello View)
              </span>
              {isToday ? (
                <span className="ck-pill ck-pill-xs ck-pill-blue">
                  ● LIVE TODAY
                </span>
              ) : (
                <span className="ck-pill ck-pill-xs ck-pill-warn">
                  History · {selectedDate}
                </span>
              )}
              {!canEdit && (
                <span className="ck-pill ck-pill-xs ck-pill-neutral">
                  VIEW-ONLY
                </span>
              )}
              {loadingHistory && <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Loading date…</span>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 2 }}>
              Click any worker or rider card to inspect orders completed, actions timeline, pending/missed work, and break compliance.
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button type="button" className="ck-btn-secondary" style={{ padding: '6px 11px', fontSize: 12 }} onClick={handleExportCsv}>
              <Download size={12} /> EOD CSV
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ padding: '6px 11px', fontSize: 12, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
              onClick={handleExportExcel}
            >
              <Download size={12} /> EOD Excel
            </button>
            <button type="button" className="ck-btn-primary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={handleExportPdf}>
              <FileText size={13} /> EOD PDF Report
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--ck-border)' }}>
          <div style={{ display: 'flex', borderRadius: 10, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', padding: 2 }}>
            {[
              { id: 'workers', label: `Store Workers (${filteredWorkers.length})` },
              { id: 'riders', label: `Delivery Riders (${filteredRiders.length})` },
              { id: 'both', label: 'Both' },
              { id: 'audit', label: `Rack & QR Audits (${auditEvents.length})` },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setBoardType(opt.id)}
                style={{
                  border: 'none',
                  borderRadius: 8,
                  padding: '5px 11px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: boardType === opt.id ? 'var(--ck-accent)' : 'transparent',
                  color: boardType === opt.id ? '#fafafa' : 'var(--ck-text-dim)',
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
            <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
            <input
              className="ck-input"
              style={{ paddingLeft: 30, fontSize: 12, paddingTop: 7, paddingBottom: 7 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search worker, rider, area, status…"
            />
          </div>

          {boardType !== 'riders' && (
            <select
              className="ck-input"
              style={{ width: 'auto', fontSize: 12, fontWeight: 700, paddingTop: 7, paddingBottom: 7 }}
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              <option value="all">All Roles</option>
              {workerRolesList.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          )}

          <div style={{ display: 'inline-flex', borderRadius: 10, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', padding: 2 }}>
            <button
              type="button"
              onClick={() => onDateChange?.(shiftDateIst(0))}
              style={{
                border: 'none',
                borderRadius: 7,
                padding: '4px 9px',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                background: selectedDate === shiftDateIst(0) ? 'var(--ck-accent)' : 'transparent',
                color: selectedDate === shiftDateIst(0) ? '#fafafa' : 'var(--ck-text-dim)',
              }}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => onDateChange?.(shiftDateIst(-1))}
              style={{
                border: 'none',
                borderRadius: 7,
                padding: '4px 9px',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                background: selectedDate === shiftDateIst(-1) ? 'var(--ck-accent)' : 'transparent',
                color: selectedDate === shiftDateIst(-1) ? '#fafafa' : 'var(--ck-text-dim)',
              }}
            >
              Yesterday
            </button>
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: '5px 10px', fontSize: 12, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
            <Calendar size={13} style={{ color: 'var(--ck-accent-2)' }} />
            <span>Date:</span>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => e.target.value && onDateChange?.(e.target.value)}
              style={{ border: 'none', background: 'transparent', fontFamily: 'monospace', fontWeight: 700, color: 'var(--ck-text)', outline: 'none' }}
            />
          </label>
        </div>

        {/* Operational KPI Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--ck-border)' }}>
          {[
            { label: 'Working Now', val: filteredWorkers.filter((c) => c.column === 'working' || c.column === 'idle').length, bg: 'var(--ck-accent-soft)', border: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' },
            { label: 'On Break', val: filteredWorkers.filter((c) => c.column === 'on_break').length, bg: 'var(--ck-warn-soft)', border: 'var(--ck-warn-border)', color: 'var(--ck-warn)' },
            { label: 'Off Shift', val: filteredWorkers.filter((c) => c.column === 'signed_out').length, bg: 'var(--ck-surface-2)', border: 'var(--ck-border-strong)', color: 'var(--ck-text-dim)' },
            { label: 'Worked Hours', val: fmtDuration(filteredWorkers.reduce((s, c) => s + c.workedMins, 0)), bg: 'var(--ck-violet-soft)', border: 'var(--ck-violet-border)', color: 'var(--ck-violet)' },
            { label: 'Bags Done', val: filteredWorkers.reduce((s, c) => s + c.bagsDone, 0), bg: 'var(--ck-accent-soft)', border: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' },
            { label: 'GPS Pings', val: filteredWorkers.reduce((s, c) => s + (c.gpsTrail?.length || 0), 0), bg: 'var(--ck-surface-2)', border: 'var(--ck-accent-border)', color: 'var(--ck-text)' },
          ].map((k) => (
            <div key={k.label} style={{ background: k.bg, border: `1px solid ${k.border}`, color: k.color, borderRadius: 10, padding: '8px 10px' }}>
              <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', opacity: 0.8 }}>{k.label}</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 800, marginTop: 2 }}>{k.val}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Store Workers Trello Board */}
      {(boardType === 'workers' || boardType === 'both') && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, padding: '0 4px', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
              Store Floor Workers Kanban ({filteredWorkers.length})
            </span>
            <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-muted)' }}>
              Orders Completed: {filteredWorkers.reduce((s, c) => s + c.ordersCompleted, 0)} · Bags Processed: {filteredWorkers.reduce((s, c) => s + c.bagsDone, 0)}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 12 }}>
            {WORKER_COLUMNS.map((col) => {
              const ColIcon = col.icon;
              const colCards = filteredWorkers.filter((c) => c.column === col.id);
              return (
                <div key={col.id} className="ck-surface" style={{ background: 'var(--ck-rail)', borderRadius: 16, padding: 10, border: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', minHeight: 280 }}>
                  <div style={{ background: col.headerBg, border: `1px solid ${col.headerBorder}`, color: col.headerText, borderRadius: 12, padding: '8px 10px', marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <ColIcon size={14} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 800 }}>{col.title}</div>
                        <div style={{ fontSize: 10, opacity: 0.8 }}>{col.subtitle}</div>
                      </div>
                    </div>
                    <span className="tabular" style={{ background: col.accent, color: '#fafafa', borderRadius: 99, padding: '2px 8px', fontSize: 11, fontWeight: 800 }}>
                      {colCards.length}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {colCards.length === 0 ? (
                      <div style={{ background: 'var(--ck-surface)', border: '1px dashed var(--ck-border-strong)', borderRadius: 12, padding: 16, textAlign: 'center', fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
                        No workers here
                      </div>
                    ) : (
                      colCards.map((c) => {
                        const lastEv = c.timeline[0];
                        return (
                          <div
                            key={c.id}
                            role="button"
                            tabIndex={0}
                            className="ck-card ck-bento-interactive"
                            onClick={() => setSelectedEntity({ type: 'worker', id: c.id })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedEntity({ type: 'worker', id: c.id });
                              }
                            }}
                            style={{
                              position: 'relative',
                              overflow: 'hidden',
                              textAlign: 'left',
                              width: '100%',
                              background: 'var(--ck-surface)',
                              border: '1px solid var(--ck-border)',
                              borderRadius: 12,
                              padding: '12px 12px 10px',
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: col.accent }} />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--ck-text)' }}>{c.name}</div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                                  <span className="ck-pill ck-pill-xs ck-pill-neutral">{c.roleLabel}</span>
                                  {c.isInactive && <span className="ck-pill ck-pill-xs ck-pill-neutral">Inactive</span>}
                                  {c.signedOutWarn && <span className="ck-pill ck-pill-xs ck-pill-danger">Sign-Out Warn</span>}
                                </div>
                              </div>
                              <span className="tabular" style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>{fmtDuration(c.workedMins)}</span>
                            </div>

                            {c.schedule && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 6, fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                                <Clock size={10} style={{ color: 'var(--ck-accent-2)' }} />
                                <span>{c.schedule.overviewRangeLabel}</span>
                                {c.schedule.isMultiShift && (
                                  <span className="ck-pill ck-pill-xs ck-pill-violet">
                                    {c.schedule.shiftCount} Shifts
                                  </span>
                                )}
                                {(c.worker?.linked_staff_email || c.worker?.linked_staff_uid) && (
                                  <span className="ck-pill ck-pill-xs ck-pill-sky">
                                    Staff Linked
                                  </span>
                                )}
                              </div>
                            )}

                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                              <span className="ck-pill ck-pill-xs ck-pill-blue">
                                <CheckCircle2 size={10} /> {c.ordersCompleted} orders
                              </span>
                              <span className="ck-pill ck-pill-xs ck-pill-violet">
                                <Package size={10} /> {c.bagsDone} bags
                              </span>
                              {c.isNoBreak ? (
                                <span className="ck-pill ck-pill-xs ck-pill-neutral">
                                  No breaks
                                </span>
                              ) : (col.id === 'on_break' || c.totalBreakMins > 0) && (
                                <span className={`ck-pill ck-pill-xs ${c.breakOverdue ? 'ck-pill-danger' : 'ck-pill-warn'}`}>
                                  <Coffee size={10} /> {c.totalBreakMins}m / {c.breakAllowance}m{c.breakOverdue ? ' OVER' : ''}
                                </span>
                              )}
                            </div>

                            {c.pendingItems.length > 0 && (
                              <div style={{ marginTop: 7, display: 'flex', alignItems: 'center', gap: 5, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 6, padding: '4px 7px', fontSize: 10, fontWeight: 700, color: 'var(--ck-danger)' }}>
                                <AlertTriangle size={10} style={{ flexShrink: 0 }} />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.pendingItems[0]}</span>
                              </div>
                            )}

                            <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10, color: 'var(--ck-text-muted)' }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                                {lastEv?.orderId ? (
                                  <>
                                    {fmtTime(lastEv.time)} ·{' '}
                                    <button
                                      type="button"
                                      className="ck-link-btn tabular"
                                      style={{ color: 'var(--ck-accent-2)', fontWeight: 700, fontSize: 10 }}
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
                                          style={{ color: 'var(--ck-text-dim)', fontSize: 10 }}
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
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--ck-accent-2)', fontWeight: 700, flexShrink: 0 }}>
                                  <MapPin size={10} /> {c.lastPingMs ? fmtAgo(c.lastPingMs, nowMs) : c.gpsTrail.length}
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

      {/* Delivery Riders Trello Board */}
      {(boardType === 'riders' || boardType === 'both') && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, padding: '0 4px', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
              Delivery Riders Kanban ({filteredRiders.length})
            </span>
            <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-muted)' }}>
              Completed on {selectedDate}: {filteredRiders.reduce((s, r) => s + r.ordersCompleted, 0)} · Open Legs: {filteredRiders.reduce((s, r) => s + r.pendingCount, 0)}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 12 }}>
            {RIDER_COLUMNS.map((col) => {
              const ColIcon = col.icon;
              const colCards = filteredRiders.filter((c) => c.column === col.id);
              return (
                <div key={col.id} className="ck-surface" style={{ background: 'var(--ck-rail)', borderRadius: 16, padding: 10, border: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', minHeight: 240 }}>
                  <div style={{ background: col.headerBg, border: `1px solid ${col.headerBorder}`, color: col.headerText, borderRadius: 12, padding: '8px 10px', marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <ColIcon size={14} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 800 }}>{col.title}</div>
                        <div style={{ fontSize: 10, opacity: 0.8 }}>{col.subtitle}</div>
                      </div>
                    </div>
                    <span className="tabular" style={{ background: col.accent, color: '#fafafa', borderRadius: 99, padding: '2px 8px', fontSize: 11, fontWeight: 800 }}>
                      {colCards.length}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {colCards.length === 0 ? (
                      <div style={{ background: 'var(--ck-surface)', border: '1px dashed var(--ck-border-strong)', borderRadius: 12, padding: 16, textAlign: 'center', fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
                        No riders here
                      </div>
                    ) : (
                      colCards.map((r) => (
                        <div
                          key={r.id}
                          role="button"
                          tabIndex={0}
                          className="ck-card ck-bento-interactive"
                          onClick={() => setSelectedEntity({ type: 'rider', id: r.id })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedEntity({ type: 'rider', id: r.id });
                            }
                          }}
                          style={{
                            position: 'relative',
                            overflow: 'hidden',
                            textAlign: 'left',
                            width: '100%',
                            background: 'var(--ck-surface)',
                            border: '1px solid var(--ck-border)',
                            borderRadius: 12,
                            padding: '12px 12px 10px',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: col.accent }} />
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                            <div>
                              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--ck-text)' }}>{r.name}</div>
                              <div style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                                {r.areas.length > 0 ? r.areas.join(', ') : 'No assigned areas'}
                              </div>
                            </div>
                            {r.phone && <span className="tabular" style={{ fontFamily: 'monospace', fontSize: 10, color: 'var(--ck-text-muted)' }}>{r.phone}</span>}
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                            <span className="ck-pill ck-pill-xs ck-pill-blue">
                              <CheckCircle2 size={10} /> {r.ordersCompleted} done
                            </span>
                            <span className={`ck-pill ck-pill-xs ${r.dailyLoad >= riderDailyOrderCap ? 'ck-pill-danger' : 'ck-pill-violet'}`}>
                              {r.dailyLoad} / {riderDailyOrderCap} cap
                            </span>
                            <span className="ck-pill ck-pill-xs ck-pill-warn">
                              {r.assignedOpenOrders.length} open
                            </span>
                            {r.riderShift?.check_in_at && (
                              <span className="ck-pill ck-pill-xs ck-pill-sky">
                                In {fmtTime(r.riderShift.check_in_at_ms || r.riderShift.check_in_at)}
                              </span>
                            )}
                            {r.activeBags.length > 0 && (
                              <span className="ck-pill ck-pill-xs ck-pill-violet">
                                {r.activeBags.length} bags out
                              </span>
                            )}
                          </div>

                          <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)', fontSize: 10, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {r.assignedOpenOrders?.[0] ? (
                              <>
                                <button
                                  type="button"
                                  className="ck-link-btn tabular"
                                  style={{ color: 'var(--ck-accent-2)', fontWeight: 700, fontSize: 10 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openOrderEditor(r.assignedOpenOrders[0].order.id);
                                  }}
                                >
                                  #{r.assignedOpenOrders[0].order.globalOrderNumber || r.assignedOpenOrders[0].order.id.slice(-6).toUpperCase()}
                                </button>
                                {' · '}
                                <button
                                  type="button"
                                  className="ck-link-btn"
                                  style={{ color: 'var(--ck-text-dim)', fontSize: 10 }}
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
                                  style={{ color: 'var(--ck-accent-2)', fontWeight: 700, fontSize: 10 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openOrderEditor(r.timeline[0].orderId);
                                  }}
                                >
                                  #{r.timeline[0].orderNumber || r.timeline[0].orderId.slice(-6).toUpperCase()}
                                </button>
                                {r.timeline[0].customerName ? (
                                  <>
                                    {' · '}
                                    <button
                                      type="button"
                                      className="ck-link-btn"
                                      style={{ color: 'var(--ck-text-dim)', fontSize: 10 }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openCustomer({
                                          name: r.timeline[0].customerName,
                                          phone: r.timeline[0].customerPhone || '',
                                          orderId: r.timeline[0].orderId,
                                          order: r.timeline[0].order || null,
                                        });
                                      }}
                                    >
                                      {r.timeline[0].customerName}
                                    </button>
                                  </>
                                ) : null}
                              </>
                            ) : (
                              r.timeline[0] ? `${fmtTime(r.timeline[0].time)} · ${r.timeline[0].title}` : r.subStatus
                            )}
                          </div>
                        </div>
                      ))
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
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--ck-text)' }}>
                Rack Full Overrides, Bag Swaps &amp; QR Paste Audits ({selectedDate})
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                Tracks every emergency rack override (&ldquo;Rack Full&rdquo;), undo, swap, split, move, and new QR paste across Store App, Rider App, and dashboards.
              </div>
            </div>
          </div>
          {auditEvents.length === 0 ? (
            <div style={{ padding: '18px 0', textAlign: 'center', color: 'var(--ck-text-muted)', fontSize: 12 }}>
              No rack overrides or bag audit events logged for {selectedDate}.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {auditEvents.map((ev) => {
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
                      alignItems: 'flex-start',
                      flexWrap: 'wrap',
                      gap: 8,
                      borderRadius: 10,
                      border: `1px solid ${isUndo ? 'var(--ck-violet-border)' : isRackFull ? 'var(--ck-warn-border)' : 'var(--ck-border)'}`,
                      background: isUndo ? 'var(--ck-violet-soft)' : isRackFull ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)',
                      padding: '8px 12px',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`ck-pill ck-pill-xs ${isUndo ? 'ck-pill-violet' : isRackFull ? 'ck-pill-warn' : 'ck-pill-blue'}`}
                          style={{ textTransform: 'uppercase' }}
                        >
                          {badgeLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() => matchedBag && onInspectBag?.(matchedBag)}
                          className="ck-btn-secondary"
                          style={{ fontFamily: 'monospace', fontWeight: 800, padding: '3px 8px', fontSize: 11 }}
                        >
                          {ev.bag_code || (matchedBag ? bagDisplayCode(matchedBag) : ev.bag_id || 'Bag')}
                        </button>
                        {ev.previous_slot_id && ev.slot_id && (
                          <span style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 800, color: 'var(--ck-text)' }}>
                            {ev.previous_slot_id} &rarr; {ev.slot_id}
                          </span>
                        )}
                        {!ev.previous_slot_id && ev.slot_id && (
                          <span style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                            Rack {ev.slot_id}
                          </span>
                        )}
                        {occ.length > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-danger">
                            Had {occ.length} bag{occ.length === 1 ? '' : 's'} already
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                        By <strong style={{ color: 'var(--ck-text)' }}>{ev.worker_name || ev.actor_id || ev.by || 'Staff'}</strong>
                        {ev.actor_app ? ` (${ev.actor_app})` : ev.portal ? ` (${ev.portal})` : ''}
                        {ev.order_id ? (
                          <>
                            {' · '}
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              style={{ color: 'var(--ck-accent-2)', fontWeight: 700, fontSize: 11 }}
                              onClick={() => openOrderEditor(ev.order_id)}
                            >
                              Order #{ev.order_number || ev.order_id}
                            </button>
                          </>
                        ) : null}
                        {ev.replaced_bag_id ? ` · Replaced ${ev.replaced_bag_id}` : ''}
                      </div>
                    </div>
                    <span className="tabular" style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-muted)' }}>
                      {fmtTime(ev.timestamp || ev.at)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Detail Slide-over Drawer (portaled cleanly below CustomerDrawer 9250 & OrderEditor 9300) */}
      {activeEntity && (() => {
        const drawerNode = (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 9100, background: 'var(--ck-backdrop)', backdropFilter: 'blur(4px)', display: 'flex', justifyContent: 'flex-end' }}
          onClick={() => setSelectedEntity(null)}
        >
          <div
            style={{ width: '100%', maxWidth: 560, height: '100%', background: 'var(--ck-surface)', borderLeft: '1px solid var(--ck-border-strong)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--ck-shadow-lg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, padding: 18, borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', display: 'grid', placeItems: 'center' }}>
                    {activeEntity.type === 'worker' ? <User size={16} /> : <Truck size={16} />}
                  </span>
                  <strong style={{ fontSize: 16, color: 'var(--ck-text)' }}>{activeEntity.name}</strong>
                  <span className="ck-pill ck-pill-xs ck-pill-blue">{activeEntity.type === 'worker' ? activeEntity.roleLabel : 'Delivery Rider'}</span>
                  {!canEdit && (
                    <span className="ck-pill ck-pill-xs ck-pill-neutral">
                      VIEW-ONLY
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 4 }}>
                  {activeEntity.type === 'worker'
                    ? `${activeEntity.subStatus} · Break: ${activeEntity.breakPolicyText}`
                    : `${activeEntity.subStatus}${activeEntity.areas.length ? ` · Areas: ${activeEntity.areas.join(', ')}` : ''}`}
                </div>
              </div>
              <button type="button" onClick={() => setSelectedEntity(null)} className="ck-btn-ghost" style={{ borderRadius: 8, padding: 6 }} aria-label="Close">
                <X size={17} />
              </button>
            </div>

            {activeEntity.type === 'worker' && (
              <div style={{ display: 'flex', gap: 6, padding: '8px 18px 0', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface)' }}>
                {[
                  { id: 'overview', label: 'Overview & Timeline' },
                  { id: 'location', label: `Location History (${activeEntity.gpsTrail?.length || 0})` },
                  { id: 'history', label: 'Past History (30d)' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDrawerTab(t.id)}
                    style={{
                      border: 'none',
                      background: 'none',
                      cursor: 'pointer',
                      padding: '8px 10px',
                      fontSize: 12,
                      fontWeight: 700,
                      borderBottom: `2px solid ${drawerTab === t.id ? 'var(--ck-accent)' : 'transparent'}`,
                      color: drawerTab === t.id ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 }}>
              {activeEntity.type === 'worker' && drawerTab === 'location' ? (() => {
                const trail = activeEntity.gpsTrail || [];
                const activePt = selectedPinIdx >= 0 && selectedPinIdx < trail.length ? trail[selectedPinIdx] : (trail.length > 0 ? trail[trail.length - 1] : null);
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--ck-text)' }}>GPS Trail · {selectedDate}</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>Check-in, breaks, check-out &amp; 15m background pings</div>
                      </div>
                      {trail.length >= 2 && (
                        <a
                          href={`https://www.google.com/maps/dir/${trail.slice(-10).map((p) => `${p.lat},${p.lng}`).join('/')}`}
                          target="_blank"
                          rel="noreferrer"
                          className="ck-btn-secondary"
                          style={{ padding: '6px 10px', fontSize: 11, textDecoration: 'none', borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                        >
                          <Navigation size={11} /> Full Route in Maps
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
                      <div style={{ border: '1px dashed var(--ck-border-strong)', borderRadius: 10, padding: 20, textAlign: 'center', color: 'var(--ck-text-muted)' }}>
                        No GPS points recorded for {activeEntity.name} on {selectedDate}.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                                gap: 8,
                                padding: '8px 10px',
                                borderRadius: 10,
                                border: `1px solid ${isSel ? 'var(--ck-accent)' : 'var(--ck-border)'}`,
                                background: isSel ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                                  #{idx + 1} · {p.label} <span className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text-dim)', fontSize: 11 }}>{fmtTime(p.tsMs)}</span>
                                </div>
                                <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                                  ±{Math.round(p.accuracy)}m · {fmtDistance(p.distFromHqM)} from HQ
                                </div>
                              </div>
                              <a href={p.mapsUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: 'var(--ck-accent-2)', textDecoration: 'none' }}>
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
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {loadingWorkerHistory ? (
                    <div style={{ padding: 24, textAlign: 'center', color: 'var(--ck-text-muted)' }}>Loading past 30 days…</div>
                  ) : (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, textAlign: 'center' }}>
                        <div style={{ border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: 8 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-text-muted)' }}>DAYS</div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: 'var(--ck-text)' }}>{workerHistoryRows.length}</div>
                        </div>
                        <div style={{ border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', borderRadius: 10, padding: 8 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-accent-2)' }}>HOURS</div>
                          <div className="tabular" style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>{fmtDuration(workerHistoryRows.reduce((s, r) => s + (Number(r.worked_minutes) || 0), 0))}</div>
                        </div>
                        <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 10, padding: 8 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-violet)' }}>BAGS</div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: 'var(--ck-text)' }}>{workerHistoryRows.reduce((s, r) => s + (Number(r.bags_processed) || 0), 0)}</div>
                        </div>
                        <div style={{ border: '1px solid var(--ck-accent-border)', background: 'rgba(56,189,248,0.12)', borderRadius: 10, padding: 8 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-accent-2)' }}>GPS</div>
                          <div className="tabular" style={{ fontSize: 16, fontWeight: 800, color: 'var(--ck-text)' }}>{workerHistoryRows.reduce((s, r) => s + (Array.isArray(r.location_pings) ? r.location_pings.length : 0), 0)}</div>
                        </div>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>Click any date to jump to that day&apos;s Location History.</div>
                      {workerHistoryRows.length === 0 ? (
                        <div style={{ padding: 20, textAlign: 'center', color: 'var(--ck-text-muted)' }}>No shift history found.</div>
                      ) : (
                        workerHistoryRows.map((r) => {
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
                              className="ck-bento-interactive"
                              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: '9px 12px', cursor: 'pointer', textAlign: 'left' }}
                            >
                              <div>
                                <div className="tabular" style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--ck-text)' }}>
                                  {r.date} <span style={{ fontFamily: 'sans-serif', fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)' }}>· {WORKER_ROLE_LABELS[inferWorkerRoleId(r.storeRole)] || r.storeRole || 'floor'}</span>
                                </div>
                                <div style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                                  In {fmtTime(r.first_check_in_at || r.check_in_at)} · Out {r.check_out_at ? fmtTime(r.check_out_at) : (r.status === 'checked_out_stale' ? 'Auto-closed' : 'Active')}
                                </div>
                              </div>
                              <div style={{ textAlign: 'right' }}>
                                <div className="tabular" style={{ fontWeight: 800, color: 'var(--ck-accent-2)' }}>{fmtDuration(r.worked_minutes || 0)}</div>
                                <div className="tabular" style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>{r.bags_processed || 0} bags · {pingsCount} GPS</div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </>
                  )}
                </div>
              ) : (
                <>
                  {activeEntity.type === 'worker' && activeEntity.schedule?.isMultiShift && (
                    <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 12, padding: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 800, color: 'var(--ck-violet)', marginBottom: 6 }}>
                        <span>Daily Multi-Shift Plan</span>
                        <span>{activeEntity.schedule.overviewRangeLabel} ({activeEntity.schedule.shiftCount} Shifts)</span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {activeEntity.schedule.shifts.map((s) => (
                          <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '5px 8px', fontSize: 11, fontWeight: 700, color: 'var(--ck-text)' }}>
                            <span>Shift {s.number} · {s.label}</span>
                            <span style={{ color: 'var(--ck-violet)' }}>{formatHhmm12(s.start)} – {formatHhmm12(s.end)} · {s.breakText}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
                    <div style={{ border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>Orders Done</div>
                      <div className="tabular" style={{ fontSize: 20, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>{activeEntity.ordersCompleted}</div>
                    </div>
                    <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-violet)', textTransform: 'uppercase' }}>Bags / Scans</div>
                      <div className="tabular" style={{ fontSize: 20, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>{activeEntity.bagsDone}</div>
                    </div>
                    {activeEntity.type === 'worker' ? (
                      <>
                        <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: 10 }}>
                          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Net Worked</div>
                          <div className="tabular" style={{ fontSize: 17, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>{fmtDuration(activeEntity.workedMins)}</div>
                        </div>
                        <div style={{ border: `1px solid ${activeEntity.breakOverdue ? 'var(--ck-danger-border)' : activeEntity.isNoBreak ? 'var(--ck-border)' : 'var(--ck-warn-border)'}`, background: activeEntity.breakOverdue ? 'var(--ck-danger-soft)' : activeEntity.isNoBreak ? 'var(--ck-surface-2)' : 'var(--ck-warn-soft)', borderRadius: 10, padding: 10 }}>
                          <div style={{ fontSize: 10, fontWeight: 700, color: activeEntity.breakOverdue ? 'var(--ck-danger)' : activeEntity.isNoBreak ? 'var(--ck-text-dim)' : 'var(--ck-warn)', textTransform: 'uppercase' }}>Break Used</div>
                          <div className="tabular" style={{ fontSize: 17, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>
                            {activeEntity.isNoBreak ? 'No breaks' : `${activeEntity.totalBreakMins}m / ${activeEntity.breakAllowance}m`}
                          </div>
                        </div>
                      </>
                    ) : (
                  <>
                    <div style={{ border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-warn)', textTransform: 'uppercase' }}>Pending</div>
                      <div className="tabular" style={{ fontSize: 20, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>{activeEntity.pendingCount}</div>
                    </div>
                    <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Duty</div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--ck-text)', marginTop: 4 }}>{activeEntity.onDuty ? 'On Duty' : 'Off Duty'}</div>
                    </div>
                  </>
                )}
              </div>

              {activeEntity.type === 'worker' && canEdit && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: 10, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
                  {onEditWorkerBreak && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', padding: '6px 11px', fontSize: 11.5 }}
                      onClick={() => onEditWorkerBreak(activeEntity.worker)}
                    >
                      <Coffee size={12} /> Edit Break Time / Window
                    </button>
                  )}
                  {isToday && activeEntity.column === 'signed_out' && activeEntity.shift?.check_out_at && onReopenShift && (
                    <button
                      type="button"
                      className="ck-btn-primary"
                      style={{ padding: '6px 11px', fontSize: 11.5 }}
                      onClick={() => onReopenShift(activeEntity.worker)}
                    >
                      <RotateCcw size={12} /> Allow Re-Check-In
                    </button>
                  )}
                  {activeEntity.signedOutWarn && onDismissSignOutWarning && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', padding: '6px 11px', fontSize: 11.5 }}
                      onClick={() => onDismissSignOutWarning(activeEntity.worker)}
                    >
                      Dismiss Sign-Out Warn
                    </button>
                  )}
                </div>
              )}

              {activeEntity.type === 'rider' && (
                <div style={{ border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span className="tabular" style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)' }}>
                      Shift &amp; Daily Load ({activeEntity.dailyLoad} / {riderDailyOrderCap})
                    </span>
                    <span className={`ck-pill ck-pill-xs ${activeEntity.riderShift?.status === 'checked_in' ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
                      {activeEntity.riderShift?.status === 'checked_in' ? 'Checked In' : activeEntity.riderShift?.status === 'checked_out' ? 'Checked Out' : 'No Shift Logged'}
                    </span>
                  </div>
                  <div style={{ width: '100%', height: 7, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(100, Math.round((activeEntity.dailyLoad / Math.max(1, riderDailyOrderCap)) * 100))}%`,
                        background: activeEntity.dailyLoad >= riderDailyOrderCap ? 'var(--ck-danger-solid)' : activeEntity.dailyLoad >= riderDailyOrderCap * 0.8 ? 'var(--ck-warn)' : 'var(--ck-accent)',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 700 }}>
                    <span>Check-In: {activeEntity.riderShift ? fmtTime(activeEntity.riderShift.check_in_at_ms || activeEntity.riderShift.check_in_at) : '—'}</span>
                    <span>Check-Out: {activeEntity.riderShift ? fmtTime(activeEntity.riderShift.check_out_at_ms || activeEntity.riderShift.check_out_at) : '—'}</span>
                    {activeEntity.phone && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Phone size={11} style={{ color: 'var(--ck-accent-2)' }} /> {activeEntity.phone}</span>}
                  </div>
                </div>
              )}

              {activeEntity.type === 'worker' && activeEntity.activeQueueEntries?.length > 0 && (
                <div style={{ border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)' }}>
                    Currently Assigned &amp; Active Queue ({activeEntity.activeQueueEntries.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto' }}>
                    {activeEntity.activeQueueEntries.map(({ bag: qb, order: qo, explicit, fullAddress, area }) => (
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
                          textAlign: 'left',
                          width: '100%',
                          borderRadius: 9,
                          border: `1px solid ${explicit ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                          background: 'var(--ck-surface)',
                          padding: '8px 10px',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <strong style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>{bagDisplayCode(qb)}</strong>
                            {qb.slot_id && <span className="ck-pill ck-pill-xs ck-pill-blue" style={{ fontFamily: 'monospace' }}>{qb.slot_id}</span>}
                            {explicit && <span className="ck-pill ck-pill-xs ck-pill-sky">ASSIGNED</span>}
                            {area && <span className="ck-pill ck-pill-xs ck-pill-neutral">{area}</span>}
                          </div>
                          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)' }}>{stageMeta(qb.bag_stage).label}</span>
                        </div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontWeight: 700, color: 'var(--ck-text)' }}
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
                              style={{ fontFamily: 'monospace', color: 'var(--ck-accent-2)', fontWeight: 700 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openOrderEditor(qo?.id || qb.current_order_id);
                              }}
                            >
                              · Order #{qo?.globalOrderNumber || String(qb.current_order_id).slice(0, 8)}
                            </button>
                          )}
                        </div>
                        {fullAddress && (
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'flex-start', gap: 4 }}>
                            <MapPin size={10} style={{ color: 'var(--ck-accent-2)', marginTop: 2, flexShrink: 0 }} />
                            <span>{fullAddress}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeEntity.type === 'rider' && (
                <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-violet)' }}>
                    ALL Assigned Open Orders ({activeEntity.assignedOpenOrders?.length || 0})
                  </div>
                  {(activeEntity.assignedOpenOrders || []).length === 0 ? (
                    <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>No open orders assigned to this rider.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                      {activeEntity.assignedOpenOrders.map(({ order: o, leg, bags: ordBags, fullAddress, area, isOverdue }) => (
                        <div
                          key={o.id}
                          style={{
                            borderRadius: 9,
                            border: `1px solid ${isOverdue ? 'var(--ck-danger-border)' : 'var(--ck-border-strong)'}`,
                            background: isOverdue ? 'var(--ck-danger-soft)' : 'var(--ck-surface)',
                            padding: '8px 10px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 3,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="ck-link-btn tabular"
                                style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--ck-accent-2)' }}
                                onClick={() => openOrderEditor(o.id)}
                              >
                                #{o.globalOrderNumber || o.id.slice(0, 8)}
                              </button>
                              <span className={`ck-pill ck-pill-xs ${leg === 'delivery' ? 'ck-pill-violet' : 'ck-pill-sky'}`} style={{ textTransform: 'uppercase' }}>{leg}</span>
                              {area && <span className="ck-pill ck-pill-xs ck-pill-blue">{area}</span>}
                              {isOverdue && <span className="ck-pill ck-pill-xs ck-pill-danger">OVERDUE</span>}
                            </div>
                            <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)' }}>{o.status}</span>
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 700, color: 'var(--ck-text)' }}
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
                            {o.userMobile || o.phoneNumber ? <span style={{ color: 'var(--ck-text-dim)' }}>· {o.userMobile || o.phoneNumber}</span> : null}
                          </div>
                          {fullAddress && (
                            <div style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'flex-start', gap: 4 }}>
                              <MapPin size={10} style={{ color: 'var(--ck-accent-2)', marginTop: 2, flexShrink: 0 }} />
                              <span>{fullAddress}</span>
                            </div>
                          )}
                          {ordBags.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                              {ordBags.map((b) => (
                                <button
                                  key={b.id}
                                  type="button"
                                  onClick={() => onInspectBag?.(b)}
                                  style={{
                                    border: '1px solid var(--ck-accent-border)',
                                    background: 'var(--ck-accent-soft)',
                                    color: 'var(--ck-accent-2)',
                                    borderRadius: 5,
                                    padding: '1px 6px',
                                    fontFamily: 'monospace',
                                    fontSize: 9.5,
                                    fontWeight: 800,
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

              {/* Pending / Missed */}
              <div style={{ border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-danger)', marginBottom: 6 }}>
                  <AlertTriangle size={13} /> What They Have NOT Done / Pending &amp; Missed ({activeEntity.pendingItems.length})
                </div>
                {activeEntity.pendingItems.length === 0 ? (
                  <div style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}>No missed steps or overdue alerts recorded.</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--ck-text)', fontWeight: 600, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {activeEntity.pendingItems.map((msg, idx) => <li key={idx}>{msg}</li>)}
                  </ul>
                )}

                {activeEntity.type === 'worker' && activeEntity.rolePendingBags?.length > 0 && (
                  <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--ck-danger-border)' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-danger)', marginBottom: 5 }}>QUEUED BAGS FOR THIS ROLE (CLICK TO INSPECT):</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {activeEntity.rolePendingBags.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onInspectBag?.(b)}
                          className="ck-btn-secondary"
                          style={{ fontFamily: 'monospace', fontWeight: 800, padding: '4px 8px', fontSize: 11 }}
                        >
                          {bagDisplayCode(b)}{b.slot_id ? ` [${b.slot_id}]` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Completed Timeline */}
              <div style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)', marginBottom: 8 }}>
                  <Layers size={13} /> What They Have Done — {selectedDate} ({activeEntity.timeline.length})
                </div>
                {activeEntity.timeline.length === 0 ? (
                  <div style={{ padding: '12px 0', textAlign: 'center', color: 'var(--ck-text-muted)' }}>No events recorded on {selectedDate}.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {activeEntity.timeline.map((ev) => {
                      const loc = ev.location;
                      const mapUrl = loc?.lat != null && loc?.lng != null ? (loc.mapsUrl || `https://www.google.com/maps?q=${loc.lat},${loc.lng}`) : '';
                      return (
                        <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '8px 10px' }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span className={`ck-pill ck-pill-xs ${ev.kind === 'shift' ? 'ck-pill-blue' : 'ck-pill-violet'}`} style={{ textTransform: 'uppercase' }}>
                                {ev.kind}
                              </span>
                              <strong style={{ color: 'var(--ck-text)' }}>{ev.title}</strong>
                            </div>
                            {ev.detail && <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>{ev.detail}</div>}
                            {(ev.orderId || ev.customerName) && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, fontSize: 10.5 }}>
                                {ev.orderId && (
                                  <button
                                    type="button"
                                    className="ck-link-btn tabular"
                                    style={{ color: 'var(--ck-accent-2)', fontWeight: 700 }}
                                    onClick={() => openOrderEditor(ev.orderId)}
                                  >
                                    Order #{ev.orderNumber || ev.orderId.slice(-6).toUpperCase()}
                                  </button>
                                )}
                                {ev.customerName && (
                                  <button
                                    type="button"
                                    className="ck-link-btn"
                                    style={{ color: 'var(--ck-text)', fontWeight: 600 }}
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
                              </div>
                            )}
                            {mapUrl && (
                              <a href={mapUrl} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 10.5, fontWeight: 700, color: 'var(--ck-accent-2)', textDecoration: 'none' }}>
                                <ExternalLink size={10} /> GPS ({Number(loc.lat).toFixed(4)}, {Number(loc.lng).toFixed(4)})
                              </a>
                            )}
                          </div>
                          <span className="tabular" style={{ fontFamily: 'monospace', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-muted)', flexShrink: 0 }}>{fmtTime(ev.time)}</span>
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
