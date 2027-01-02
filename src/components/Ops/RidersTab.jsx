import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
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
import { collection, deleteDoc, doc, getDoc, getDocs, limit, query, runTransaction, serverTimestamp, setDoc, Timestamp, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { canCancelOrDeleteOrder, collectRiderPartialTrips, fmtInrPlain } from '../../lib/partialDelivery';
import { isActiveDispatchRider } from '../../lib/walkIn';
import {
  DELIVERY_PAYMENT_OUTCOMES,
  STILL_DUE_REASON_PRESETS,
  computeManualDeliveryPaymentPatch,
  getManualDeliveryDueState,
  validateManualDeliveryPaymentChoice,
} from '../../lib/manualDeliveryPayment';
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
import { IN_STORE_STATUSES, isTestOrderLike, resolveActiveLegAndRider } from '../../lib/orders';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { ALL_AREA_NAMES, directActivatedMatch, extractOrderCoordinates, normalizeAreaKey, resolveActivatedArea } from '../../lib/puneAreas';
import { classifyOrderDelay, compareDelayedOrders, formatShortIstDate, formatShortIstDateTime } from '../../lib/delayClassification';
import { extractActualDeliveredMs, extractActualPickedUpMs } from '../../lib/dispatchTracker';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  subscribeSharedActiveHostelOrders,
  subscribeSharedActiveOrders,
  subscribeSharedRiderLiveLocations,
  subscribeSharedRiders,
} from '../../lib/liveCollections';
import { MetricFormulaEye, RollingNumber } from '../ui';
import CockpitChart from '../ui/CockpitChart';

const DRAWER_TODAY_CACHE_TTL_MS = 2 * 60 * 1000;
const _drawerTodayCache = new Map(); // dayKey -> { at, orders }

export function clearRidersDrawerCache() {
  _drawerTodayCache.clear();
}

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

function useViewportWidth() {
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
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
  onOpenLiveMap = null,
  liveDelays = null,
}) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openOrderDetails, openOrderEditor, openBag } = useOpsNavigation();
  const flashTimerRef = useRef(null);
  const portalNode = (node) => (typeof document !== 'undefined' ? createPortal(node, document.body) : node);
  const isMobile = useViewportWidth() < 768;
  const [riders, setRiders] = useState(null);
  const [liveLocationsMap, setLiveLocationsMap] = useState({});
  const [openOrders, setOpenOrders] = useState([]);
  const [allNonClosedOrders, setAllNonClosedOrders] = useState([]);
  const [drawerTab, setDrawerTab] = useState('active'); // active | completed | in_store | upcoming | history
  const [drawerOrderSearch, setDrawerOrderSearch] = useState('');
  const [drawerDbOrders, setDrawerDbOrders] = useState([]);
  const [drawerTodayOrders, setDrawerTodayOrders] = useState([]);
  const [drawerDbLoading, setDrawerDbLoading] = useState(false);
  const [riderShifts, setRiderShifts] = useState({});
  const [riderDailyOrderCap, setRiderDailyOrderCap] = useState(20);
  const [pastDaysAlert, setPastDaysAlert] = useState(null);
  const [liveFilter, setLiveFilter] = useState('all'); // all | live | in_transit | on_duty
  const [focusedRiderId, setFocusedRiderId] = useState('');
  const [expandedTrailId, setExpandedTrailId] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [autoAssignConfigOn, setAutoAssignConfigOn] = useState(false);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filterMode, setFilterMode] = useState('all'); // all | on_duty | auto_on | no_region
  const [areaFilter, setAreaFilter] = useState('all'); // all | no_area | <canonical area>
  const [drawerRiderId, setDrawerRiderId] = useState('');
  useEffect(() => {
    const raw = String(initialRiderId || '').trim();
    if (!raw || !riders) return;
    const stripped = raw.startsWith('name:') ? raw.slice(5).trim() : raw;
    const lower = stripped.toLowerCase();
    const hit = riders.find(
      (r) =>
        String(r.id) === raw
        || String(r.uid || '') === raw
        || String(r.riderId || '') === raw
        || String(r.name || '').trim().toLowerCase() === lower
        || String(r.fullName || '').trim().toLowerCase() === lower
        || String(r.displayName || '').trim().toLowerCase() === lower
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

  useEffect(() => () => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
  }, []);

  useEffect(() => {
    setDrawerTab('active');
    setDrawerOrderSearch('');
    setExpandedOrderId('');
    setShiftDraftNote('');
    setUpcomingOpen(false);
  }, [drawerRiderId]);

  useOverlayEscape(Boolean(drawerRiderId), () => setDrawerRiderId(''));
  useOverlayEscape(Boolean(editingProfileRider) && !savingProfile, () => setEditingProfileRider(null));
  useOverlayEscape(Boolean(editingAreasRider) && !savingAreas, () => setEditingAreasRider(null));
  useOverlayEscape(Boolean(reAutoModalOpen) && !reAutoBusy, () => setReAutoModalOpen(false));
  useOverlayEscape(Boolean(massModal) && !massBusy, () => setMassModal(null));
  useOverlayEscape(Boolean(quickReassignOrder) && !quickReassignBusy, () => setQuickReassignOrder(null));
  useOverlayEscape(Boolean(unassignTarget) && !unassignBusy, () => setUnassignTarget(null));
  useOverlayEscape(Boolean(statusTarget) && !statusBusy, () => setStatusTarget(null));
  useOverlayEscape(Boolean(cancelTarget) && !cancelBusy, () => setCancelTarget(null));
  useOverlayEscape(Boolean(deleteTarget) && !deleteBusy, () => setDeleteTarget(null));
  useOverlayEscape(Boolean(pendingConfirm), () => setPendingConfirm(null));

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

  useEffect(() => {
    return subscribeSharedRiders(
      (payload) => setRiders(payload?.riders || []),
      (err) => setError(err?.message || 'Could not load riders.'),
    );
  }, []);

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
        if (!o || o.deleted === true || o.isDeleted === true || o.archived === true || isTestOrderLike(o)) return false;
        const st = String(o.rawStatus || o.status || o.zoneStatus || '').toLowerCase().trim();
        return !CLOSED_ORDER_STATUSES.has(st);
      });
      setAllNonClosedOrders(nonClosed);
      setOpenOrders(nonClosed.filter((o) => getOrderLeg(o) !== null));
    };
    const unsubCart = subscribeSharedActiveOrders(
      (list) => {
        cartList = (list || []).map((d) => ({ ...d, _collection: 'cartdetails' }));
        mergeAndSet();
      },
      () => {},
    );
    const unsubHostels = subscribeSharedActiveHostelOrders(
      (list) => {
        hostelList = (list || []).map((d) => ({ ...d, _collection: 'hostels_orders' }));
        mergeAndSet();
      },
      () => {},
    );
    return () => {
      unsubShifts();
      unsubAlert();
      unsubCart();
      unsubHostels();
    };
  }, []);

  useEffect(() => {
    return subscribeSharedRiderLiveLocations(
      (rows) => {
        const next = {};
        (rows || []).forEach((d) => {
          const norm = normalizeLiveDoc(d.id, d);
          if (norm) next[d.id] = norm;
        });
        setLiveLocationsMap(next);
      },
      () => {},
    );
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const flashNotice = (msg) => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    setNotice(msg);
    notify.success(msg);
    flashTimerRef.current = window.setTimeout(() => setNotice(''), 6000);
  };

  const reportError = (err, action = 'riders.action') => {
    const text = typeof err === 'string' ? err : errMsg(err);
    setError(text);
    notify.error(err, { action, title: 'Riders update failed' });
  };

  const callFn = (name, payload) =>
    httpsCallable(functions, name)(payload).then((r) => r.data);

  const dispatchRiders = useMemo(
    () =>
      (riders || [])
        .filter((r) => isActiveDispatchRider(r))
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

  const ridersWithOverdueCount = useMemo(
    () => dispatchRiders.filter((r) => (ordersByRiderId.get(r.id) || []).some((x) => x.overdue)).length,
    [dispatchRiders, ordersByRiderId]
  );

  const filteredRiders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dispatchRiders.filter((r) => {
      const areas = canonicalizeRiderAreas(r.assignedAreas);
      if (filterMode === 'on_duty' && r.onDuty !== true) return false;
      if (filterMode === 'auto_on' && (r.onDuty !== true || r.autoAssignEnabled === false || areas.length === 0)) {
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
      const q = deferredSearch.trim().toLowerCase();
      if (!q) return true;
      return [r.name, r.phone, r.email, r.riderType, r.linkedWorkerId, ...areas].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [dispatchRiders, ordersByRiderId, filterMode, areaFilter, deferredSearch]);

  const drawerRider = useMemo(
    () => (drawerRiderId ? dispatchRiders.find((r) => r.id === drawerRiderId) || null : null),
    [drawerRiderId, dispatchRiders]
  );

  // Direct Firestore fetch for today's rider orders with 2m module cache (prevents 800 reads per rider click)
  useEffect(() => {
    if (!drawerRider) {
      setDrawerTodayOrders([]);
      return undefined;
    }
    const today = todayIst();
    const cached = _drawerTodayCache.get(today);
    if (cached && Date.now() - cached.at < DRAWER_TODAY_CACHE_TTL_MS) {
      setDrawerTodayOrders(cached.orders);
      return undefined;
    }
    let alive = true;
    const startMs = Date.parse(`${today}T00:00:00+05:30`);
    const endMs = startMs + 86400e3;
    const startTs = Timestamp.fromMillis(startMs);
    const endTs = Timestamp.fromMillis(endMs);
    Promise.all([
      getDocs(query(collection(db, 'cartdetails'), where('updatedAt', '>=', startTs), where('updatedAt', '<', endTs), limit(400))).catch(() => null),
      getDocs(query(collection(db, 'cartdetails'), where('deliveredAt', '>=', startTs), where('deliveredAt', '<', endTs), limit(400))).catch(() => null),
    ]).then(([uSnap, dSnap]) => {
      if (!alive) return;
      const byId = new Map();
      [uSnap, dSnap].forEach((snap) => {
        if (!snap) return;
        snap.docs.forEach((docSnap) => {
          byId.set(docSnap.id, { id: docSnap.id, _collection: 'cartdetails', ...(docSnap.data() || {}) });
        });
      });
      const list = [...byId.values()];
      _drawerTodayCache.set(today, { at: Date.now(), orders: list });
      setDrawerTodayOrders(list);
    });
    return () => {
      alive = false;
    };
  }, [drawerRider]);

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
      reportError(e, 'riders.re_auto_assign');
    } finally {
      setReAutoBusy(false);
    }
  };

  const handleConfirmMassReassign = async () => {
    if (!canMassReassign || !massModal?.fromRiderId || massBusy) return;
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
      reportError(e, 'riders.mass_reassign');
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
      notify.error(e, { action: 'riders.quick_reassign', title: 'Could not reassign order' });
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
      reportError(e, 'riders.unassign');
    } finally {
      setUnassignBusy(false);
    }
  };

  const handleConfirmOrderStatus = async () => {
    if (!statusTarget?.order?.id || !statusTarget?.nextStatus || statusBusy) return;
    const isDeliv = String(statusTarget.nextStatus).toLowerCase() === 'delivered';
    const dueState = isDeliv ? getManualDeliveryDueState(statusTarget.order) : null;
    if (isDeliv && dueState?.requiresPaymentPrompt) {
      const check = validateManualDeliveryPaymentChoice(
        { outcome: statusTarget.payOutcome || '', dueReason: statusTarget.dueReason || '' },
        dueState,
      );
      if (!check.ok) {
        setError(check.error);
        return;
      }
    }
    setStatusBusy(true);
    setError('');
    try {
      const curEmail = auth.currentUser?.email || 'manager';
      const curName = auth.currentUser?.displayName || curEmail;
      const curUid = auth.currentUser?.uid || '';
      let extraMeta = null;
      if (isDeliv) {
        const orderPatch = computeManualDeliveryPaymentPatch(
          statusTarget.order,
          dueState?.requiresPaymentPrompt ? { outcome: statusTarget.payOutcome, dueReason: statusTarget.dueReason } : {},
          { email: curEmail, name: curName, uid: curUid, role: isDeveloper ? 'developer' : isAdmin ? 'admin' : 'manager' },
          { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
        );
        const outcomeInfo = DELIVERY_PAYMENT_OUTCOMES.find((o) => o.id === statusTarget.payOutcome);
        extraMeta = {
          deliveredReason: 'manual_status_change',
          orderPatch,
          paymentOutcome: statusTarget.payOutcome || undefined,
          paymentOutcomeLabel: outcomeInfo
            ? (statusTarget.payOutcome === 'still_due' ? `${outcomeInfo.label} (${String(statusTarget.dueReason || '').trim()})` : outcomeInfo.label)
            : undefined,
        };
      }
      await changeOrderStatus(
        statusTarget.order.id,
        statusTarget.nextStatus,
        statusTarget.reason?.trim() || 'Updated from Riders drawer',
        extraMeta,
      );
      flashNotice(`Order #${statusTarget.order.globalOrderNumber || statusTarget.order.id.slice(-6)} status set to "${statusTarget.nextStatus}".`);
      setStatusTarget(null);
    } catch (e) {
      reportError(e, 'riders.order_status');
    } finally {
      setStatusBusy(false);
    }
  };

  const handleConfirmCancelOrder = async () => {
    if (!cancelTarget?.order?.id || cancelBusy) return;
    const guard = canCancelOrDeleteOrder(cancelTarget.order);
    if (!guard.allowed) {
      setError(guard.reason);
      return;
    }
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
        cancelTarget.order._collection || 'cartdetails',
        { isAdmin, isDeveloper },
      );
      flashNotice(`Order #${cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6)} cancelled and removed from rider load.`);
      setCancelTarget(null);
    } catch (e) {
      reportError(e, 'riders.cancel_order');
    } finally {
      setCancelBusy(false);
    }
  };

  const handleConfirmDeleteOrder = async () => {
    if (!canDeleteOrders || !deleteTarget?.order?.id || deleteBusy) return;
    const guard = canCancelOrDeleteOrder(deleteTarget.order);
    if (!guard.allowed) {
      setError(guard.reason);
      return;
    }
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
      const existingSnap = await getDoc(doc(db, colName, String(o.id)));
      if (!existingSnap.exists()) {
        setDeleteTarget(null);
        flashNotice('Order was already deleted.');
        return;
      }
      // Release any linked jute bags (current_order_id + conflict_order_id) and dark store slots first
      try {
        const [bagsSnap, conflictSnap] = await Promise.all([
          getDocs(query(collection(db, 'jute_bags'), where('current_order_id', '==', o.id))),
          getDocs(query(collection(db, 'jute_bags'), where('conflict_order_id', '==', o.id))),
        ]);
        const uniqueBagDocs = new Map();
        bagsSnap.docs.forEach((d) => uniqueBagDocs.set(d.id, d));
        conflictSnap.docs.forEach((d) => uniqueBagDocs.set(d.id, d));
        for (const bDoc of uniqueBagDocs.values()) {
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
              order_global_number: null,
              order_number: null,
              globalOrderNumber: null,
              conflict_flag: false,
              conflict_status: null,
              conflict_reason: null,
              conflict_slot_id: null,
              conflict_order_id: null,
              conflict_order_number: null,
              priority_pinned: false,
              priority_pin_note: '',
              updated_at: serverTimestamp(),
            },
            { merge: true }
          );
          const slotIds = Array.from(new Set([bData.slot_id, bData.conflict_slot_id].filter(Boolean)));
          for (const sid of slotIds) {
            const slotRef = doc(db, 'dark_store_slots', sid);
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
      reportError(e, 'riders.delete_order');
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
      reportError(e, 'riders.update_shift');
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
        const rawProfile = (riders || []).find((x) => x.id === id);
        if (rawProfile && !isActiveDispatchRider(rawProfile)) continue;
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

  const fleetLoadChartOption = useMemo(() => ({
    grid: { left: 10, right: 18, top: 14, bottom: 26, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: {
      type: 'category',
      data: liveRows.slice(0, 12).map((r) => (r.name.length > 10 ? `${r.name.slice(0, 9)}…` : r.name)),
    },
    yAxis: { type: 'value', minInterval: 1 },
    series: [{
      name: 'Active Orders',
      type: 'bar',
      barMaxWidth: 26,
      data: liveRows.slice(0, 12).map((r) => ({
        value: dailyLoadByRiderId.get(r.id) ?? r.activeOrderCount ?? 0,
        itemStyle: {
          color: r.statusBucket === 'in_transit' ? '#10b981' : r.statusBucket === 'on_duty' ? '#2589f5' : r.statusBucket === 'standby' ? '#f59e0b' : '#64748b',
          borderRadius: [5, 5, 0, 0],
        },
      })),
    }],
  }), [liveRows, dailyLoadByRiderId]);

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
          reportError(e, 'riders.toggle_global_auto');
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
          reportError(e, 'riders.retry_assignment');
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
          reportError(e, 'riders.toggle_duty');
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
          reportError(e, 'riders.toggle_auto');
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
      reportError(err, 'riders.save_profile');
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
      reportError(e, 'riders.save_areas');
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
          className="ck-bento"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 12,
            background: 'var(--ck-danger-soft)',
            borderColor: 'var(--ck-danger-border)',
            color: 'var(--ck-danger)',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError('')}
            style={{ border: 'none', background: 'transparent', color: 'var(--ck-danger)', cursor: 'pointer' }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {notice && (
        <div
          className="ck-bento"
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            background: 'var(--ck-accent-soft)',
            borderColor: 'var(--ck-accent-border)',
            color: 'var(--ck-accent-2)',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {notice}
        </div>
      )}

      {(() => {
        const liveC = liveDelays?.counts || null;
        const pCount = liveC ? Number(liveC.pickup ?? liveC.pickupDelayed ?? 0) : Number(pastDaysAlert?.openPickups || 0);
        const procCount = liveC ? Number(liveC.processing ?? liveC.processingDelayed ?? 0) : 0;
        const dCount = liveC ? Number(liveC.delivery ?? liveC.deliveryDelayed ?? 0) : Number(pastDaysAlert?.openDeliveries || 0);
        const totalOverdue = liveC ? (pCount + procCount + dCount) : Number(pastDaysAlert?.total || 0);
        if (totalOverdue <= 0) return null;
        const parts = [
          `${pCount} ${pCount === 1 ? 'Pickup' : 'Pickups'}`,
          ...(procCount > 0 ? [`${procCount} Processing`] : []),
          `${dCount} ${dCount === 1 ? 'Delivery' : 'Deliveries'}`,
        ];
        return (
          <div
            className="ck-bento"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '12px 16px',
              borderRadius: 14,
              background: 'var(--ck-danger-soft)',
              borderColor: 'var(--ck-danger-border)',
              color: 'var(--ck-danger)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <AlertTriangle size={18} style={{ color: 'var(--ck-danger)', flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--ck-text)' }}>
                  Overdue Orders Alert · {totalOverdue} Open ({parts.join(' · ')})
                </div>
                <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                  {liveC
                    ? 'Synced live with Delays & Issues operational counts.'
                    : (pastDaysAlert?.message || `Carry-over orders from earlier days still need action (${pastDaysAlert?.status || 'open'}).`)}
                </div>
              </div>
            </div>
            {canGlobalAutoAssign && (
              <button
                type="button"
                onClick={() => { setReAutoResult(null); setReAutoResetLocks(false); setReAutoModalOpen(true); }}
                className="ck-btn-danger"
                style={{ padding: '7px 12px', fontSize: 12 }}
              >
                <RefreshCw size={12} /> Re-Auto Assign All
              </button>
            )}
          </div>
        );
      })()}

      {/* Top System Auto-Assignment Banner */}
      <div
        className="ck-bento"
        style={{
          padding: 18,
          background: 'var(--ck-surface)',
          borderColor: 'var(--ck-accent-border)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
        }}
      >
        <div style={{ maxWidth: 640 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Navigation size={17} style={{ color: 'var(--ck-accent-2)' }} />
            <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
              Area &amp; Proximity Auto-Assignment
            </span>
            <span className={`ck-pill ck-pill-xs ${autoAssignConfigOn ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
              {autoAssignConfigOn ? 'ON' : 'OFF'}
            </span>
          </div>
          <p style={{ marginTop: 6, marginBottom: 0, fontSize: 12.5, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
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
                className="ck-btn-secondary"
                style={{ borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
              >
                <RefreshCw size={13} />
                Re-Auto Assign All
              </button>
              <button
                type="button"
                disabled={globalBusy}
                onClick={runAutoAssignNow}
                className="ck-btn-secondary"
              >
                <RefreshCw size={13} className={globalBusy ? 'spin' : ''} />
                Retry Unassigned
              </button>
              <button
                type="button"
                disabled={globalBusy}
                onClick={toggleGlobalAutoAssign}
                className={autoAssignConfigOn ? 'ck-btn-secondary' : 'ck-btn-primary'}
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
              className="ck-btn-secondary"
              style={{ borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' }}
            >
              <Route size={13} />
              Mass Reassign
            </button>
          )}
          {onOpenLiveMap && (
            <button
              type="button"
              onClick={onOpenLiveMap}
              className="ck-btn-secondary"
            >
              <Radio size={13} />
              Open Live Team Map
              <span
                className="tabular"
                style={{
                  borderRadius: 999,
                  padding: '1px 7px',
                  fontSize: 11,
                  fontWeight: 700,
                  background: 'var(--ck-accent-soft)',
                  color: 'var(--ck-accent-2)',
                }}
              >
                {liveStats.liveNow} live
              </span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Active Riders</span>
            <MetricFormulaEye
              title="12-Minute Live Status & Active-Leg Load"
              formula="Active Load = active pickup-leg orders + active delivery-leg orders"
              algorithm="Only pings within 12 minutes count as live. Load strictly counts the rider owning the current leg (not historical union)."
              source="RidersTab.jsx"
            />
          </div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-text)' }}>
            <RollingNumber value={stats.total} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{stats.onDutyCount} currently on duty</div>
        </div>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Auto-Assign Ready</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
            <RollingNumber value={stats.eligibleAutoCount} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>On duty + regions + Yes</div>
        </div>
        <div className="ck-bento" style={{ padding: 14 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>Covered System Areas</div>
          <div style={{ marginTop: 4, fontSize: 24, fontWeight: 800, color: 'var(--ck-text)' }}>
            <RollingNumber value={stats.coveredAreasCount} suffix={` / ${ALL_AREA_NAMES.length}`} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Rest covered by proximity</div>
        </div>
      </div>

      {/* Fleet Active-Leg Load Chart */}
      {liveRows.length > 0 && (
        <CockpitChart
          title="Fleet Active-Leg Load & Live Status"
          subtitle="Active-leg order count per rider (color indicates live 12m telemetry status)"
          explainer={{
            title: 'Active-Leg Load Rule',
            formula: 'Count = orders where rider owns current pickup OR delivery leg',
            algorithm: 'Prevents completed pickups from inflating current rider load. Green = in transit, Blue = on duty live, Amber = standby, Slate = offline.',
          }}
          height={185}
          option={fleetLoadChartOption}
        />
      )}

      {/* Search & Filter Toolbar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', flex: '1 1 360px' }}>
          <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 320 }}>
            <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rider name, phone, area…"
              className="ck-input"
              style={{ paddingLeft: 32, margin: 0 }}
            />
          </div>
          <select
            className="ck-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter riders by canonical area"
            style={{ width: 'auto', minWidth: 165, margin: 0, fontWeight: 600, fontSize: 12.5 }}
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
            ['overdue', `With Overdue (${ridersWithOverdueCount})`],
            ['no_region', 'No Region'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterMode(key)}
              className={filterMode === key ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ padding: '6px 12px', fontSize: 12 }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Riders Table */}
      {unassignedOpenOrders.length > 0 && (
        <div
          className="ck-bento"
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            borderColor: 'var(--ck-accent-border)',
            background: 'var(--ck-accent-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
            Unassigned Open Orders: {unassignedOpenOrders.length} ({overdueOpenOrdersCount} overdue across fleet)
          </span>
          <span className="tabular" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>
            {unassignedOpenOrders.slice(0, 6).map((o) => `#${o.globalOrderNumber || o.id.slice(-6).toUpperCase()}`).join(' · ')}
            {unassignedOpenOrders.length > 6 ? ` +${unassignedOpenOrders.length - 6} more` : ''}
          </span>
        </div>
      )}

      <div className="ck-table-wrap">
        {riders === null ? (
          <div className="loading-state" style={{ padding: 32, color: 'var(--ck-text-dim)' }}>
            <Loader2 size={18} className="spin" />
            <span>Loading riders…</span>
          </div>
        ) : filteredRiders.length === 0 ? (
          <div style={{ padding: 32, textAlign: 'center', fontSize: 13, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
            No matching riders found.
          </div>
        ) : isMobile ? (
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
            {filteredRiders.map((r) => {
              const areas = canonicalizeRiderAreas(r.assignedAreas);
              const assignedList = ordersByRiderId.get(r.id) || [];
              const activeAssigned = assignedList.filter((x) => !x.isFuture);
              const dailyLoad = dailyLoadByRiderId.get(r.id) || 0;
              const loadPct = Math.min(100, Math.round((dailyLoad / Math.max(1, riderDailyOrderCap)) * 100));
              const atCap = dailyLoad >= riderDailyOrderCap;
              const nearCap = dailyLoad >= riderDailyOrderCap * 0.8;
              const delayedCount = activeAssigned.filter((x) => x.delayInfo?.isOperationalDelay).length;
              return (
                <div
                  key={r.id}
                  onClick={() => setDrawerRiderId(r.id)}
                  className="ck-bento"
                  style={{ padding: '12px 13px', borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 8, cursor: 'pointer' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--ck-text)' }}>{r.name || 'Rider'}</div>
                      <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 1 }}>
                        {maskPhone(r.phone, showRawPhone) || r.email || '—'} · {activeAssigned.length} active
                        {delayedCount > 0 ? ` · ${delayedCount} delayed` : ''}
                      </div>
                    </div>
                    <span
                      className={`ck-pill ck-pill-xs ${r.onDuty ? 'ck-pill-blue' : 'ck-pill-neutral'}`}
                      onClick={(e) => { if (canEditRiders) { e.stopPropagation(); toggleRiderDuty(r); } }}
                    >
                      {r.onDuty ? 'On Duty' : 'Off Duty'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1, height: 6, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${loadPct}%`,
                          height: '100%',
                          borderRadius: 999,
                          background: atCap ? 'var(--ck-danger-solid)' : nearCap ? 'var(--ck-warn)' : 'var(--ck-accent)',
                        }}
                      />
                    </div>
                    <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: atCap ? 'var(--ck-danger)' : 'var(--ck-text-dim)', flexShrink: 0 }}>
                      {dailyLoad} / {riderDailyOrderCap}
                    </span>
                  </div>
                  {areas.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {areas.slice(0, 4).map((a) => (
                        <span key={a} className="ck-pill ck-pill-xs ck-pill-blue">{a}</span>
                      ))}
                      {areas.length > 4 && <span className="ck-pill ck-pill-xs ck-pill-neutral">+{areas.length - 4}</span>}
                    </div>
                  ) : (
                    <span className="ck-pill ck-pill-xs ck-pill-warn" style={{ alignSelf: 'flex-start' }}>
                      No region assigned
                    </span>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => setDrawerRiderId(r.id)}
                      className="ck-btn-primary"
                      style={{ flex: 1, padding: '6px 10px', fontSize: 12 }}
                    >
                      View Orders ({assignedList.length})
                    </button>
                    {onOpenRiderDispatch && (
                      <button
                        type="button"
                        onClick={() => onOpenRiderDispatch(r.id)}
                        className="ck-btn-secondary"
                        style={{ padding: '6px 10px', fontSize: 12 }}
                      >
                        Dispatch
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <table className="ck-table">
            <thead>
              <tr>
                <th>Rider &amp; Active-Leg Load</th>
                <th>Duty</th>
                <th>System Areas (19 max)</th>
                <th>Auto-Assign</th>
                <th style={{ textAlign: 'right' }}>Manage</th>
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
                const atCap = dailyLoad >= riderDailyOrderCap;
                const nearCap = dailyLoad >= riderDailyOrderCap * 0.8;
                const rShift = riderShifts[r.id] || null;
                const rType = String(r.riderType || 'b2c').toLowerCase();
                return (
                  <tr
                    key={r.id}
                    onClick={() => setDrawerRiderId(r.id)}
                    style={{
                      cursor: 'pointer',
                      background: drawerRiderId === r.id ? 'var(--ck-accent-soft)' : undefined,
                    }}
                  >
                    <td style={{ minWidth: 250 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, color: 'var(--ck-text)' }}>{r.name || 'Rider'}</span>
                        {(rType === 'b2b' || rType === 'both') && (
                          <span className="ck-pill ck-pill-xs ck-pill-violet" style={{ textTransform: 'uppercase' }}>
                            {rType === 'both' ? 'B2C+B2B' : 'B2B'}
                          </span>
                        )}
                        {r.linkedWorkerId && (
                          <span className="ck-pill ck-pill-xs ck-pill-sky">
                            Worker Linked
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <span className="tabular">{maskPhone(r.phone, showRawPhone) || r.email || '—'} · {activeAssigned.length} active</span>
                        {upcomingCount > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-sky">
                            {upcomingCount} upcoming
                          </span>
                        )}
                        {delayedCount > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-danger">
                            {delayedCount} delayed
                          </span>
                        )}
                      </div>
                      {/* Crisp inline active-leg load bar (strictly active-leg-only counts) */}
                      <div style={{ marginTop: 7, display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <div style={{ width: 108, height: 6, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${loadPct}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: atCap ? 'var(--ck-danger-solid)' : nearCap ? 'var(--ck-warn)' : 'var(--ck-accent)',
                              transition: 'width 200ms var(--ck-ease)',
                            }}
                          />
                        </div>
                        <span className="tabular" style={{ fontSize: 10.5, fontWeight: 700, color: atCap ? 'var(--ck-danger)' : 'var(--ck-text-dim)' }}>
                          {dailyLoad} / {riderDailyOrderCap} cap
                        </span>
                        <span className="ck-pill ck-pill-xs ck-pill-sky">
                          Today P:{todayPickupCount} / All:{pickupCount}
                        </span>
                        <span className="ck-pill ck-pill-xs ck-pill-violet">
                          Today D:{todayDeliveryCount} / All:{deliveryCount}
                        </span>
                        {rShift?.status && (
                          <span className={`ck-pill ck-pill-xs ${rShift.status === 'checked_in' ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
                            {rShift.status === 'checked_in' ? `In ${formatIstTime(rShift.check_in_at_ms || toMillis(rShift.check_in_at))}` : `Out ${formatIstTime(rShift.check_out_at_ms || toMillis(rShift.check_out_at))}`}
                          </span>
                        )}
                      </div>
                      {(() => {
                        const liveRow = liveRowById.get(r.id);
                        if (!liveRow || !liveRow.updatedAtMs) return null;
                        return (
                          <div style={{ marginTop: 5 }}>
                            <span
                              className={`ck-pill ck-pill-xs ${liveRow.isLive ? 'ck-pill-blue' : 'ck-pill-neutral'}`}
                            >
                              <Radio size={10} />
                              GPS {formatAge(liveRow.ageMs)}
                              {liveRow.distanceKm != null ? ` · ${liveRow.distanceKm.toFixed(1)} km` : ''}
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      {canEditRiders ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => toggleRiderDuty(r)}
                          className={`ck-pill ck-pill-sm ${r.onDuty ? 'ck-pill-blue' : 'ck-pill-neutral'}`}
                          style={{ cursor: isBusy ? 'not-allowed' : 'pointer' }}
                        >
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </button>
                      ) : (
                        <span className={`ck-pill ck-pill-sm ${r.onDuty ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
                          {r.onDuty ? 'On Duty' : 'Off Duty'}
                        </span>
                      )}
                    </td>
                    <td style={{ minWidth: 220 }}>
                      {areas.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {areas.map((a) => (
                            <span key={a} className="ck-pill ck-pill-xs ck-pill-blue">
                              {a}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="ck-pill ck-pill-xs ck-pill-warn">
                          <AlertTriangle size={11} /> No region (not auto-assigned)
                        </span>
                      )}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                        {canEditRiders ? (
                          <div
                            style={{
                              display: 'inline-flex',
                              borderRadius: 9,
                              border: '1px solid var(--ck-border-strong)',
                              background: 'var(--ck-surface-2)',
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
                                fontWeight: 700,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: autoToggleOn ? 'var(--ck-accent)' : 'transparent',
                                color: autoToggleOn ? '#ffffff' : 'var(--ck-text-muted)',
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
                                fontWeight: 700,
                                cursor: isBusy ? 'not-allowed' : 'pointer',
                                background: !autoToggleOn ? 'var(--ck-surface-hover)' : 'transparent',
                                color: !autoToggleOn ? 'var(--ck-text)' : 'var(--ck-text-muted)',
                              }}
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontWeight: 700, color: autoToggleOn ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)' }}>
                            {autoToggleOn ? 'Yes' : 'No'}
                          </span>
                        )}
                        <span style={{ fontSize: 10.5, color: willReceiveAuto ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)', fontWeight: 600 }}>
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
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {onOpenRiderDispatch && (
                          <button
                            type="button"
                            onClick={() => onOpenRiderDispatch(r.id)}
                            className="ck-btn-secondary"
                            style={{ padding: '6px 10px', fontSize: 11.5 }}
                          >
                            Dispatch
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDrawerRiderId(r.id)}
                          className="ck-btn-primary"
                          style={{ padding: '6px 11px', fontSize: 11.5 }}
                        >
                          View Orders ({assignedList.length})
                        </button>
                        {canEditRiderDetails && (
                          <button
                            type="button"
                            onClick={() => openProfileModal(r)}
                            className="ck-btn-secondary"
                            style={{ padding: '6px 11px', fontSize: 11.5 }}
                          >
                            <Pencil size={12} />
                            Edit Details
                          </button>
                        )}
                        {canEditRiders && (
                          <button
                            type="button"
                            onClick={() => openAreaModal(r)}
                            className="ck-btn-secondary"
                            style={{ padding: '6px 11px', fontSize: 11.5, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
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

      {/* Admin / Dev Rider Profile Edit Modal */}
      {editingProfileRider && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !savingProfile && setEditingProfileRider(null)}
        >
          <div className="ck-overlay" />
          <form
            className="ck-modal-card"
            style={{ maxWidth: 500 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={saveRiderProfile}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <Pencil size={15} style={{ color: 'var(--ck-accent-2)' }} />
                  <span>Edit Rider Details · {editingProfileRider.name || 'Rider'}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                  Update rider name, mobile, login email, vehicle info, notes, or password.
                </p>
              </div>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => setEditingProfileRider(null)}
                className="ck-icon-btn"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Full Name *</label>
                  <input
                    className="ck-input"
                    required
                    maxLength={60}
                    value={profileForm.name}
                    onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Mobile Number</label>
                  <input
                    className="ck-input tabular"
                    inputMode="numeric"
                    placeholder="10 digits"
                    value={profileForm.phone}
                    onChange={(e) => setProfileForm((p) => ({ ...p, phone: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Email (Login) *</label>
                  <input
                    type="email"
                    className="ck-input"
                    required
                    maxLength={120}
                    value={profileForm.email}
                    onChange={(e) => setProfileForm((p) => ({ ...p, email: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Vehicle Number</label>
                  <input
                    className="ck-input"
                    maxLength={30}
                    placeholder="e.g. MH12 AB 1234"
                    value={profileForm.vehicleNumber}
                    onChange={(e) => setProfileForm((p) => ({ ...p, vehicleNumber: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Notes (optional)</label>
                <input
                  className="ck-input"
                  maxLength={300}
                  placeholder="Optional note for admin/ops"
                  value={profileForm.notes}
                  onChange={(e) => setProfileForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </div>

              {isAdmin && (
                <div style={{ borderRadius: 10, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-warn)', lineHeight: 1.4 }}>
                    Admin Password Reset: Entering a new password signs out all active Rider App sessions immediately.
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    className="ck-input"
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
                  className="ck-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="ck-btn-primary"
                >
                  {savingProfile ? 'Saving…' : 'Save Details'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Strict 19-System-Area Picker Modal */}
      {editingAreasRider && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !savingAreas && setEditingAreasRider(null)}
        >
          <div className="ck-overlay" />
          <div
            className="ck-modal-card"
            style={{ maxWidth: 540 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <UserCheck size={16} style={{ color: 'var(--ck-accent-2)' }} />
                  <span>Assign System Areas · {editingAreasRider.name}</span>
                </div>
                <p style={{ margin: '3px 0 0', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                  Only our 19 system areas are selectable. Uncovered areas route to the nearest auto-assign rider by proximity.
                </p>
              </div>
              <button
                type="button"
                disabled={savingAreas}
                onClick={() => setEditingAreasRider(null)}
                className="ck-icon-btn"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                className="ck-input"
                value={areaSearch}
                onChange={(e) => setAreaSearch(e.target.value)}
                placeholder="Search system area…"
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, maxHeight: 250, overflowY: 'auto', padding: 10, borderRadius: 12, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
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
                        fontWeight: 600,
                        cursor: locked ? 'not-allowed' : 'pointer',
                        border: selected
                          ? '1px solid var(--ck-accent)'
                          : '1px solid var(--ck-border-strong)',
                        background: selected
                          ? 'var(--ck-accent)'
                          : locked
                            ? 'var(--ck-surface-hover)'
                            : 'var(--ck-surface)',
                        color: selected
                          ? '#ffffff'
                          : locked
                            ? 'var(--ck-text-muted)'
                            : 'var(--ck-text)',
                        opacity: locked ? 0.65 : 1,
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
                <div style={{ borderRadius: 10, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', padding: '8px 12px', fontSize: 12, fontWeight: 700, color: 'var(--ck-warn)' }}>
                  No system region selected: this rider will NOT receive auto-assigned orders.
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={() => setDraftAreas([])}
                  className="ck-btn-secondary"
                >
                  Clear Regions
                </button>
                <button
                  type="button"
                  disabled={savingAreas}
                  onClick={saveAreas}
                  className="ck-btn-primary"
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
        const msToIstDay = (ms) => (ms > 0 ? new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10) : '');
        const matchesPickupByRider = (o) => {
          const pk = String(o.pickupRiderId || (!String(o.deliveryRiderId || '').trim() ? (o.riderId || '') : '')).trim();
          return Boolean(pk && dKeySet.has(pk));
        };
        const matchesDeliveryByRider = (o) => {
          const dk = String(o.deliveryRiderId || o.riderId || '').trim();
          return Boolean(dk && dKeySet.has(dk));
        };
        const dCompletedMap = new Map();
        let dTodayPickupsDone = 0;
        let dTodayDeliveriesDone = 0;
        drawerTodayOrders.forEach((o) => {
          if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) return;
          const st = String(o.rawStatus || o.status || o.zoneStatus || '').toLowerCase().trim();
          if (st.includes('cancel')) return;
          const pkDay = msToIstDay(extractActualPickedUpMs(o));
          const delDay = msToIstDay(extractActualDeliveredMs(o));
          const didPickupToday = pkDay === today && matchesPickupByRider(o);
          const didDeliverToday = delDay === today && CLOSED_ORDER_STATUSES.has(st) && matchesDeliveryByRider(o);
          if (didPickupToday) dTodayPickupsDone += 1;
          if (didDeliverToday) dTodayDeliveriesDone += 1;
          if (didPickupToday || didDeliverToday) {
            dCompletedMap.set(o.id, wrapOrderForDrawer(o));
          }
        });
        const dCompletedToday = [...dCompletedMap.values()];
        const dHistoryMap = new Map();
        [...dOrders, ...dInStore, ...dCompletedToday].forEach((x) => dHistoryMap.set(x.order.id, x));
        drawerDbOrders.forEach((o) => {
          if (orderMatchesRiderKeys(o, dKeySet) && !dHistoryMap.has(o.id)) {
            dHistoryMap.set(o.id, wrapOrderForDrawer(o));
          }
        });
        const dHistory = [...dHistoryMap.values()];
        const dPartialRes = collectRiderPartialTrips(drawerRider, [...openOrders, ...drawerDbOrders]);
        const dPartialToday = collectRiderPartialTrips(drawerRider, [...openOrders, ...drawerDbOrders], { dateFrom: today, dateTo: today });
        dTodayDeliveriesDone += dPartialToday.totalTrips;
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
        const dCompletedFiltered = dCompletedToday.filter(matchDrawerQ);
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
          const badgeMeta = isFuture
            ? { cls: 'ck-pill-sky', label: `UPCOMING · ${formatShortIstDate(delayInfo?.pickupDay || delayInfo?.dropDay)}` }
            : delayInfo?.category === 'pickup_delay'
              ? { cls: 'ck-pill-danger', label: `P0 · Pickup Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
              : delayInfo?.category === 'processing_delay'
                ? { cls: 'ck-pill-warn', label: `Processing Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
                : delayInfo?.category === 'delivery_delay'
                  ? { cls: 'ck-pill-warn', label: `Delivery Delayed${delayInfo.delayDays >= 1 ? ` · ${delayInfo.delayDays}d` : ` · ${delayInfo.delayHours}h`}` }
                  : delayInfo?.isCustomerHold
                    ? { cls: 'ck-pill-violet', label: delayInfo.delayText }
                    : null;
          return (
            <div
              key={`${o._collection || 'cartdetails'}-${o.id}`}
              className="ck-bento"
              style={{
                background: delayInfo?.category === 'pickup_delay' ? 'var(--ck-danger-soft)' : overdue ? 'var(--ck-warn-soft)' : isFuture ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                borderColor: delayInfo?.category === 'pickup_delay' ? 'var(--ck-danger-border)' : overdue ? 'var(--ck-warn-border)' : isFuture ? 'var(--ck-accent-border)' : 'var(--ck-border)',
                borderRadius: 12,
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div
                onClick={() => setExpandedOrderId(isExpanded ? '' : o.id)}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ck-link-btn tabular"
                    title="Open order details"
                    onClick={(e) => {
                      e.stopPropagation();
                      openOrderDetails(o.id);
                    }}
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13.5, fontWeight: 800, color: 'var(--ck-accent-2)' }}
                  >
                    #{o.globalOrderNumber || o.id.slice(-6).toUpperCase()}
                  </button>
                  {area && (
                    <span className="ck-pill ck-pill-xs ck-pill-blue">
                      {area}
                    </span>
                  )}
                  {badgeMeta && (
                    <span className={`ck-pill ck-pill-xs ${badgeMeta.cls}`}>
                      {badgeMeta.label}
                    </span>
                  )}
                  <span className="ck-pill ck-pill-xs ck-pill-neutral" style={{ textTransform: 'capitalize' }}>
                    {o.status || 'pending'}
                  </span>
                  {totalLabel !== '—' && (
                    <span className="tabular" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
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
                  className="ck-btn-secondary"
                  style={{ padding: '3px 8px', fontSize: 10.5, borderRadius: 7 }}
                >
                  <Eye size={11} /> {isExpanded ? 'Hide' : 'Details'}
                  {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>
                <button
                  type="button"
                  className="ck-link-btn"
                  style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    openCustomer({
                      userId: o.userId || o.uid || '',
                      name: o.userName || o.customerName || 'Customer',
                      phone,
                      address,
                      orderId: o.id,
                      order: o,
                    });
                  }}
                >
                  {o.userName || o.customerName || 'Customer'}
                </button>
                {phone && (
                  <a
                    href={`tel:${phone}`}
                    onClick={(e) => e.stopPropagation()}
                    className="tabular"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
                  >
                    <Phone size={10} /> {maskPhone(phone, showRawPhone)}
                  </a>
                )}
              </div>
              {/* Front-screen dates strip (always visible without clicking Details) */}
              <div
                className="tabular"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border)',
                  borderRadius: 8,
                  padding: '5px 8px',
                  fontSize: 11,
                  color: 'var(--ck-text-dim)',
                }}
              >
                <span>Booked: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDateTime(delayInfo?.bookedMs)}</strong></span>
                <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                <span>Pickup: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(delayInfo?.pickupDay)}</strong>{pSlot ? ` (${pSlot})` : ''}</span>
                <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                <span>Delivery: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(delayInfo?.dropDay)}</strong>{dSlot ? ` (${dSlot})` : ''}</span>
              </div>
              {address && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                  <MapPin size={11} style={{ color: 'var(--ck-accent-2)', flexShrink: 0, marginTop: 2 }} />
                  <span>{address}</span>
                </div>
              )}
              {oBags.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {oBags.map((code) => (
                    <button
                      key={code}
                      type="button"
                      className="ck-pill ck-pill-xs ck-pill-blue"
                      title={`Inspect bag ${code}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openBag(code);
                      }}
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', cursor: 'pointer' }}
                    >
                      {code}
                    </button>
                  ))}
                </div>
              )}

              {isExpanded && (
                <div style={{ marginTop: 4, padding: 10, borderRadius: 9, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', fontSize: 11, color: 'var(--ck-text-dim)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Order ID</div>
                      <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 700, color: 'var(--ck-text)', wordBreak: 'break-all' }}>{o.id}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Bill / Payment</div>
                      <div style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                        {totalLabel} · {o.paymentStatus || (o.paymentDone ? 'Paid' : 'Unpaid')}
                        {o.paymentMethod ? ` (${o.paymentMethod})` : ''}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Pickup / Drop</div>
                      <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>
                        {delayInfo?.pickupDay || o.pickupDate || '—'} → {delayInfo?.dropDay || o.dropDate || '—'}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Clothes / Weight</div>
                      <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>
                        {o.clothesCount ?? o.totalClothes ?? '—'} pcs · {o.weight ?? o.totalWeight ?? '—'} kg
                      </div>
                    </div>
                  </div>
                  {services.length > 0 && (
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)', marginBottom: 4 }}>Services</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {services.map((svc, idx) => (
                          <span key={idx} className="ck-pill ck-pill-xs ck-pill-neutral">
                            {svc}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {(o.instructions || o.notes || o.specialInstructions) && (
                    <div>
                      <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Notes</div>
                      <div style={{ color: 'var(--ck-text)' }}>{o.instructions || o.notes || o.specialInstructions}</div>
                    </div>
                  )}
                </div>
              )}

              {canEditRiders && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, borderTop: '1px solid var(--ck-border)', paddingTop: 8, marginTop: 2 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickReassignErr('');
                      setQuickReassignOrder({ order: o, toRiderId: '' });
                    }}
                    className="ck-btn-secondary"
                    style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
                  >
                    Reassign
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUnassignReason('');
                      setUnassignTarget(o);
                    }}
                    className="ck-btn-secondary"
                    style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' }}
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
                    className="ck-btn-secondary"
                    style={{ padding: '4px 9px', fontSize: 11 }}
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
                    className="ck-btn-secondary"
                    style={{ marginLeft: 'auto', padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)' }}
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
                      className="ck-btn-danger"
                      style={{ padding: '4px 9px', fontSize: 11 }}
                    >
                      <Trash2 size={11} /> Delete
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        };

        return portalNode(
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9100, background: 'var(--ck-backdrop)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', display: 'flex', justifyContent: 'flex-end' }}
            onClick={() => setDrawerRiderId('')}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ width: '100%', maxWidth: 640, height: '100%', background: 'var(--ck-canvas)', borderLeft: '1px solid var(--ck-border-strong)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--ck-shadow-lg)' }}
            >
              {/* Drawer Header */}
              <div style={{ padding: isMobile ? '12px 14px' : '16px 20px', background: 'var(--ck-rail)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 17 }}>{drawerRider.name || 'Rider'}</strong>
                    <span className={`ck-pill ck-pill-xs ${drawerRider.onDuty ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
                      {drawerRider.onDuty ? 'On Duty' : 'Off Duty'}
                    </span>
                    <span className="ck-pill ck-pill-xs ck-pill-violet" style={{ textTransform: 'uppercase' }}>
                      {dType === 'both' ? 'B2C + B2B' : dType}
                    </span>
                    {drawerRider.linkedWorkerId && (
                      <span className="ck-pill ck-pill-xs ck-pill-sky">
                        Worker: {drawerRider.linkedWorkerId}
                      </span>
                    )}
                  </div>
                  <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 4 }}>
                    {drawerRider.phone ? maskPhone(drawerRider.phone, showRawPhone) : 'No phone'} · {drawerRider.email || ''}
                  </div>
                  {dAreas.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                      {dAreas.map((a) => (
                        <span key={a} className="ck-pill ck-pill-xs ck-pill-blue">
                          {a}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => setDrawerRiderId('')} className="ck-icon-btn">
                  <X size={16} />
                </button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? 13 : 18, display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--ck-canvas)', WebkitOverflowScrolling: 'touch' }}>
                {/* Daily Load Bar */}
                <div className="ck-bento" style={{ padding: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 7, gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
                      Active-Leg Load ({dPickups.length} pickups · {dDeliveries.length} drops · {dUpcoming.length} upcoming)
                    </span>
                    <span className="tabular" style={{ fontSize: 13, fontWeight: 800, color: dLoad >= riderDailyOrderCap ? 'var(--ck-danger)' : 'var(--ck-accent-2)' }}>
                      {dLoad} / {riderDailyOrderCap}{dLoad >= riderDailyOrderCap ? ' (AT CAP)' : ''}
                    </span>
                  </div>
                  <div style={{ width: '100%', height: 8, borderRadius: 999, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${dLoadPct}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: dLoad >= riderDailyOrderCap ? 'var(--ck-danger-solid)' : dLoad >= riderDailyOrderCap * 0.8 ? 'var(--ck-warn)' : 'var(--ck-accent)',
                        transition: 'width 200ms var(--ck-ease)',
                      }}
                    />
                  </div>
                  {(canMassReassign || onOpenRiderDispatch) && dOrders.length > 0 && (
                    <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                      {onOpenRiderDispatch && (
                        <button
                          type="button"
                          onClick={() => onOpenRiderDispatch(drawerRider.id)}
                          className="ck-btn-secondary"
                          style={{ padding: '6px 12px', fontSize: 12, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
                        >
                          Open in Dispatch Board
                        </button>
                      )}
                      {canMassReassign && (
                        <button
                          type="button"
                          onClick={() => handleOpenMassReassign(drawerRider.id)}
                          className="ck-btn-secondary"
                          style={{ padding: '6px 12px', fontSize: 12, borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' }}
                        >
                          <Route size={13} /> Mass Reassign All ({dOrders.length})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Today's Progress Summary (Completed Today separated from Active-Leg Load) */}
                <div className="ck-bento" style={{ padding: 13, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Done Today</div>
                    <div className="tabular" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ck-ok)', marginTop: 2 }}>
                      {dTodayPickupsDone + dTodayDeliveriesDone}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Pickups Done</div>
                    <div className="tabular" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>
                      {dTodayPickupsDone}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Drops Done</div>
                    <div className="tabular" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ck-text)', marginTop: 2 }}>
                      {dTodayDeliveriesDone}
                    </div>
                  </div>
                </div>

                {/* Shift Card (rider_shifts) */}
                <div className="ck-bento" style={{ padding: 13, display: 'flex', flexDirection: 'column', gap: 9 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-accent-2)' }}>
                      <Clock size={13} /> Today&apos;s Shift ({todayIst()})
                    </span>
                    <span className={`ck-pill ck-pill-xs ${dShift?.status === 'checked_in' ? 'ck-pill-blue' : 'ck-pill-neutral'}`}>
                      {dShift?.status === 'checked_in' ? 'Checked In' : dShift?.status === 'checked_out' ? 'Checked Out' : 'Not Logged'}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, fontSize: 11.5 }}>
                    <div style={{ background: 'var(--ck-surface-2)', borderRadius: 9, padding: '7px 10px', border: '1px solid var(--ck-border)' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-text-muted)' }}>CHECK-IN</div>
                      <div className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>{dShift ? formatIstTime(dShift.check_in_at_ms || toMillis(dShift.check_in_at)) : '—'}</div>
                    </div>
                    <div style={{ background: 'var(--ck-surface-2)', borderRadius: 9, padding: '7px 10px', border: '1px solid var(--ck-border)' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-text-muted)' }}>CHECK-OUT</div>
                      <div className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>{dShift ? formatIstTime(dShift.check_out_at_ms || toMillis(dShift.check_out_at)) : '—'}</div>
                    </div>
                    <div style={{ background: 'var(--ck-surface-2)', borderRadius: 9, padding: '7px 10px', border: '1px solid var(--ck-border)' }}>
                      <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-text-muted)' }}>WORKED</div>
                      <div className="tabular" style={{ fontWeight: 700, color: 'var(--ck-accent-2)', marginTop: 2 }}>{dShift?.worked_minutes ? `${Math.floor(dShift.worked_minutes / 60)}h ${dShift.worked_minutes % 60}m` : '—'}</div>
                    </div>
                  </div>
                  {dShift?.note && <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>Note: {dShift.note}</div>}
                  {canEditRiders && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                      <input
                        className="ck-input"
                        style={{ flex: 1, minWidth: 160, margin: 0, fontSize: 11.5 }}
                        placeholder="Optional shift note…"
                        value={shiftDraftNote}
                        onChange={(e) => setShiftDraftNote(e.target.value)}
                      />
                      <button
                        type="button"
                        disabled={shiftBusy}
                        onClick={() => handleUpdateShiftStatus(drawerRider, 'checked_in')}
                        className="ck-btn-primary"
                        style={{ padding: '6px 11px', fontSize: 11.5 }}
                      >
                        Check In
                      </button>
                      <button
                        type="button"
                        disabled={shiftBusy}
                        onClick={() => handleUpdateShiftStatus(drawerRider, 'checked_out')}
                        className="ck-btn-secondary"
                        style={{ padding: '6px 11px', fontSize: 11.5 }}
                      >
                        Check Out
                      </button>
                    </div>
                  )}
                </div>

                {/* Order Search & Tabs inside Rider Profile */}
                <div className="ck-bento" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ position: 'relative' }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
                    <input
                      type="text"
                      className="ck-input"
                      style={{ margin: 0, paddingLeft: 32, fontSize: 12.5 }}
                      placeholder="Search #order (e.g. #3574), customer, phone, area, bag…"
                      value={drawerOrderSearch}
                      onChange={(e) => setDrawerOrderSearch(e.target.value)}
                    />
                    {drawerDbLoading && (
                      <Loader2 size={13} className="spin" style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-accent-2)' }} />
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {[
                      ['active', `Active (${dPickups.length + dDeliveries.length})`],
                      ['completed', `Completed Today (${dCompletedFiltered.length})`],
                      ['in_store', `In Store (${dInStoreFiltered.length})`],
                      ['upcoming', `Upcoming (${dUpcoming.length})`],
                      ['history', `History / All (${dHistoryFiltered.length})`],
                    ].map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setDrawerTab(id)}
                        className={drawerTab === id ? 'ck-btn-primary' : 'ck-btn-secondary'}
                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {drawerTab === 'completed' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-ok)' }}>
                      Completed Today ({dCompletedFiltered.length})
                    </div>
                    {dCompletedFiltered.length === 0 ? (
                      <div className="ck-bento" style={{ borderStyle: 'dashed', padding: 14, fontSize: 12, color: 'var(--ck-text-muted)', textAlign: 'center' }}>
                        No pickups or deliveries completed by this rider today yet.
                      </div>
                    ) : (
                      dCompletedFiltered.map(renderDrawerCard)
                    )}
                  </div>
                )}

                {(drawerTab === 'in_store' || dQ) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-accent-2)' }}>
                      In Store · Picked Up ({dInStoreFiltered.length})
                    </div>
                    {dInStoreFiltered.length === 0 ? (
                      <div className="ck-bento" style={{ borderStyle: 'dashed', padding: 14, fontSize: 12, color: 'var(--ck-text-muted)', textAlign: 'center' }}>
                        No in-store orders linked to this rider.
                      </div>
                    ) : (
                      dInStoreFiltered.map(renderDrawerCard)
                    )}
                  </div>
                )}

                {drawerTab === 'history' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {dPartialRes.totalTrips > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 4 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-warn)' }}>
                          Part Delivery Trips ({dPartialRes.totalTrips} · ₹{fmtInrPlain(dPartialRes.totalCollected)} collected)
                        </div>
                        {dPartialRes.trips.map((trip) => (
                          <div key={`${trip.orderId}_${trip.tripIndex ?? trip.dayIst}`} className="ck-bento" style={{ padding: '9px 11px', fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                              <strong>#{trip.globalOrderNumber || trip.orderId.slice(-6)} · {trip.userName || 'Customer'}</strong>
                              <span className="tabular" style={{ color: 'var(--ck-text-dim)' }}>{trip.dayIst}</span>
                            </div>
                            <div style={{ color: 'var(--ck-text-dim)' }}>
                              {trip.bagIds.length} bag(s) · Paid ₹{fmtInrPlain(trip.amountPaid)} · Left ₹{fmtInrPlain(trip.amountLeft)}
                              {trip.reasonText ? ` · ${trip.reasonText}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
                      History / All Linked Orders ({dHistoryFiltered.length})
                    </div>
                    {dHistoryFiltered.length === 0 ? (
                      <div className="ck-bento" style={{ borderStyle: 'dashed', padding: 14, fontSize: 12, color: 'var(--ck-text-muted)', textAlign: 'center' }}>
                        No matching orders found for this rider.
                      </div>
                    ) : (
                      dHistoryFiltered.map(renderDrawerCard)
                    )}
                  </div>
                )}

                {/* Active Pickups (P0 first) & Deliveries (due today & overdue only) */}
                {(drawerTab === 'active' || dQ) && [
                  { key: 'pickups', title: `P0 Pickups · Due Today & Overdue (${dPickups.length})`, items: dPickups, accent: 'var(--ck-accent-2)' },
                  { key: 'deliveries', title: `Deliveries · Due Today & Overdue (${dDeliveries.length})`, items: dDeliveries, accent: 'var(--ck-violet)' },
                ].map((grp) => (
                  <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: grp.accent }}>
                      {grp.title}
                    </div>
                    {grp.items.length === 0 ? (
                      <div className="ck-bento" style={{ borderStyle: 'dashed', padding: 14, fontSize: 12, color: 'var(--ck-text-muted)', textAlign: 'center' }}>
                        No active {grp.key} due today or overdue.
                      </div>
                    ) : (
                      grp.items.map(renderDrawerCard)
                    )}
                  </div>
                ))}

                {/* Upcoming / Future Scheduled Orders (collapsible) */}
                {(drawerTab === 'upcoming' || (drawerTab === 'active' && dUpcoming.length > 0)) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--ck-border)', paddingTop: 10 }}>
                    <button
                      type="button"
                      onClick={() => setUpcomingOpen((v) => !v)}
                      className="ck-btn-secondary"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        width: '100%',
                        borderColor: 'var(--ck-accent-border)',
                        background: 'var(--ck-accent-soft)',
                        color: 'var(--ck-accent-2)',
                        padding: '9px 12px',
                        fontSize: 11.5,
                        fontWeight: 700,
                        textTransform: 'uppercase',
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
      {quickReassignOrder && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !quickReassignBusy && setQuickReassignOrder(null)}
        >
          <div className="ck-overlay" />
          <div className="ck-modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>
                Reassign Order #{quickReassignOrder.order.globalOrderNumber || quickReassignOrder.order.id.slice(-6).toUpperCase()}
              </strong>
              <button type="button" disabled={quickReassignBusy} onClick={() => setQuickReassignOrder(null)} className="ck-icon-btn">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <select
                className="ck-input"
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
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-danger)', background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 8, padding: '8px 10px' }}>
                  {quickReassignErr}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={quickReassignBusy} onClick={() => setQuickReassignOrder(null)}>Cancel</button>
                <button type="button" className="ck-btn-primary" disabled={quickReassignBusy || !quickReassignOrder.toRiderId} onClick={handleQuickReassignOrder}>
                  {quickReassignBusy ? 'Reassigning…' : 'Confirm Reassign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Unassign Order Confirmation Modal */}
      {unassignTarget && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !unassignBusy && setUnassignTarget(null)}
        >
          <div className="ck-overlay" />
          <div className="ck-modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>
                Unassign Order #{unassignTarget.globalOrderNumber || unassignTarget.id.slice(-6).toUpperCase()}?
              </strong>
              <button type="button" onClick={() => !unassignBusy && setUnassignTarget(null)} className="ck-icon-btn">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              <div style={{ background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 10, padding: '10px 12px', fontWeight: 600 }}>
                Removes this order from <strong>{drawerRider?.name || 'this rider'}</strong> and moves it back to the Unassigned queue. Auto-assign will skip it until manually assigned.
              </div>
              <input
                className="ck-input"
                type="text"
                value={unassignReason}
                onChange={(e) => setUnassignReason(e.target.value)}
                placeholder="Reason (optional, e.g. rider overloaded)"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={unassignBusy} onClick={() => setUnassignTarget(null)}>Keep Assigned</button>
                <button
                  type="button"
                  disabled={unassignBusy}
                  onClick={handleConfirmUnassignOrder}
                  className="ck-btn-primary"
                  style={{ background: 'var(--ck-warn)', color: 'var(--ck-on-warn)' }}
                >
                  {unassignBusy ? 'Unassigning…' : 'Confirm Unassign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Change Status Modal */}
      {statusTarget && portalNode((() => {
        const isDeliv = String(statusTarget.nextStatus || '').toLowerCase() === 'delivered';
        const dueState = isDeliv ? getManualDeliveryDueState(statusTarget.order) : null;
        const needsPayGate = Boolean(isDeliv && dueState?.requiresPaymentPrompt);
        return (
          <div
            className="ck-modal-wrap"
            style={{ zIndex: 9620 }}
            onClick={() => !statusBusy && setStatusTarget(null)}
          >
            <div className="ck-overlay" />
            <div className="ck-modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 14 }}>
                  Change Status · #{statusTarget.order.globalOrderNumber || statusTarget.order.id.slice(-6).toUpperCase()}
                </strong>
                <button type="button" onClick={() => !statusBusy && setStatusTarget(null)} className="ck-icon-btn">
                  <X size={16} />
                </button>
              </div>
              <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
                <select
                  className="ck-input"
                  value={statusTarget.nextStatus}
                  onChange={(e) => setStatusTarget((p) => ({ ...p, nextStatus: e.target.value, payOutcome: '', dueReason: '' }))}
                >
                  {MANUAL_STATUSES.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
                <input
                  className="ck-input"
                  type="text"
                  value={statusTarget.reason}
                  onChange={(e) => setStatusTarget((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="Note (optional)"
                />
                {needsPayGate && (
                  <div style={{ borderRadius: 10, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', padding: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-warn)' }}>
                      ₹{dueState.due.toLocaleString('en-IN')} is still unpaid. Confirm how payment was handled:
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 6 }}>
                      {DELIVERY_PAYMENT_OUTCOMES.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setStatusTarget((p) => ({ ...p, payOutcome: opt.id }))}
                          className={statusTarget.payOutcome === opt.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
                          style={{ fontSize: 11.5, padding: '6px 9px', justifyContent: 'flex-start' }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    {statusTarget.payOutcome === 'still_due' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {STILL_DUE_REASON_PRESETS.map((pr) => (
                            <button
                              key={pr}
                              type="button"
                              onClick={() => setStatusTarget((p) => ({ ...p, dueReason: pr }))}
                              className={statusTarget.dueReason === pr ? 'ck-btn-primary' : 'ck-btn-secondary'}
                              style={{ fontSize: 10.5, padding: '3px 8px', borderRadius: 999 }}
                            >
                              {pr}
                            </button>
                          ))}
                        </div>
                        <input
                          className="ck-input"
                          type="text"
                          value={statusTarget.dueReason || ''}
                          onChange={(e) => setStatusTarget((p) => ({ ...p, dueReason: e.target.value }))}
                          placeholder="Reason for delivering unpaid (required)"
                        />
                      </div>
                    )}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="ck-btn-secondary" disabled={statusBusy} onClick={() => setStatusTarget(null)}>Cancel</button>
                  <button
                    type="button"
                    className="ck-btn-primary"
                    disabled={statusBusy || (needsPayGate && (!statusTarget.payOutcome || (statusTarget.payOutcome === 'still_due' && String(statusTarget.dueReason || '').trim().length < 3)))}
                    onClick={handleConfirmOrderStatus}
                  >
                    {statusBusy ? 'Updating…' : 'Update Status'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })())}

      {/* Restricted 2-Step Cancel Order Modal */}
      {cancelTarget && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !cancelBusy && setCancelTarget(null)}
        >
          <div className="ck-overlay" />
          <div className="ck-modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-danger-soft)', borderBottom: '1px solid var(--ck-danger-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-danger)' }}>
                  Step {cancelTarget.step} of 2 · Destructive Action
                </div>
                <strong style={{ fontSize: 14, color: 'var(--ck-text)' }}>
                  Cancel Order #{cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6).toUpperCase()}?
                </strong>
              </div>
              <button type="button" onClick={() => !cancelBusy && setCancelTarget(null)} className="ck-icon-btn">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              {cancelTarget.step === 1 ? (
                <>
                  <div style={{ background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-text)', borderRadius: 10, padding: '10px 12px', fontWeight: 500 }}>
                    Warning: Cancelling marks this order as <strong>cancelled</strong> everywhere, removes it from {drawerRider?.name || 'the rider'}&apos;s load immediately, and releases any linked jute bags &amp; rack slots.
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {CANCEL_REASON_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setCancelTarget((p) => ({ ...p, reason: preset }))}
                        className={cancelTarget.reason === preset ? 'ck-btn-danger' : 'ck-btn-secondary'}
                        style={{ padding: '4px 9px', fontSize: 11 }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    className="ck-input"
                    type="text"
                    value={cancelTarget.reason}
                    onChange={(e) => setCancelTarget((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Cancellation reason (min 3 characters)…"
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="ck-btn-secondary" onClick={() => setCancelTarget(null)}>Go Back</button>
                    <button
                      type="button"
                      disabled={cancelTarget.reason.trim().length < 3}
                      onClick={() => setCancelTarget((p) => ({ ...p, step: 2 }))}
                      className="ck-btn-danger"
                    >
                      Continue to Final Warning
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ background: 'var(--ck-danger-soft)', border: '1.5px solid var(--ck-danger-border)', color: 'var(--ck-text)', borderRadius: 10, padding: 12, fontWeight: 700 }}>
                    Final confirmation: permanently cancel Order #{cancelTarget.order.globalOrderNumber || cancelTarget.order.id.slice(-6).toUpperCase()}?
                    <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: 'var(--ck-danger)' }}>Reason: &ldquo;{cancelTarget.reason.trim()}&rdquo;</div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="ck-btn-secondary" disabled={cancelBusy} onClick={() => setCancelTarget((p) => ({ ...p, step: 1 }))}>Back</button>
                    <button
                      type="button"
                      disabled={cancelBusy}
                      onClick={handleConfirmCancelOrder}
                      className="ck-btn-danger"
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
      {deleteTarget && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !deleteBusy && setDeleteTarget(null)}
        >
          <div className="ck-overlay" />
          <div className="ck-modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-danger-soft)', borderBottom: '1px solid var(--ck-danger-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-danger)' }}>
                  Step {deleteTarget.step} of 2 · Permanent Deletion
                </div>
                <strong style={{ fontSize: 14, color: 'var(--ck-text)' }}>
                  Delete Order #{deleteTarget.order.globalOrderNumber || deleteTarget.order.id.slice(-6).toUpperCase()}?
                </strong>
              </div>
              <button type="button" onClick={() => !deleteBusy && setDeleteTarget(null)} className="ck-icon-btn">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              {deleteTarget.step === 1 ? (
                <>
                  <div style={{ background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-text)', borderRadius: 10, padding: '10px 12px', fontWeight: 500 }}>
                    Danger: Permanently erases this order from Firestore, updates rider counts immediately, frees any linked jute bags &amp; rack slots, and logs the record in <strong>Deletion Reports</strong>.
                  </div>
                  <input
                    className="ck-input"
                    type="text"
                    value={deleteTarget.reason}
                    onChange={(e) => setDeleteTarget((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Deletion reason (e.g., test / duplicate order, min 3 chars)…"
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="ck-btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
                    <button
                      type="button"
                      disabled={deleteTarget.reason.trim().length < 3}
                      onClick={() => setDeleteTarget((p) => ({ ...p, step: 2 }))}
                      className="ck-btn-danger"
                    >
                      Continue to Final Warning
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ background: 'var(--ck-danger-soft)', border: '1.5px solid var(--ck-danger-border)', color: 'var(--ck-text)', borderRadius: 10, padding: 12, fontWeight: 700 }}>
                    Type <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', background: 'var(--ck-surface)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', padding: '1px 6px', borderRadius: 4 }}>DELETE</span> below to permanently erase Order #{deleteTarget.order.globalOrderNumber || deleteTarget.order.id.slice(-6).toUpperCase()}.
                    <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: 'var(--ck-danger)' }}>Reason: &ldquo;{deleteTarget.reason.trim()}&rdquo;</div>
                  </div>
                  <input
                    className="ck-input"
                    type="text"
                    autoFocus
                    value={deleteTarget.confirmWord}
                    onChange={(e) => setDeleteTarget((p) => ({ ...p, confirmWord: e.target.value }))}
                    placeholder="Type DELETE to confirm"
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 800, textTransform: 'uppercase' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="ck-btn-secondary" disabled={deleteBusy} onClick={() => setDeleteTarget((p) => ({ ...p, step: 1 }))}>Back</button>
                    <button
                      type="button"
                      disabled={deleteBusy || deleteTarget.confirmWord.trim().toUpperCase() !== 'DELETE'}
                      onClick={handleConfirmDeleteOrder}
                      className="ck-btn-danger"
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

      {/* Re-Auto Assign All Modal */}
      {reAutoModalOpen && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9620 }}
          onClick={() => !reAutoBusy && setReAutoModalOpen(false)}
        >
          <div className="ck-overlay" />
          <div className="ck-modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '16px 20px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                <RefreshCw size={16} style={{ color: 'var(--ck-accent-2)' }} /> Re-Auto Assign All Orders
              </div>
              <button type="button" disabled={reAutoBusy} onClick={() => setReAutoModalOpen(false)} className="ck-icon-btn">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
                Re-runs area-based dispatch across all open pickups and deliveries while enforcing the daily rider order cap (<strong style={{ color: 'var(--ck-text)' }}>{riderDailyOrderCap}</strong>/rider).
              </p>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={reAutoResetLocks}
                  onChange={(e) => setReAutoResetLocks(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>Reset manual assignment locks (also re-balance orders that were manually assigned earlier)</span>
              </label>

              {reAutoResult && (
                <div style={{ borderRadius: 12, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', padding: 12, fontSize: 12, color: 'var(--ck-text)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}>Last Run Summary</div>
                  <div className="tabular" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                    <div><strong>{reAutoResult.reassigned ?? 0}</strong> reassigned</div>
                    <div><strong>{reAutoResult.unchanged ?? 0}</strong> unchanged</div>
                    <div><strong>{reAutoResult.queuedAtCap ?? 0}</strong> queued at cap</div>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    Cap: {reAutoResult.cap ?? riderDailyOrderCap} · Past-day overdue: {reAutoResult.pastDayOverdueCount ?? 0}
                  </div>
                  {Array.isArray(reAutoResult.overCapRiders) && reAutoResult.overCapRiders.length > 0 && (
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-warn)' }}>
                      Over-cap riders: {reAutoResult.overCapRiders.join(', ')}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={reAutoBusy} onClick={() => setReAutoModalOpen(false)}>Close</button>
                <button type="button" className="ck-btn-primary" disabled={reAutoBusy} onClick={handleConfirmReAutoAssign}>
                  {reAutoBusy ? 'Running…' : 'Run Re-Auto Assign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mass Reassign Rider Modal */}
      {massModal && (() => {
        const fromOrders = ordersByRiderId.get(massModal.fromRiderId) || [];
        return portalNode(
          <div
            className="ck-modal-wrap"
            style={{ zIndex: 9620 }}
            onClick={() => !massBusy && setMassModal(null)}
          >
            <div className="ck-overlay" />
            <div className="ck-modal-card" style={{ maxWidth: 540, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
              <div style={{ padding: '16px 20px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                  <Route size={16} style={{ color: 'var(--ck-accent-2)' }} /> Mass Reassign Rider Orders
                </div>
                <button type="button" disabled={massBusy} onClick={() => setMassModal(null)} className="ck-icon-btn">
                  <X size={16} />
                </button>
              </div>
              <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>From Rider</label>
                  <select
                    className="ck-input"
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
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Reassign Mode</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {[
                      ['auto_by_area', 'Auto-Distribute by Area'],
                      ['to_rider', 'Move to Specific Rider'],
                    ].map(([mId, mLabel]) => (
                      <button
                        key={mId}
                        type="button"
                        onClick={() => setMassMode(mId)}
                        className={massMode === mId ? 'ck-btn-primary' : 'ck-btn-secondary'}
                        style={{ padding: '9px 10px', fontSize: 12 }}
                      >
                        {mLabel}
                      </button>
                    ))}
                  </div>
                </div>

                {massMode === 'to_rider' && (
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>Target Rider</label>
                    <select className="ck-input" value={massToRiderId} onChange={(e) => setMassToRiderId(e.target.value)}>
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
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase' }}>
                        Orders to Move ({massSelectedOrderIds.length > 0 ? `${massSelectedOrderIds.length} selected` : `ALL ${fromOrders.length}`})
                      </span>
                      {massSelectedOrderIds.length > 0 && (
                        <button type="button" onClick={() => setMassSelectedOrderIds([])} style={{ border: 'none', background: 'none', color: 'var(--ck-accent-2)', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                          Select All
                        </button>
                      )}
                    </div>
                    <div style={{ maxHeight: 150, overflowY: 'auto', border: '1px solid var(--ck-border)', borderRadius: 10, padding: 8, display: 'flex', flexDirection: 'column', gap: 5, background: 'var(--ck-surface-2)' }}>
                      {fromOrders.map(({ order: o, leg, area }) => {
                        const checked = massSelectedOrderIds.includes(o.id);
                        return (
                          <label key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, color: 'var(--ck-text)', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setMassSelectedOrderIds((prev) =>
                                  checked ? prev.filter((id) => id !== o.id) : [...prev, o.id]
                                )
                              }
                            />
                            <strong className="tabular" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>#{o.globalOrderNumber || o.id.slice(-6)}</strong>
                            <span className={`ck-pill ck-pill-xs ${leg === 'delivery' ? 'ck-pill-violet' : 'ck-pill-sky'}`} style={{ textTransform: 'uppercase', fontSize: 9.5 }}>{leg}</span>
                            {area && <span style={{ color: 'var(--ck-text-dim)' }}>· {area}</span>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', fontSize: 12, fontWeight: 600, color: 'var(--ck-warn)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={massMarkUnavailable} onChange={(e) => setMassMarkUnavailable(e.target.checked)} />
                  Mark this rider Off Duty / Unavailable after moving orders
                </label>

                {massResult && (
                  <div style={{ borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', padding: 11, fontSize: 12, color: 'var(--ck-text)' }}>
                    <strong>Result:</strong> Moved {massResult.moved ?? 0} order(s) · {massResult.queuedAtCap ?? 0} queued at cap (cap {massResult.cap ?? riderDailyOrderCap}).
                  </div>
                )}

                {error && (
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-danger)', background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 8, padding: '8px 10px' }}>
                    {error}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="ck-btn-secondary" disabled={massBusy} onClick={() => setMassModal(null)}>Close</button>
                  <button type="button" className="ck-btn-primary" disabled={massBusy || fromOrders.length === 0 || (massMode === 'to_rider' && !massToRiderId)} onClick={handleConfirmMassReassign}>
                    {massBusy ? 'Moving…' : 'Confirm Mass Reassign'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {pendingConfirm && portalNode(
        <div
          className="ck-modal-wrap"
          style={{ zIndex: 9650 }}
          onClick={() => setPendingConfirm(null)}
        >
          <div className="ck-overlay" />
          <div
            className="ck-modal-card"
            style={{ maxWidth: 420 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: pendingConfirm.tone === 'amber' ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
                <AlertTriangle size={16} style={{ color: pendingConfirm.tone === 'amber' ? 'var(--ck-warn)' : 'var(--ck-accent-2)' }} />
                <span>{pendingConfirm.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="ck-icon-btn"
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: 18 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                {pendingConfirm.body}
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
                <button
                  type="button"
                  onClick={() => setPendingConfirm(null)}
                  className="ck-btn-secondary"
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
                  className="ck-btn-primary"
                  style={pendingConfirm.tone === 'amber' ? { background: 'var(--ck-warn)', color: 'var(--ck-on-warn)' } : undefined}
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
