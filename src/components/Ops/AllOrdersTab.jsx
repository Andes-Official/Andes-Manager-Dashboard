import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import {
  Search, Loader2, Bike, SlidersHorizontal, X, ChevronDown, ArrowRight, MoreHorizontal, Edit3, EyeOff, FlaskConical, LayoutGrid, Table2,
} from 'lucide-react';
import {
  fetchOlderB2cOrders,
  fetchVerificationsByIds,
  subscribeSingleB2cOrder,
  searchOrdersInDatabase,
  fetchServiceCategories,
  fetchPricesCatalog,
  cancelOrderAsManager,
  maskPhone,
} from '../../firebase';
import { ActionMenu, MetricFormulaEye, RollingNumber, StatusPill, formatStatusLabel } from '../ui';
import VoiceSearchButton from '../ui/VoiceSearchButton';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import {
  buildB2cRow,
  classifyPipelineStage,
  cleanServiceName,
  formatCompactStage,
  formatPieces,
  getPriorityMeta,
  isActivePriorityOrder,
  isRowInDateRange,
  isSubscriptionRow,
  isTestOrderLike,
  isTestRiderLike,
  isPaymentCollected,
  isWalkInOrder,
  resolveCancellationAttribution,
  stageOf,
  isOrderClosed,
  isCancelledOrder,
  LEAD_SOURCE_TYPES,
  SERVICE_GROUPS,
  resolveActiveLegAndRider,
  resolveOrderRiderDisplay,
} from '../../lib/orders';
import { classifyOrderDelay, todayIstDay } from '../../lib/delayClassification';
import {
  buildCanonicalRiderIndex,
  classifyOrderForDispatch,
  isPureStoreWalkIn,
  summarizeDispatch,
  UNASSIGNED_RIDER_KEY,
} from '../../lib/dispatchTracker';
import useDispatchData from '../../hooks/useDispatchData';
import {
  subscribeSharedRecentOrders,
  subscribeSharedRecentVerifications,
} from '../../lib/liveCollections';
import useRenderWindow from '../../hooks/useRenderWindow';
import { buildB2cSearchIndex, matchB2cRow, tokenizeQuery } from '../../lib/b2cSearch';
import { ALL_AREA_NAMES, extractOrderCoordinates, normalizeAreaKey, resolveActivatedArea } from '../../lib/puneAreas';
import { getShortcutLabels } from '../../lib/platformShortcuts';
import { fmtDay, fmtKg, EmptyState, ReasonSheet } from './shared';
import { OrderRow } from './B2CTab';
import {
  EditSheet,
  UpgradeSheet,
  EditPaymentSheet,
  RescheduleSheet,
  StatusSheet,
  AssignRiderSheet,
  EditDetailsSheet,
  DelaySheet,
  PriorityConfirmSheet,
  TestOrderConfirmSheet,
} from './OrderActionSheets';

const PAGE_SIZE = 150;
const EMPTY_RIDERS = [];

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const leadLabels = Object.fromEntries(LEAD_SOURCE_TYPES.map((l) => [l.id, l.label]));

const PRIMARY_LIFECYCLE_TABS = [
  { id: 'all', label: 'All' },
  { id: 'priority', label: 'Priority' },
  { id: 'active', label: 'Active' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'conflicts', label: 'Conflicts' },
];

const STAGE_SUB_OPTIONS = [
  { id: 'all', label: 'All Stages' },
  { id: 'placed', label: 'Placed' },
  { id: 'picked_up', label: 'Picked Up (Transit)' },
  { id: 'at_store', label: 'At Store (Processing)' },
  { id: 'ready', label: 'Order Ready' },
  { id: 'out_for_delivery', label: 'Out for Delivery' },
  { id: 'part_delivered', label: 'Part Delivered' },
  { id: 'completed', label: 'Delivered' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'conflicts', label: 'Conflicts' },
];

const CHANNEL_FILTERS = [
  ...LEAD_SOURCE_TYPES.filter((l) => l.id !== 'other'),
  { id: 'subscription', label: 'Subscription' },
  { id: 'other', label: 'Other' },
];

function timestampMsOf(order) {
  if (!order) return 0;
  const candidates = [order.createdAt, order.orderTimestamp, order.updatedAt];
  for (const c of candidates) {
    if (!c) continue;
    if (typeof c.toMillis === 'function') {
      try {
        return c.toMillis();
      } catch {
        // ignore invalid timestamp
      }
    }
    if (c instanceof Date && !Number.isNaN(c.getTime())) return c.getTime();
    if (typeof c === 'number' && Number.isFinite(c)) {
      return c < 10000000000 ? c * 1000 : c;
    }
    if (typeof c === 'string') {
      const p = Date.parse(c);
      if (!Number.isNaN(p)) return p;
    }
  }
  return 0;
}

const FMT_CREATED_IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function fmtCreatedIst(order) {
  const ms = timestampMsOf(order);
  if (!ms) return '';
  try {
    return FMT_CREATED_IST.format(new Date(ms));
  } catch {
    return '';
  }
}

function extractOrderBagTags(order, liveBagsByOrderId = null) {
  const isDone = isOrderClosed(order?.status) || isOrderClosed(order?.zoneStatus) || isCancelledOrder(order);
  if (isDone) return [];
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const raw = String(val || '').trim();
    if (!raw) return;
    const upper = raw.toUpperCase();
    if (!seen.has(upper)) {
      seen.add(upper);
      out.push(upper);
    }
  };
  if (liveBagsByOrderId instanceof Map && order?.id) {
    const live = liveBagsByOrderId.get(order.id) || [];
    if (live.length > 0) {
      live.forEach((b) => push(b?.short_code || b?.bag_code || b?.id));
      return out;
    }
    return [];
  }
  if (Array.isArray(order?.bags)) {
    order.bags.forEach((b) => push(b?.bagCode || b?.short_code || b?.bagId || b?.bag_id || (typeof b === 'string' ? b : '')));
  }
  if (Array.isArray(order?.juteBagIds)) {
    order.juteBagIds.forEach((b) => push(b));
  }
  if (Array.isArray(order?.receivedJuteBagIds)) {
    order.receivedJuteBagIds.forEach((b) => push(b));
  }
  return out;
}

function resolveRiderInfo(row, ridersById) {
  const order = row.order || {};
  const info = resolveOrderRiderDisplay(order, ridersById);
  const directoryRider = info.riderId ? ridersById.get(info.riderId) : null;
  const phone = row.riderPhone || directoryRider?.phone || '';
  return {
    riderId: info.riderId,
    name: info.name,
    label: info.label,
    pickupName: info.pickupName,
    deliveryName: info.deliveryName,
    phase: info.phase,
    phone: phone ? String(phone).trim() : '',
    isAssigned: Boolean(info.name || info.riderId),
  };
}

function summarizeLines(row) {
  if (Array.isArray(row.lines) && row.lines.length > 0) {
    return row.lines.map((l) => {
      const name = cleanServiceName(l.name || 'Laundry');
      const isKg = l.group === 'wash_fold' || l.group === 'wash_iron';
      const kg = Number(l.kg) || 0;
      const qty = Number(l.qty) || 0;
      if (isKg && kg > 0) {
        return qty > 0 ? `${name} (${kg} kg · ${formatPieces(qty)})` : `${name} (${kg} kg)`;
      }
      if (qty > 0) return `${name} × ${qty}`;
      return name;
    });
  }
  const rawSvcs = row.order?.services;
  if (Array.isArray(rawSvcs) && rawSvcs.length > 0) {
    return rawSvcs
      .map((s) => {
        if (!s || typeof s !== 'object') return null;
        const name = cleanServiceName(s.serviceName || s.service || s.name || '');
        const qty = Number(s.quantity || s.pieces || 0);
        if (!name) return null;
        return qty > 0 ? `${name} × ${qty}` : name;
      })
      .filter(Boolean);
  }
  if (rawSvcs && typeof rawSvcs === 'object') {
    return Object.entries(rawSvcs).map(([k, v]) => {
      const name = cleanServiceName(k);
      const qty = typeof v === 'number' ? v : Number(v?.quantity || v?.qty || 0);
      return qty > 0 ? `${name} × ${qty}` : name;
    });
  }
  return [];
}

function statusBucketOf(row, riderInfo) {
  const raw = String(row.orderStatus || '').toLowerCase().trim();
  const stage = stageOf(row);
  if (isOrderClosed(raw) || isCancelledOrder(row.order || {}) || stage === 'delivered' || stage === 'cancelled') {
    return 'closed';
  }
  if (
    raw.includes('ready')
    || raw.includes('out for delivery')
    || raw.includes('delivery partner')
    || raw.includes('out_for_delivery')
  ) {
    return 'delivery';
  }
  if (
    raw.includes('reached store')
    || raw.includes('reached_store')
    || raw.includes('reached laundry')
    || raw.includes('reached_laundry')
    || raw.includes('processing')
    || raw.includes('washing')
    || raw.includes('ironing')
  ) {
    return 'store';
  }
  if (
    raw.includes('picked')
    || raw.includes('out for pickup')
    || raw.includes('on the way')
    || (riderInfo?.isAssigned && stage === 'placed')
  ) {
    return 'pickup';
  }
  return 'placed';
}

function statusBadgeStyle(row, bucket) {
  const raw = String(row.orderStatus || '').toLowerCase().trim();
  if (raw.includes('cancel')) {
    return { bg: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', border: 'var(--ck-danger-border)' };
  }
  if (bucket === 'closed') {
    return { bg: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)', border: 'var(--ck-border-strong)' };
  }
  if (bucket === 'delivery') {
    return { bg: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', border: 'var(--ck-violet-border)' };
  }
  if (bucket === 'store') {
    return { bg: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: 'var(--ck-accent-border)' };
  }
  if (bucket === 'pickup') {
    return { bg: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: 'var(--ck-accent-border)' };
  }
  return { bg: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', border: 'var(--ck-warn-border)' };
}

function channelStyle(leadSource) {
  switch (leadSource) {
    case 'user_app':
      return { label: 'User App', bg: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', border: 'var(--ck-violet-border)' };
    case 'website':
      return { label: 'Website', bg: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: 'var(--ck-accent-border)' };
    case 'whatsapp':
      return { label: 'WhatsApp', bg: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: 'var(--ck-accent-border)' };
    case 'walk_in':
      return { label: 'Walk In', bg: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', border: 'var(--ck-warn-border)' };
    case 'call':
      return { label: 'Phone Call', bg: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)', border: 'var(--ck-border-strong)' };
    default:
      return { label: 'Other', bg: 'var(--ck-surface-2)', color: 'var(--ck-text-muted)', border: 'var(--ck-border)' };
  }
}

function getPaymentPill(row) {
  const isCanc = row?.status === 'cancelled' || isCancelledOrder(row?.order || {});
  if (isCanc) {
    return {
      tone: 'danger',
      label: row?.payment?.isPaid && Number(row?.payment?.amount || 0) > 0 ? 'Cancelled · Paid' : 'Cancelled',
    };
  }
  if (row?.weightPending) {
    return { tone: 'warn', label: 'Weight pending' };
  }
  const isSub = isSubscriptionRow(row);
  const amt = Math.round(Number(row?.payment?.amount ?? 0));
  if (isSub && amt <= 0) {
    return { tone: 'violet', label: 'Plan Covered' };
  }
  if (row?.partialMeta?.hasExplicitSplitDue && row.partialMeta.amountDue > 0) {
    return { tone: 'warn', label: row.partialMeta.moneySplitLabel };
  }
  const statusRaw = String(row?.payment?.status || '').toLowerCase();
  const methodLabel = row?.payment?.methodLabel || 'UPI';
  if (statusRaw === 'failed') {
    return { tone: 'danger', label: 'Payment Failed' };
  }
  if (row?.payment?.isPaid || statusRaw === 'paid') {
    if (amt <= 0) return { tone: 'ok', label: '₹0 Covered' };
    return { tone: 'ok', label: `${methodLabel} Paid` };
  }
  if (amt <= 0) return { tone: 'neutral', label: '₹0' };
  return { tone: 'warn', label: `${methodLabel} Due ₹${amt.toLocaleString('en-IN')}` };
}

export default function AllOrdersTab({
  focusId = null,
  initialIntent = null,
  onManageBags,
  onOpenGlobalSearch,
  onOpenOrderEditor,
  onOpenDispatch,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
}) {
  const {
    openCustomer,
    openOrderDetails,
    openOrderEditor: navOpenOrderEditor,
    openBag,
    openRider,
    openDispatch: navOpenDispatch,
  } = useOpsNavigation();
  const triggerOrderEditor = (id) => {
    if (onOpenOrderEditor) onOpenOrderEditor(id);
    else navOpenOrderEditor(id);
  };
  const triggerDispatch = (bucket, riderId) => {
    if (onOpenDispatch) onOpenDispatch(bucket, riderId);
    else navOpenDispatch(bucket, riderId);
  };
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const istToday = todayIstDay();
  const dispatchFeed = useDispatchData({ referenceDay: istToday, enabled: true, includeVerifications: false });
  const [recentOrders, setRecentOrders] = useState([]);
  const [olderOrders, setOlderOrders] = useState([]);
  const [dbExtraOrders, setDbExtraOrders] = useState([]);
  const [liveVerifications, setLiveVerifications] = useState({});
  const [extraVerifications, setExtraVerifications] = useState({});
  const [recentLastDoc, setRecentLastDoc] = useState(null);
  const [olderCursor, setOlderCursor] = useState(null);
  const [recentHasMore, setRecentHasMore] = useState(false);
  const [olderHasMore, setOlderHasMore] = useState(null);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [categoriesMap, setCategoriesMap] = useState({});
  const [pricesCatalog, setPricesCatalog] = useState({});
  const riders = dispatchFeed.riders || EMPTY_RIDERS;

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusTab, setStatusTab] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [riderFilter, setRiderFilter] = useState('all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [scheduleFilter, setScheduleFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  const [datePreset, setDatePreset] = useState('all'); // 'all' | 'today' | 'yesterday' | 'week' | 'month'
  const [planFilter, setPlanFilter] = useState('all'); // 'all' | 'subscription' | 'pass'
  const [paymentFilter, setPaymentFilter] = useState('all'); // 'all' | 'collected' | 'unpaid'
  const [hideCancelled, setHideCancelled] = useState(true);
  const [hideTestOrders, setHideTestOrders] = useState(true);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [viewMode, setViewMode] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 960 ? 'cards' : 'table'));
  const [openMenuRowId, setOpenMenuRowId] = useState(null);
  const menuAnchorRefs = useRef({});
  const arrivalTimersRef = useRef([]);
  const [groupByRider, setGroupByRider] = useState(false);
  const [dbLookup, setDbLookup] = useState({ loading: false, query: '', error: '', count: 0 });
  const dbLookupSeqRef = useRef(0);

  const [newArrivalIds, setNewArrivalIds] = useState(() => new Set());
  const seenIdsRef = useRef(null);
  const fetchedVerIdsRef = useRef(new Set());

  // Selected order controls modal + live single-order watcher
  const [prevFocusId, setPrevFocusId] = useState(focusId);
  const [selectedOrderId, setSelectedOrderId] = useState(focusId || null);
  if (focusId !== prevFocusId) {
    setPrevFocusId(focusId);
    if (focusId) setSelectedOrderId(focusId);
  }
  const [selectedLiveOrder, setSelectedLiveOrder] = useState({ orderId: null, data: null });
  const [selectedLiveVer, setSelectedLiveVer] = useState({ orderId: null, data: undefined });

  // Action sheets shared with B2CTab
  const [editing, setEditing] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const [upgrading, setUpgrading] = useState(null);
  const [rescheduling, setRescheduling] = useState(null);
  const [delaying, setDelaying] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [editingDetails, setEditingDetails] = useState(null);
  const [changingStatus, setChangingStatus] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [togglingPriority, setTogglingPriority] = useState(null);
  const [togglingTest, setTogglingTest] = useState(null);
  const [lastEditedId, setLastEditedId] = useState(null);

  useEffect(() => {
    if (initialIntent?.tab) {
      setStatusTab(initialIntent.tab);
      setScheduleFilter('all');
      setDatePreset('all');
      setDateFilter('');
    }
  }, [initialIntent?.nonce, initialIntent?.tab]);

  useEffect(() => {
    fetchServiceCategories()
      .then((c) => setCategoriesMap(c || {}))
      .catch((err) => console.error('fetchServiceCategories error:', err));
    fetchPricesCatalog()
      .then((p) => setPricesCatalog(p || {}))
      .catch((err) => console.error('fetchPricesCatalog error:', err));
  }, []);

  useEffect(() => {
    const unsubOrders = subscribeSharedRecentOrders(
      PAGE_SIZE,
      ({ orders, lastDoc, hasMore: more }) => {
        if (seenIdsRef.current === null) {
          seenIdsRef.current = new Set(orders.map((o) => o.id));
        } else {
          const fresh = [];
          orders.forEach((o) => {
            if (!seenIdsRef.current.has(o.id)) {
              seenIdsRef.current.add(o.id);
              fresh.push(o.id);
            }
          });
          if (fresh.length > 0) {
            setNewArrivalIds((prev) => {
              const next = new Set(prev);
              fresh.forEach((id) => next.add(id));
              return next;
            });
            const tid = window.setTimeout(() => {
              setNewArrivalIds((prev) => {
                const next = new Set(prev);
                fresh.forEach((id) => next.delete(id));
                return next;
              });
            }, 90000);
            arrivalTimersRef.current.push(tid);
          }
        }
        setRecentOrders(orders);
        setRecentLastDoc(lastDoc);
        setRecentHasMore(Boolean(more));
        setLoadingInitial(false);
      },
      (err) => {
        console.error('AllOrders subscribeRecentB2cOrders error:', err);
        setLoadError(err?.message || 'Could not load live orders.');
        setLoadingInitial(false);
      },
    );

    const unsubVers = subscribeSharedRecentVerifications(
      250,
      (vMap) => setLiveVerifications(vMap || {}),
      (err) => console.error('AllOrders subscribeRecentVerifications error:', err),
    );

    return () => {
      try { unsubOrders?.(); } catch { /* ignore */ }
      try { unsubVers?.(); } catch { /* ignore */ }
      arrivalTimersRef.current.forEach((tid) => window.clearTimeout(tid));
      arrivalTimersRef.current = [];
    };
  }, []);

  // Live listener for whichever order's Controls modal is open (guarantees instant updates on old orders too)
  useEffect(() => {
    if (!selectedOrderId) return undefined;
    const targetId = selectedOrderId;
    return subscribeSingleB2cOrder(targetId, {
      onOrder: (ord) => setSelectedLiveOrder({ orderId: targetId, data: ord }),
      onVerification: (ver) => setSelectedLiveVer({ orderId: targetId, data: ver }),
      onError: (err) => console.error('subscribeSingleB2cOrder error:', err),
    });
  }, [selectedOrderId]);

  // Hydrate missing verifications for older/historical loaded orders
  useEffect(() => {
    const missing = [];
    [...recentOrders, ...olderOrders, ...dbExtraOrders].forEach((o) => {
      if (
        o?.id
        && liveVerifications[o.id] === undefined
        && extraVerifications[o.id] === undefined
        && !fetchedVerIdsRef.current.has(o.id)
      ) {
        fetchedVerIdsRef.current.add(o.id);
        missing.push(o.id);
      }
    });
    if (!missing.length) return;
    fetchVerificationsByIds(missing)
      .then((fetched) => {
        if (fetched && Object.keys(fetched).length > 0) {
          setExtraVerifications((prev) => ({ ...prev, ...fetched }));
        }
      })
      .catch((err) => console.error('fetchVerificationsByIds error:', err));
  }, [recentOrders, olderOrders, dbExtraOrders, liveVerifications, extraVerifications]);

  const ridersById = useMemo(() => {
    const m = new Map();
    riders.forEach((r) => {
      if (r.id) m.set(String(r.id), r);
      if (r.riderId) m.set(String(r.riderId), r);
      if (r.uid) m.set(String(r.uid), r);
    });
    return m;
  }, [riders]);

  const dispatchRiderIndex = useMemo(() => buildCanonicalRiderIndex(riders), [riders]);

  // Share one classifyOrderForDispatch pass across dispatchKpis and enrichedRows.
  const dispatchByOrderId = useMemo(() => {
    const map = new Map();
    for (const o of dispatchFeed.orders) {
      if (!o?.id) continue;
      const c = classifyOrderForDispatch(o, {
        referenceDay: istToday,
        riderIndex: dispatchRiderIndex,
        liveBagsByOrderId: dispatchFeed.liveBagsByOrderId,
      });
      if (c) map.set(o.id, c);
    }
    return map;
  }, [dispatchFeed.orders, dispatchRiderIndex, dispatchFeed.liveBagsByOrderId, istToday]);

  const dispatchKpis = useMemo(() => {
    const classified = [...dispatchByOrderId.values()];
    let rf = 'all';
    if (riderFilter === 'unassigned') rf = UNASSIGNED_RIDER_KEY;
    else if (riderFilter !== 'all') {
      const hit = dispatchRiderIndex.byName.get(String(riderFilter).toLowerCase().trim());
      rf = hit ? hit.id : '__nomatch__';
    }
    return summarizeDispatch(classified, {
      riders,
      riderFilter: rf,
      areaFilter,
      search: '',
      includeDoneToday: true,
    }).counts;
  }, [dispatchByOrderId, dispatchRiderIndex, riders, riderFilter, areaFilter]);

  const activeLiveOrder = selectedOrderId && selectedLiveOrder.orderId === selectedOrderId
    ? selectedLiveOrder.data
    : null;
  const activeLiveVer = selectedOrderId && selectedLiveVer.orderId === selectedOrderId
    ? selectedLiveVer.data
    : undefined;

  const mergedVerifications = useMemo(() => {
    const base = { ...extraVerifications, ...liveVerifications };
    if (selectedOrderId && activeLiveVer !== undefined) {
      if (activeLiveVer) base[selectedOrderId] = activeLiveVer;
    }
    return base;
  }, [extraVerifications, liveVerifications, selectedOrderId, activeLiveVer]);

  const mergedOrders = useMemo(() => {
    const byId = new Map();
    // Base layer: live dispatch feed guarantees every active/delayed/scheduled order is present immediately
    (dispatchFeed.orders || []).forEach((o) => { if (o?.id) byId.set(o.id, o); });
    // Oldest/extra layers, then live recent snapshot overrides, open single-order snapshot wins
    dbExtraOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    olderOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    recentOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    if (activeLiveOrder?.id) byId.set(activeLiveOrder.id, activeLiveOrder);
    return [...byId.values()].sort((a, b) => {
      const diff = timestampMsOf(b) - timestampMsOf(a);
      if (diff !== 0) return diff;
      return String(b.id).localeCompare(String(a.id));
    });
  }, [dispatchFeed.orders, dbExtraOrders, olderOrders, recentOrders, activeLiveOrder]);

  const enrichedRows = useMemo(
    () => mergedOrders.map((order) => {
      const row = buildB2cRow(order, mergedVerifications[order.id], categoriesMap);
      const riderInfo = resolveRiderInfo(row, ridersById);
      const bucket = statusBucketOf(row, riderInfo);
      const lineSummaries = summarizeLines(row);
      const bagTags = extractOrderBagTags(order, dispatchFeed.liveBagsByOrderId);
      const rawAddr = String(
        row.address ||
        order?.location?.userEnteredAddress ||
        order?.location?.address ||
        (typeof order?.deliveryAddress === 'string' ? order.deliveryAddress : order?.deliveryAddress?.address || order?.deliveryAddress?.addressLine) ||
        order?.address ||
        order?.formattedAddress ||
        order?.pickupAddress ||
        order?.customerAddress ||
        ''
      ).trim();
      const coords = extractOrderCoordinates(order, null);
      const area =
        resolveActivatedArea({
          areaKey: order.areaKey || order.areaZone || order.area || '',
          text: rawAddr,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
        }) || String(order.areaZone || order.area || order.society || '').trim();
      return {
        ...row,
        address: rawAddr,
        riderName: riderInfo.name || row.riderName,
        pickupRider: riderInfo.name || row.pickupRider,
        riderPhone: riderInfo.phone || row.riderPhone,
        _riderInfo: riderInfo,
        _bucket: bucket,
        _lineSummaries: lineSummaries,
        _bagTags: bagTags,
        _area: area,
        _delayInfo: classifyOrderDelay(order, { referenceDay: istToday }),
        _dispatch: dispatchByOrderId.get(order.id) || classifyOrderForDispatch(order, {
          referenceDay: istToday,
          riderIndex: dispatchRiderIndex,
          liveBagsByOrderId: dispatchFeed.liveBagsByOrderId,
        }),
        _isReady: String(row.orderStatus || '').toLowerCase().includes('ready for delivery'),
        _hasPass: Boolean(order.passApplied || order.andesPassApplied || order.passPlanId),
        _createdLabel: fmtCreatedIst(order),
      };
    }),
    [mergedOrders, mergedVerifications, categoriesMap, ridersById, dispatchByOrderId, dispatchRiderIndex, dispatchFeed.liveBagsByOrderId, istToday],
  );

  // Rider options for dropdown filter
  const riderFilterOptions = useMemo(() => {
    const map = new Map();
    riders.forEach((r) => {
      if (r.name && !isTestRiderLike(r)) map.set(r.name, r.name);
    });
    enrichedRows.forEach((r) => {
      const nm = r._riderInfo?.name;
      if (nm && !isTestRiderLike({ name: nm })) map.set(nm, nm);
    });
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }, [riders, enrichedRows]);

  const searchIndex = useMemo(
    () => buildB2cSearchIndex(enrichedRows, { fmtDay, groupLabel, leadLabels, stageOf, isSubscriptionRow }),
    [enrichedRows],
  );

  const searchTokens = useMemo(() => tokenizeQuery(deferredSearch), [deferredSearch]);
  const isSearching = searchTokens.length > 0;
  const trimmedSearch = deferredSearch.trim();
  const shouldAutoSearchDb = useMemo(() => {
    const clean = trimmedSearch.replace(/^#/, '');
    if (!clean) return false;
    return clean.length >= 2 || /^\d+$/.test(clean);
  }, [trimmedSearch]);

  useEffect(() => {
    if (!shouldAutoSearchDb) {
      dbLookupSeqRef.current += 1;
      setDbLookup((prev) => (prev.loading || prev.query || prev.error || prev.count ? { loading: false, query: '', error: '', count: 0 } : prev));
      return undefined;
    }
    const seq = ++dbLookupSeqRef.current;
    const timer = window.setTimeout(async () => {
      setDbLookup({ loading: true, query: trimmedSearch, error: '', count: 0 });
      try {
        const { orders, verifications } = await searchOrdersInDatabase(trimmedSearch);
        if (seq !== dbLookupSeqRef.current) return;
        if (orders.length > 0) {
          setDbExtraOrders((prev) => {
            const byId = new Map(prev.map((o) => [o.id, o]));
            orders.forEach((o) => byId.set(o.id, o));
            return [...byId.values()];
          });
        }
        if (verifications && Object.keys(verifications).length > 0) {
          setExtraVerifications((prev) => ({ ...prev, ...verifications }));
        }
        setDbLookup({ loading: false, query: trimmedSearch, error: '', count: orders.length });
      } catch (err) {
        if (seq !== dbLookupSeqRef.current) return;
        setDbLookup({ loading: false, query: trimmedSearch, error: err?.message || 'Database search failed.', count: 0 });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [shouldAutoSearchDb, trimmedSearch]);

  const activeCursor = olderCursor || recentLastDoc;
  const hasMore = olderHasMore !== null ? olderHasMore : recentHasMore;

  const handleLoadOlder = async () => {
    if (!activeCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const { orders, lastDoc, hasMore: more } = await fetchOlderB2cOrders(activeCursor, PAGE_SIZE);
      if (orders.length > 0) {
        setOlderOrders((prev) => {
          const byId = new Map(prev.map((o) => [o.id, o]));
          orders.forEach((o) => byId.set(o.id, o));
          return [...byId.values()];
        });
      }
      setOlderCursor(lastDoc);
      setOlderHasMore(Boolean(more));
    } catch (err) {
      console.error('fetchOlderB2cOrders error:', err);
      setLoadError(err?.message || 'Failed to load older orders.');
    } finally {
      setLoadingMore(false);
    }
  };

  const activeDateRange = useMemo(() => {
    if (dateFilter) return { from: dateFilter, to: dateFilter };
    if (datePreset === 'all') return null;
    const shift = (d, delta) => {
      const ms = Date.parse(`${d}T12:00:00+05:30`);
      return new Date(ms + delta * 86400e3 + 5.5 * 3600e3).toISOString().slice(0, 10);
    };
    if (datePreset === 'today') return { from: istToday, to: istToday };
    if (datePreset === 'yesterday') {
      const y = shift(istToday, -1);
      return { from: y, to: y };
    }
    if (datePreset === 'week') return { from: shift(istToday, -6), to: istToday };
    if (datePreset === 'month') return { from: `${istToday.slice(0, 8)}01`, to: istToday };
    return null;
  }, [dateFilter, datePreset, istToday]);

  const statusCounts = useMemo(() => {
    const c = {
      all: 0,
      active: 0,
      overdue: 0,
      placed: 0,
      picked_up: 0,
      at_store: 0,
      ready: 0,
      out_for_delivery: 0,
      unassigned: 0,
      priority: 0,
      completed: 0,
      cancelled: 0,
      conflicts: 0,
    };
    enrichedRows.forEach((r) => {
      if (hideTestOrders && isTestOrderLike(r)) return;
      if (activeDateRange && !isRowInDateRange(r, activeDateRange)) return;
      const isCanc = isCancelledOrder(r.order || {}) || /cancel/i.test(String(r.orderStatus || ''));
      if (r.order?.conflictFlag) c.conflicts += 1;
      if (isCanc) {
        c.cancelled += 1;
        return;
      }
      c.all += 1;
      const pStage = classifyPipelineStage(r);
      if (pStage === 'delivered' || r._bucket === 'closed') {
        c.completed += 1;
      } else {
        c.active += 1;
        if (isActivePriorityOrder(r)) c.priority += 1;
        if (r._delayInfo?.isOperationalDelay) c.overdue += 1;
        const activeLeg = resolveActiveLegAndRider(r.order || {});
        if (activeLeg.leg && !activeLeg.riderId) c.unassigned += 1;
        if (pStage && c[pStage] !== undefined) c[pStage] += 1;
      }
    });
    return c;
  }, [enrichedRows, hideTestOrders, activeDateRange]);

  const filteredRows = useMemo(() => {
    let base = enrichedRows;
    if (isSearching) {
      const scored = [];
      for (let i = 0; i < enrichedRows.length; i += 1) {
        const r = enrichedRows[i];
        const m = matchB2cRow(searchIndex.get(r.id), searchTokens);
        const riderHit = r._riderInfo?.name && searchTokens.every((t) => r._riderInfo.name.toLowerCase().includes(t));
        const bagHit = r._bagTags.some((b) => searchTokens.every((t) => b.toLowerCase().includes(t)));
        const areaHit = r._area && searchTokens.every((t) => r._area.toLowerCase().includes(t));
        if (m || riderHit || bagHit || areaHit) {
          scored.push({ row: r, score: m ? m.score : 85, idx: i });
        }
      }
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
      base = scored.map((x) => x.row);
    }

    return base.filter((r) => {
      const isCanc = isCancelledOrder(r.order || {}) || /cancel/i.test(String(r.orderStatus || ''));
      const pStage = classifyPipelineStage(r);
      if (statusTab === 'cancelled') {
        if (!isCanc) return false;
      } else if (statusTab === 'completed') {
        if (isCanc || (pStage !== 'delivered' && r._bucket !== 'closed')) return false;
      } else if (statusTab === 'conflicts') {
        if (!r.order?.conflictFlag) return false;
        if (hideCancelled && isCanc) return false;
      } else if (statusTab === 'active') {
        if (isCanc || pStage === 'delivered' || r._bucket === 'closed') return false;
      } else if (statusTab === 'priority') {
        if (!isActivePriorityOrder(r)) return false;
      } else if (statusTab === 'overdue') {
        if (isCanc || pStage === 'delivered' || r._bucket === 'closed' || !r._delayInfo?.isOperationalDelay) return false;
      } else if (statusTab === 'part_delivered') {
        if (isCanc || !(r.hadPartialDeliveries || r.order?.partialDeliveries?.length > 0)) return false;
      } else if (['placed', 'picked_up', 'at_store', 'ready', 'out_for_delivery'].includes(statusTab)) {
        if (isCanc || pStage !== statusTab) return false;
      } else if (statusTab === 'unassigned') {
        const activeLeg = resolveActiveLegAndRider(r.order || {});
        if (isCanc || pStage === 'delivered' || r._bucket === 'closed' || !activeLeg.leg || activeLeg.riderId) return false;
      } else if (statusTab !== 'all') {
        if (isCanc || r._bucket !== statusTab) return false;
      } else if (hideCancelled && isCanc) {
        return false;
      }

      if (categoryFilter !== 'all') {
        const hitCat = (r.lines || []).some((l) => l.group === categoryFilter);
        if (!hitCat) return false;
      }
      if (activeDateRange && !isRowInDateRange(r, activeDateRange)) return false;
      if (scheduleFilter !== 'all') {
        const d = r._dispatch;
        if (!d) return false;
        if (scheduleFilter === 'pickup_today' && d.pickupBucket !== 'pickup_today_pending' && d.pickupBucket !== 'pickup_today_done') return false;
        if (scheduleFilter === 'delivery_today' && d.deliveryBucket !== 'delivery_today_pending' && d.deliveryBucket !== 'delivery_today_done') return false;
        if (scheduleFilter === 'pickup_delayed' && d.pickupBucket !== 'pickup_delayed') return false;
        if (scheduleFilter === 'delivery_delayed' && d.deliveryBucket !== 'delivery_delayed') return false;
        if (scheduleFilter === 'delivery_in_store_delayed' && d.deliveryBucket !== 'delivery_in_store_delayed') return false;
        if (scheduleFilter === 'delivery_delayed_all' && d.deliveryBucket !== 'delivery_delayed' && d.deliveryBucket !== 'delivery_in_store_delayed') return false;
        if (scheduleFilter === 'pickup_future' && d.pickupBucket !== 'pickup_future') return false;
        if (scheduleFilter === 'delivery_future' && d.deliveryBucket !== 'delivery_future' && d.deliveryBucket !== 'delivery_future_in_store') return false;
      }
      if (planFilter === 'subscription' && !isSubscriptionRow(r)) return false;
      if (planFilter === 'pass' && !r._hasPass) return false;
      if (paymentFilter === 'collected' && !isPaymentCollected(r)) return false;
      if (paymentFilter === 'part_paid' && !(r.amountDue > 0 && (r.isPartPaid || r.amountPaid > 0))) return false;
      if (paymentFilter === 'unpaid') {
        if (isCanc || r.weightPending || isPaymentCollected(r)) return false;
        const isPlanCov = isSubscriptionRow(r) && Number(r.payment?.amount ?? 0) <= 0;
        const dueAmt = r.partialMeta?.hasExplicitSplitDue ? Number(r.partialMeta.amountDue || 0) : Number(r.payment?.amount || 0);
        if (isPlanCov || dueAmt <= 0) return false;
      }
      if (hideTestOrders && isTestOrderLike(r)) return false;

      if (channelFilter === 'subscription') {
        if (!isSubscriptionRow(r)) return false;
      } else if (channelFilter === 'walk_in') {
        if (!isWalkInOrder(r.order || r)) return false;
      } else if (channelFilter !== 'all') {
        if ((r.leadSource || 'other') !== channelFilter) return false;
      }

      if (riderFilter === 'unassigned') {
        if (isPureStoreWalkIn(r.order || r)) return false;
        if (scheduleFilter === 'pickup_today' || scheduleFilter === 'pickup_delayed' || scheduleFilter === 'pickup_future') {
          if (r._dispatch?.pickupRiderAssigned) return false;
        } else if (
          scheduleFilter === 'delivery_today'
          || scheduleFilter === 'delivery_delayed'
          || scheduleFilter === 'delivery_in_store_delayed'
          || scheduleFilter === 'delivery_delayed_all'
          || scheduleFilter === 'delivery_future'
        ) {
          if (r._dispatch?.deliveryRiderAssigned || r._dispatch?.isInStoreUnassignedDelivery) return false;
        } else {
          const activeLeg = resolveActiveLegAndRider(r.order || r);
          if (!activeLeg.leg || activeLeg.riderId) return false;
        }
        if (statusTab !== 'cancelled' && isCanc) return false;
        if (statusTab !== 'completed' && r._bucket === 'closed') return false;
      } else if (riderFilter !== 'all') {
        const isPickupSched = scheduleFilter === 'pickup_today' || scheduleFilter === 'pickup_delayed' || scheduleFilter === 'pickup_future';
        const isDeliverySched = scheduleFilter === 'delivery_today' || scheduleFilter === 'delivery_delayed' || scheduleFilter === 'delivery_future';
        if (isPickupSched) {
          if ((r._dispatch?.pickupRiderName || '') !== riderFilter) return false;
        } else if (isDeliverySched) {
          if ((r._dispatch?.deliveryRiderName || '') !== riderFilter) return false;
        } else if ((r._riderInfo?.name || '') !== riderFilter && (r._dispatch?.pickupRiderName || '') !== riderFilter && (r._dispatch?.deliveryRiderName || '') !== riderFilter) {
          return false;
        }
      }

      if (areaFilter === 'no_area') {
        if (r._area) return false;
      } else if (areaFilter !== 'all') {
        if (normalizeAreaKey(r._area) !== normalizeAreaKey(areaFilter)) return false;
      }

      return true;
    });
  }, [enrichedRows, isSearching, searchIndex, searchTokens, statusTab, channelFilter, riderFilter, areaFilter, categoryFilter, scheduleFilter, activeDateRange, planFilter, paymentFilter, hideCancelled, hideTestOrders]);

  const groupedByRider = useMemo(() => {
    if (!groupByRider) return [];
    const groups = new Map();
    for (const r of filteredRows) {
      const key = r._riderInfo?.name || 'Unassigned';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    return [...groups.entries()].sort((a, b) => {
      if (a[0] === 'Unassigned') return 1;
      if (b[0] === 'Unassigned') return -1;
      return b[1].length - a[1].length || a[0].localeCompare(b[0]);
    });
  }, [groupByRider, filteredRows]);

  const flatWin = useRenderWindow(filteredRows, {
    initialCount: 60,
    step: 60,
    resetKey: `${statusTab}|${channelFilter}|${riderFilter}|${areaFilter}|${categoryFilter}|${scheduleFilter}|${dateFilter}|${datePreset}|${planFilter}|${paymentFilter}|${hideCancelled}|${hideTestOrders}|${deferredSearch}|${groupByRider}`,
  });

  const selectedRow = useMemo(
    () => (selectedOrderId ? enrichedRows.find((r) => r.id === selectedOrderId) || null : null),
    [selectedOrderId, enrichedRows],
  );

  const activeExtraFilterCount = useMemo(() => (
    (channelFilter !== 'all' ? 1 : 0)
    + (planFilter !== 'all' ? 1 : 0)
    + (paymentFilter !== 'all' ? 1 : 0)
    + (riderFilter !== 'all' ? 1 : 0)
    + (areaFilter !== 'all' ? 1 : 0)
    + (categoryFilter !== 'all' ? 1 : 0)
    + (scheduleFilter !== 'all' ? 1 : 0)
    + (dateFilter ? 1 : 0)
    + (!hideTestOrders ? 1 : 0)
    + (!hideCancelled ? 1 : 0)
    + (groupByRider ? 1 : 0)
  ), [channelFilter, planFilter, paymentFilter, riderFilter, areaFilter, categoryFilter, scheduleFilter, dateFilter, hideTestOrders, hideCancelled, groupByRider]);

  const resetExtraFilters = () => {
    setChannelFilter('all');
    setPlanFilter('all');
    setPaymentFilter('all');
    setRiderFilter('all');
    setAreaFilter('all');
    setCategoryFilter('all');
    setScheduleFilter('all');
    setDateFilter('');
    setHideTestOrders(true);
    setHideCancelled(true);
    setGroupByRider(false);
  };

  const activeFilterPills = useMemo(() => {
    const pills = [];
    if (['placed', 'picked_up', 'at_store', 'ready', 'out_for_delivery', 'part_delivered'].includes(statusTab)) {
      const lbl = STAGE_SUB_OPTIONS.find((s) => s.id === statusTab)?.label || statusTab;
      pills.push({ id: 'stage', label: `Stage: ${lbl}`, onClear: () => setStatusTab('all') });
    }
    if (scheduleFilter !== 'all') {
      const schedLabels = {
        pickup_today: 'Pickups Today',
        delivery_today: 'Deliveries Today',
        pickup_delayed: 'Pickups Delayed',
        delivery_delayed: 'Deliveries Delayed (Delivery leg)',
        delivery_in_store_delayed: 'In Store Delayed',
        delivery_delayed_all: 'All Overdue Deliveries',
        pickup_future: 'Upcoming Pickups',
        delivery_future: 'Upcoming Deliveries',
      };
      pills.push({ id: 'sched', label: schedLabels[scheduleFilter] || scheduleFilter, onClear: () => setScheduleFilter('all') });
    }
    if (channelFilter !== 'all') {
      const lbl = CHANNEL_FILTERS.find((c) => c.id === channelFilter)?.label || channelFilter;
      pills.push({ id: 'channel', label: `Source: ${lbl}`, onClear: () => setChannelFilter('all') });
    }
    if (planFilter !== 'all') {
      pills.push({ id: 'plan', label: planFilter === 'pass' ? 'Andes Pass' : 'Monthly Plan', onClear: () => setPlanFilter('all') });
    }
    if (paymentFilter !== 'all') {
      const pLbl = paymentFilter === 'collected' ? 'Payment: Collected' : paymentFilter === 'part_paid' ? 'Payment: Part Paid' : 'Payment: Not Collected';
      pills.push({ id: 'payment', label: pLbl, onClear: () => setPaymentFilter('all') });
    }
    if (riderFilter !== 'all') {
      pills.push({ id: 'rider', label: `Rider: ${riderFilter === 'unassigned' ? 'Unassigned' : riderFilter}`, onClear: () => setRiderFilter('all') });
    }
    if (areaFilter !== 'all') {
      pills.push({ id: 'area', label: `Area: ${areaFilter === 'no_area' ? 'Unknown' : areaFilter}`, onClear: () => setAreaFilter('all') });
    }
    if (categoryFilter !== 'all') {
      const catLabels = { wash_fold: 'Wash & Fold', wash_iron: 'Wash & Iron', dry_clean: 'Dry Clean', iron: 'Iron Only', shoes: 'Shoes & Bags' };
      pills.push({ id: 'cat', label: catLabels[categoryFilter] || categoryFilter, onClear: () => setCategoryFilter('all') });
    }
    if (dateFilter) {
      pills.push({ id: 'date', label: `Date: ${fmtDay(dateFilter)}`, onClear: () => setDateFilter('') });
    }
    if (groupByRider) {
      pills.push({ id: 'group', label: 'Grouped by Rider', onClear: () => setGroupByRider(false) });
    }
    if (!hideTestOrders) {
      pills.push({ id: 'tests', label: 'Test Orders Shown', onClear: () => setHideTestOrders(true) });
    }
    if (!hideCancelled) {
      pills.push({ id: 'canc', label: 'Cancelled Included', onClear: () => setHideCancelled(true) });
    }
    return pills;
  }, [statusTab, scheduleFilter, channelFilter, planFilter, paymentFilter, riderFilter, areaFilter, categoryFilter, dateFilter, groupByRider, hideTestOrders, hideCancelled]);

  const hasChildOverlayOpen = Boolean(
    editing
      || editingPayment
      || upgrading
      || rescheduling
      || delaying
      || assigning
      || editingDetails
      || changingStatus
      || togglingTest
      || cancelling,
  );

  const liveModalRow = (targetId) => enrichedRows.find((r) => r.id === targetId) || null;
  const liveEditing = editing && liveModalRow(editing.id);
  const liveEditingPayment = editingPayment && liveModalRow(editingPayment.id);

  return (
    <div style={{ color: 'var(--ck-text)' }}>
      {/* Flat Hairline 6-Column Today & Schedule Scoreboard Strip */}
      <div
        className="ck-bento"
        style={{
          marginBottom: 12,
          padding: 0,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-surface)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="ck-dot ck-dot-blue" />
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              Today &amp; Schedule{riderFilter !== 'all' ? ` · ${riderFilter === 'unassigned' ? 'Unassigned' : riderFilter}` : ''}
            </span>
            <MetricFormulaEye
              title="Today & Schedule Buckets"
              formula="Pickups use pickupDay · Deliveries use dropDay (IST)"
              algorithm="Pure store walk-ins never enter rider pickup/delivery buckets. Type /all or press Ctrl/Cmd+K for global database search."
              source="dispatchTracker.js"
            />
            <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
              {loadingInitial ? 'Loading orders…' : `${statusCounts.all} orders${hideTestOrders ? ' (tests hidden)' : ''} · ${statusCounts.active} active · ${statusCounts.unassigned} unassigned`}
            </span>
          </div>
          {(onOpenDispatch || navOpenDispatch) && (
            <button
              type="button"
              className="ck-link-btn"
              style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
              onClick={() => triggerDispatch(scheduleFilter !== 'all' ? scheduleFilter : 'pickup_today', riderFilter === 'unassigned' ? UNASSIGNED_RIDER_KEY : (dispatchRiderIndex.byName.get(String(riderFilter).toLowerCase().trim())?.id || 'all'))}
            >
              Per-rider dispatch <ArrowRight size={12} />
            </button>
          )}
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(148px, 1fr))',
            gap: 1,
            background: 'var(--ck-border)',
          }}
        >
          {[
            { id: 'pickup_today', label: 'Pickups Today', val: dispatchKpis.pickupTodayTotal, sub: `${dispatchKpis.pickupTodayPending} left · ${dispatchKpis.pickupTodayDone} done`, color: 'var(--ck-text)', dot: 'ck-dot-blue' },
            { id: 'delivery_today', label: 'Deliveries Today', val: dispatchKpis.deliveryTodayRiderTotal, sub: `${dispatchKpis.deliveryTodayPending} left · ${dispatchKpis.deliveryTodayDone} done`, color: 'var(--ck-text)', dot: 'ck-dot-blue' },
            { id: 'pickup_delayed', label: 'Pickups Delayed', val: dispatchKpis.pickupDelayed, sub: 'Overdue pickups', color: dispatchKpis.pickupDelayed > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)', dot: dispatchKpis.pickupDelayed > 0 ? 'ck-dot-rose' : 'ck-dot-neutral' },
            { id: 'delivery_in_store_delayed', label: 'Processing Delayed', val: dispatchKpis.processingDelayed, sub: 'Overdue in store', color: dispatchKpis.processingDelayed > 0 ? 'var(--ck-warn)' : 'var(--ck-text-dim)', dot: dispatchKpis.processingDelayed > 0 ? 'ck-dot-amber' : 'ck-dot-neutral' },
            { id: 'delivery_delayed', label: 'Deliveries Delayed', val: dispatchKpis.deliveryDelayed, sub: 'Overdue deliveries', color: dispatchKpis.deliveryDelayed > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)', dot: dispatchKpis.deliveryDelayed > 0 ? 'ck-dot-rose' : 'ck-dot-neutral' },
            { id: 'pickup_future', label: 'Upcoming Pickups', val: dispatchKpis.pickupFuture, sub: 'After today', color: 'var(--ck-text)', dot: 'ck-dot-violet' },
            { id: 'delivery_future', label: 'Upcoming Deliveries', val: dispatchKpis.deliveryFutureTotal, sub: `${dispatchKpis.deliveryFuture} ready · ${dispatchKpis.deliveryFutureInStore} store`, color: 'var(--ck-text)', dot: 'ck-dot-blue' },
          ].map((b) => {
            const active = scheduleFilter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => {
                  if (active) {
                    setScheduleFilter('all');
                  } else {
                    setScheduleFilter(b.id);
                    setDatePreset('all');
                    setDateFilter('');
                    setStatusTab('all');
                  }
                }}
                style={{
                  textAlign: 'left',
                  padding: '11px 14px',
                  border: 'none',
                  borderBottom: `2px solid ${active ? 'var(--ck-accent)' : 'transparent'}`,
                  background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                  cursor: 'pointer',
                  transition: 'background 130ms var(--ck-ease), border-color 130ms var(--ck-ease)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 600, color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }}>
                  <span className={`ck-dot ${b.dot}`} />
                  {b.label}
                </div>
                <div className="tabular" style={{ fontSize: 21, fontWeight: 700, lineHeight: 1.25, color: active ? 'var(--ck-accent-2)' : b.color, marginTop: 4 }}>
                  {dispatchFeed.loading ? '…' : <RollingNumber value={b.val} />}
                </div>
                <div className="tabular" style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                  {b.sub}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Simplified Filter Architecture: 1 Lifecycle Bar + 1 Compact Toolbar + Collapsible Tray + Active Pills */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
        {/* 1. Primary Lifecycle Segmented Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            overflowX: 'auto',
            padding: 3,
            borderRadius: 11,
            background: 'var(--ck-surface)',
            border: '1px solid var(--ck-border)',
          }}
        >
          {PRIMARY_LIFECYCLE_TABS.filter((t) => t.id !== 'conflicts' || statusCounts.conflicts > 0 || statusTab === 'conflicts').map((t) => {
            const active = statusTab === t.id;
            const isConflictTab = t.id === 'conflicts';
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setStatusTab(t.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 11px',
                  borderRadius: 8,
                  border: `1px solid ${active ? (isConflictTab ? 'var(--ck-danger-border)' : 'var(--ck-border-strong)') : 'transparent'}`,
                  background: active ? (isConflictTab ? 'var(--ck-danger-soft)' : 'var(--ck-surface-2)') : 'transparent',
                  color: active ? (isConflictTab ? 'var(--ck-danger)' : 'var(--ck-text)') : (isConflictTab ? 'var(--ck-danger)' : 'var(--ck-text-dim)'),
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  transition: 'background-color 120ms ease, color 120ms ease, border-color 120ms ease',
                }}
              >
                <span>{t.label}</span>
                <span
                  className="tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: active ? (isConflictTab ? 'var(--ck-danger)' : 'var(--ck-accent-2)') : 'var(--ck-text-muted)',
                  }}
                >
                  {loadingInitial ? '…' : (statusCounts[t.id] ?? 0)}
                </span>
              </button>
            );
          })}
        </div>

        {/* 2. Single Compact Row: Search + Stage Sub-Filter + Filters (N) */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ flex: '1 1 280px', position: 'relative' }}>
            <div className={`b2c-search-bar ${search ? 'has-query' : ''}`} style={{ marginBottom: 0 }}>
              <Search size={16} className="b2c-search-icon" />
              <input
                type="text"
                className="b2c-search-input"
                placeholder="Search #order, customer, phone, area, rider, or bag…"
                value={search}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  const slashAuto = String(nextVal || '').match(/^\/(all|everything|search|global)\s+(.*)$/i);
                  if (slashAuto && onOpenGlobalSearch) {
                    setSearch('');
                    onOpenGlobalSearch(slashAuto[2].trim());
                    return;
                  }
                  setSearch(nextVal);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim().startsWith('/') && onOpenGlobalSearch) {
                    e.preventDefault();
                    const rest = search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim();
                    setSearch('');
                    onOpenGlobalSearch(rest);
                    return;
                  }
                  if (e.key === 'Escape' && search) {
                    setSearch('');
                  }
                }}
              />
              <div className="b2c-search-right">
                <VoiceSearchButton
                  onResult={(spoken) => setSearch(spoken)}
                />
                {dbLookup.loading ? (
                  <span className="b2c-search-pill">
                    <Loader2 size={12} className="spin" /> Searching…
                  </span>
                ) : (
                  !search && onOpenGlobalSearch && (
                    <button
                      type="button"
                      className="b2c-search-kbd"
                      style={{ cursor: 'pointer', border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)', padding: '2px 7px' }}
                      title={`Type /all or press ${getShortcutLabels().searchText} to search everything`}
                      onClick={() => onOpenGlobalSearch('')}
                    >
                      /all
                    </button>
                  )
                )}
                {search && (
                  <button
                    type="button"
                    className="b2c-search-clear"
                    onClick={() => {
                      setSearch('');
                      setDbLookup({ loading: false, query: '', error: '', count: 0 });
                    }}
                  >
                    <X size={14} /> Clear
                  </button>
                )}
              </div>
            </div>
            {search.trim().startsWith('/') && onOpenGlobalSearch && (
              <button
                type="button"
                onClick={() => {
                  const rest = search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim();
                  setSearch('');
                  onOpenGlobalSearch(rest);
                }}
                style={{
                  position: 'absolute', left: 0, right: 0, top: 'calc(100% + 4px)', zIndex: 35,
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                  padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-surface-2)',
                  color: 'var(--ck-text)', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', textAlign: 'left',
                  boxShadow: 'var(--ck-shadow-md)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 800, fontSize: 11.5, color: 'var(--ck-accent-2)', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', padding: '1px 6px', borderRadius: 5 }}>/all</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Search everything{search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim()
                      ? ` for “${search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim()}”`
                      : ' (Orders, B2B, Customers, Riders, Bags & Settings)'}
                  </span>
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', flexShrink: 0 }}>Enter</span>
              </button>
            )}
          </div>

          <select
            className="ck-input"
            value={datePreset}
            onChange={(e) => {
              setDatePreset(e.target.value);
              if (e.target.value !== 'all') setDateFilter('');
            }}
            aria-label="Filter by date range"
            style={{ width: 'auto', minWidth: 0, flex: '1 1 130px', maxWidth: '100%', height: 40, padding: '0 10px', margin: 0, boxSizing: 'border-box' }}
          >
            <option value="all">All Recent</option>
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="week">Last 7 days</option>
            <option value="month">This month</option>
          </select>

          <select
            className="ck-input"
            value={STAGE_SUB_OPTIONS.some((s) => s.id === statusTab) ? statusTab : 'all'}
            onChange={(e) => setStatusTab(e.target.value)}
            aria-label="Filter by detailed stage"
            style={{ width: 'auto', minWidth: 0, flex: '1 1 140px', maxWidth: '100%', height: 40, padding: '0 10px', margin: 0, boxSizing: 'border-box' }}
          >
            {STAGE_SUB_OPTIONS.filter((s) => s.id !== 'conflicts' || statusCounts.conflicts > 0 || statusTab === 'conflicts').map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({statusCounts[s.id] ?? 0})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setFiltersExpanded((v) => !v)}
            className={filtersExpanded || activeExtraFilterCount > 0 ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ height: 40, padding: '0 13px', fontSize: 12.5, boxSizing: 'border-box' }}
            aria-expanded={filtersExpanded}
          >
            <SlidersHorizontal size={14} />
            <span>Filters</span>
            {activeExtraFilterCount > 0 && (
              <span
                className="tabular"
                style={{
                  minWidth: 18,
                  height: 18,
                  padding: '0 5px',
                  borderRadius: 999,
                  fontSize: 10.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(255,255,255,0.22)',
                  color: '#ffffff',
                }}
              >
                {activeExtraFilterCount}
              </span>
            )}
          </button>

          <div
            role="group"
            aria-label="Orders view mode"
            style={{
              display: 'inline-flex',
              padding: 3,
              borderRadius: 10,
              border: '1px solid var(--ck-border)',
              background: 'var(--ck-surface)',
              height: 40,
              boxSizing: 'border-box',
              alignItems: 'center',
            }}
          >
            <button
              type="button"
              onClick={() => setViewMode('table')}
              title="Table view"
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                height: 32, padding: '0 9px', borderRadius: 7, border: 'none', cursor: 'pointer',
                fontSize: 12, fontWeight: 600,
                background: viewMode === 'table' ? 'var(--ck-surface-2)' : 'transparent',
                color: viewMode === 'table' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
              }}
            >
              <Table2 size={14} /> Table
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              title="Cards view"
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                height: 32, padding: '0 9px', borderRadius: 7, border: 'none', cursor: 'pointer',
                fontSize: 12, fontWeight: 600,
                background: viewMode === 'cards' ? 'var(--ck-surface-2)' : 'transparent',
                color: viewMode === 'cards' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
              }}
            >
              <LayoutGrid size={14} /> Cards
            </button>
          </div>
        </div>

        {/* 3. Collapsible Secondary Filters Tray */}
        {filtersExpanded && (
          <div
            className="ck-surface"
            style={{
              padding: '12px 14px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(152px, 1fr))',
              gap: 8,
              alignItems: 'end',
              background: 'var(--ck-surface-2)',
              borderColor: 'var(--ck-border-strong)',
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Source</span>
              <select
                className="ck-input"
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Sources</option>
                {CHANNEL_FILTERS.filter((c) => c.id !== 'subscription').map((ch) => (
                  <option key={ch.id} value={ch.id}>{ch.label}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Plan / Perks</span>
              <select
                className="ck-input"
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Orders</option>
                <option value="subscription">Monthly Plan (Sub)</option>
                <option value="pass">Andes Pass Applied</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Payment</span>
              <select
                className="ck-input"
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Payments</option>
                <option value="collected">Collected Only</option>
                <option value="part_paid">Part Paid (Due &gt; 0)</option>
                <option value="unpaid">Not Collected / Pending</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Rider</span>
              <select
                className="ck-input"
                value={riderFilter}
                onChange={(e) => setRiderFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Riders</option>
                <option value="unassigned">Unassigned ({statusCounts.unassigned})</option>
                {riderFilterOptions.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Area</span>
              <select
                className="ck-input"
                value={areaFilter}
                onChange={(e) => setAreaFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Areas (19)</option>
                <option value="no_area">Unknown Area</option>
                {ALL_AREA_NAMES.map((areaName) => (
                  <option key={areaName} value={areaName}>{areaName}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Category</span>
              <select
                className="ck-input"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              >
                <option value="all">All Categories</option>
                <option value="wash_fold">Wash &amp; Fold</option>
                <option value="wash_iron">Wash &amp; Iron</option>
                <option value="dry_clean">Dry Clean</option>
                <option value="iron">Iron Only</option>
                <option value="shoes">Shoes &amp; Bags</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Schedule Date</span>
              <input
                type="date"
                className="ck-input"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}
              />
            </label>
            <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)' }}>
              <button
                type="button"
                onClick={() => setGroupByRider((v) => !v)}
                className={groupByRider ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{ height: 32, padding: '0 11px', fontSize: 12 }}
              >
                <Bike size={13} /> {groupByRider ? 'Grouped by Rider' : 'Group by Rider'}
              </button>
              <button
                type="button"
                onClick={() => setHideTestOrders((v) => !v)}
                className={hideTestOrders ? 'ck-btn-secondary' : 'ck-btn-primary'}
                style={{ height: 32, padding: '0 11px', fontSize: 12 }}
                title="Hide QA, demo, and test orders (ON by default)"
              >
                <EyeOff size={13} /> {hideTestOrders ? 'Test Orders: Hidden' : 'Test Orders: Shown'}
              </button>
              <button
                type="button"
                onClick={() => setHideCancelled((v) => !v)}
                className={hideCancelled ? 'ck-btn-secondary' : 'ck-btn-primary'}
                style={{ height: 32, padding: '0 11px', fontSize: 12 }}
              >
                {hideCancelled ? 'Cancelled: Hidden' : 'Cancelled: Shown'}
              </button>
              {activeExtraFilterCount > 0 && (
                <button
                  type="button"
                  className="ck-btn-ghost"
                  onClick={resetExtraFilters}
                  style={{ height: 32, padding: '0 10px', fontSize: 12, marginLeft: 'auto' }}
                >
                  <X size={13} /> Reset all
                </button>
              )}
            </div>
          </div>
        )}

        {/* 4. Removable Active Filter Pills + Option B Delivery Delay Sub-Filters */}
        {(activeFilterPills.length > 0 || ['delivery_delayed', 'delivery_in_store_delayed', 'delivery_delayed_all'].includes(scheduleFilter)) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {activeFilterPills.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={p.onClear}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '3px 9px',
                  borderRadius: 999,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-accent-soft)',
                  color: 'var(--ck-accent-2)',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <span>{p.label}</span>
                <X size={11} />
              </button>
            ))}
            {['delivery_delayed', 'delivery_in_store_delayed', 'delivery_delayed_all'].includes(scheduleFilter) && (
              <div
                style={{
                  display: 'inline-flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  padding: 2,
                  borderRadius: 8,
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border)',
                }}
              >
                {[
                  { id: 'delivery_delayed', label: `Delivery leg (${dispatchKpis.deliveryDelayed})` },
                  { id: 'delivery_in_store_delayed', label: `In store delayed (${dispatchKpis.processingDelayed})` },
                  { id: 'delivery_delayed_all', label: `All overdue (${dispatchKpis.deliveryDelayed + dispatchKpis.processingDelayed})` },
                ].map((opt) => {
                  const active = scheduleFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScheduleFilter(opt.id)}
                      style={{
                        border: `1px solid ${active ? 'var(--ck-warn-border)' : 'transparent'}`,
                        background: active ? 'var(--ck-warn-soft)' : 'transparent',
                        color: active ? 'var(--ck-warn)' : 'var(--ck-text-dim)',
                        borderRadius: 6,
                        padding: '3px 8px',
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
            {activeFilterPills.length > 1 && (
              <button
                type="button"
                className="ck-btn-ghost"
                onClick={() => { setStatusTab('all'); resetExtraFilters(); }}
                style={{ fontSize: 11.5, padding: '3px 8px' }}
              >
                Clear all
              </button>
            )}
          </div>
        )}
      </div>

      {dbLookup.error && <div className="form-error" style={{ marginBottom: 10 }}>{dbLookup.error}</div>}

      {loadError && <div className="form-error" style={{ marginBottom: 12 }}>{loadError}</div>}

      {loadingInitial && enrichedRows.length === 0 ? (
        <div className="loading-state">
          <Loader2 size={22} className="spin" />
          <span>Loading live orders…</span>
        </div>
      ) : dbLookup.loading && filteredRows.length === 0 ? (
        <div className="loading-state">
          <Loader2 size={22} className="spin" />
          <span>Searching full database for “{trimmedSearch}”…</span>
        </div>
      ) : filteredRows.length === 0 ? (
        <EmptyState
          title={isSearching ? `No orders matched “${trimmedSearch}”` : 'No orders match these filters'}
          sub={
            isSearching
              ? 'Searched live and historical orders. Try clearing stage, source, or rider filters or changing your query.'
              : hasMore
                ? 'Try clearing filters or loading older orders below.'
                : 'Try adjusting the stage, source, or rider filters.'
          }
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {(groupByRider ? groupedByRider : [['', flatWin.visible]]).map(([groupLabelName, groupItems]) => (
            <div key={groupLabelName || '__flat__'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {groupByRider && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '9px 14px',
                    borderRadius: 11,
                    background: 'var(--ck-surface)',
                    border: '1px solid var(--ck-border-strong)',
                    color: 'var(--ck-text)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13 }}>
                    <Bike size={14} style={{ color: 'var(--ck-accent-2)' }} /> {groupLabelName}
                  </span>
                  <StatusPill tone="blue" size="xs" label={`${groupItems.length} order${groupItems.length === 1 ? '' : 's'}`} />
                </div>
              )}

              {viewMode === 'cards' ? (
                <div className="ops-cards">
                  {groupItems.map((row) => (
                    <OrderRow
                      key={row.id}
                      row={row}
                      showRawPhone={showRawPhone}
                      highlight={row.id === focusId}
                      isJustEdited={row.id === lastEditedId}
                      onOpenCustomer={openCustomer}
                      onOpenDetails={(r) => openOrderDetails(r)}
                      onEdit={isViewer ? undefined : setEditing}
                      onCancel={isViewer ? undefined : setCancelling}
                      onEditPayment={isViewer ? undefined : setEditingPayment}
                      onUpgrade={isViewer ? undefined : (r, upgrade) => setUpgrading({ id: r.id, upgrade })}
                      onReschedule={isViewer ? undefined : setRescheduling}
                      onDelay={isViewer ? undefined : setDelaying}
                      onAssign={isViewer ? undefined : setAssigning}
                      onEditDetails={isViewer ? undefined : setEditingDetails}
                      onChangeStatus={isViewer ? undefined : setChangingStatus}
                      onToggleTestOrder={isViewer ? undefined : setTogglingTest}
                      onManageBags={onManageBags}
                      onOpenOrderEditor={triggerOrderEditor}
                    />
                  ))}
                </div>
              ) : (
              <div className="ck-table-wrap">
                <table className="ck-table ck-table-compact" style={{ minWidth: 880, width: '100%' }}>
                  <thead>
                    <tr>
                      <th style={{ minWidth: 108 }}>Order #</th>
                      <th style={{ minWidth: 160 }}>Customer &amp; Area</th>
                      <th style={{ textAlign: 'right', minWidth: 64 }}>Weight</th>
                      <th style={{ textAlign: 'right', minWidth: 42 }}>Pcs</th>
                      <th style={{ textAlign: 'right', minWidth: 72 }}>Amount</th>
                      <th style={{ minWidth: 110 }}>Payment</th>
                      <th style={{ minWidth: 112 }}>Stage</th>
                      <th style={{ minWidth: 108 }}>Rider</th>
                      <th className="ck-sticky-actions-th" style={{ textAlign: 'right', minWidth: 132 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupItems.map((row) => {
                      const orderNum = row.globalOrderNumber
                        ? `#${row.globalOrderNumber}`
                        : `#${row.id.slice(-6).toUpperCase()}`;
                      const payPill = getPaymentPill(row);
                      const isSelected = selectedOrderId === row.id;
                      const isOverdue = Boolean(row._delayInfo?.isOperationalDelay || row.isDelayed);
                      const isConflict = Boolean(row.order?.conflictFlag);
                      const prioMeta = getPriorityMeta(row);
                      const isPriority = prioMeta.active;
                      const stageRaw = row._dispatch?.isDelivered
                        ? 'delivered'
                        : (row._dispatch?.statusLabel || row.orderStatus || 'pending');
                      const cancelAttr = resolveCancellationAttribution(row.order, row.verification);
                      const amtVal = Math.round(Number(row.payment?.amount ?? 0));
                      const menuOpen = openMenuRowId === row.id;
                      const pureWalkIn = isPureStoreWalkIn(row.order || {});
                      const rowClosed = Boolean(row.isDelivered || row._dispatch?.isDelivered || row._bucket === 'closed' || cancelAttr.isCancelled);
                      const canAssignRow = !isViewer && !rowClosed && !pureWalkIn;
                      const canCancelRow = !isViewer && !rowClosed;
                      const canEditPaymentRow = !isViewer && !cancelAttr.isCancelled;
                      const canBagsRow = Boolean(onManageBags);
                      const hasAnyMenuAction = Boolean(!isViewer || canBagsRow);
                      const riderLine = pureWalkIn
                        ? { primary: 'Store Counter', secondary: '', clickable: false }
                        : rowClosed
                          ? (row._riderInfo?.deliveryName
                              ? { primary: `D: ${row._riderInfo.deliveryName}`, secondary: '', clickable: Boolean(row._riderInfo.riderId) }
                              : row._riderInfo?.pickupName
                                ? { primary: `P: ${row._riderInfo.pickupName}`, secondary: '', clickable: Boolean(row._riderInfo.riderId) }
                                : { primary: '—', secondary: '', clickable: false })
                          : row._riderInfo?.phase === 'in_store'
                            ? { primary: 'At Store', secondary: row._riderInfo.pickupName ? `P: ${row._riderInfo.pickupName}` : '', clickable: false }
                            : row._riderInfo?.phase === 'delivery'
                              ? { primary: row._riderInfo.deliveryName ? `D: ${row._riderInfo.deliveryName}` : 'Unassigned', secondary: row._riderInfo.phone ? maskPhone(row._riderInfo.phone, showRawPhone) : '', clickable: Boolean(row._riderInfo.deliveryName) }
                              : row._riderInfo?.pickupName
                                ? { primary: `P: ${row._riderInfo.pickupName}`, secondary: row._riderInfo.phone ? maskPhone(row._riderInfo.phone, showRawPhone) : '', clickable: true }
                                : { primary: 'Unassigned', secondary: '', clickable: false };

                      return (
                        <tr
                          key={row.id}
                          className={isSelected ? 'ck-row-selected' : undefined}
                          onClick={() => {
                            setOpenMenuRowId(null);
                            openOrderDetails(row);
                          }}
                          style={{
                            cursor: 'pointer',
                            background: isSelected ? 'var(--ck-accent-soft)' : undefined,
                          }}
                        >
                          <td style={{ whiteSpace: 'nowrap', maxWidth: 150, overflow: 'hidden' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="ck-link-btn tabular"
                                style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                                title="Open in Order Editor"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  triggerOrderEditor(row.id);
                                }}
                              >
                                {orderNum}
                              </button>
                              {isTestOrderLike(row) && <StatusPill tone="warn" size="xs" label="Test" />}
                              {isConflict && <StatusPill tone="danger" size="xs" label="Conflict" />}
                              {isPriority && (
                                <StatusPill
                                  tone="warn"
                                  size="xs"
                                  label={`${prioMeta.label}${prioMeta.byTimeLabel ? ` · ${prioMeta.byTimeLabel}` : ''}`}
                                />
                              )}
                              {row._isNew && <StatusPill tone="blue" size="xs" label="New" />}
                            </div>
                            <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              <span>{row._createdLabel || fmtDay(row.pickupDay) || '—'}</span>
                              {row._bagTags.slice(0, 2).map((code) => (
                                <button
                                  key={code}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openBag(code);
                                  }}
                                  title={`Open bag ${code} on Dark Store floor`}
                                  style={{
                                    border: '1px solid var(--ck-border-strong)',
                                    background: 'var(--ck-surface-2)',
                                    color: 'var(--ck-text-dim)',
                                    borderRadius: 5,
                                    padding: '1px 5px',
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                    fontSize: 10,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    lineHeight: 1.25,
                                  }}
                                >
                                  {code}
                                </button>
                              ))}
                              {row._bagTags.length > 2 && (
                                <span style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>+{row._bagTags.length - 2}</span>
                              )}
                            </div>
                          </td>

                          <td style={{ maxWidth: 250, overflow: 'hidden' }}>
                            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              <button
                                type="button"
                                className="ck-link-btn"
                                style={{ fontWeight: 600, color: 'var(--ck-text)', maxWidth: '100%' }}
                                title="Open customer dossier"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openCustomer({
                                    userId: row.order?.userId || row.order?.uid || '',
                                    name: row.customer,
                                    phone: row.phone,
                                    address: row.address || '',
                                    orderId: row.id,
                                    order: row.order,
                                  });
                                }}
                              >
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {row.customer || '—'}
                                </span>
                              </button>
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                              {row._area && (
                                <span style={{ color: 'var(--ck-accent-2)', fontWeight: 600 }}>{row._area}</span>
                              )}
                              {row._area && row.phone && <span>·</span>}
                              {row.phone && <span className="tabular">{maskPhone(row.phone, showRawPhone)}</span>}
                              {isWalkInOrder(row.order) && (
                                <StatusPill tone="blue" size="xs" label="Walk-In" />
                              )}
                            </div>
                          </td>

                          <td className="tabular" style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {row.kg > 0 ? fmtKg(row.kg) : (row.weightPending ? <span style={{ color: 'var(--ck-warn)', fontSize: 11.5 }}>Pending</span> : '—')}
                          </td>

                          <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {row.clothes > 0 ? `${row.clothes}` : '—'}
                          </td>

                          <td
                            className="tabular"
                            title={row.weightPending ? 'Laundry cost updates once weighed at store' : undefined}
                            style={{ textAlign: 'right', fontWeight: 700, color: row.weightPending && amtVal <= 0 ? 'var(--ck-text-muted)' : 'var(--ck-text)', whiteSpace: 'nowrap' }}
                          >
                            {row.weightPending && amtVal <= 0
                              ? '—'
                              : row.weightPending
                                ? `₹${amtVal.toLocaleString('en-IN')}*`
                                : `₹${amtVal.toLocaleString('en-IN')}`}
                          </td>

                          <td style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              <StatusPill tone={payPill.tone} size="xs" label={payPill.label} />
                              {row._hasPass && <StatusPill tone="blue" size="xs" label="Pass" />}
                              {isSubscriptionRow(row) && amtVal > 0 && (
                                <StatusPill tone="violet" size="xs" label="Plan" />
                              )}
                            </div>
                          </td>

                          <td style={{ maxWidth: 185, overflow: 'hidden' }} title={cancelAttr.isCancelled ? `${cancelAttr.badgeLabel}${cancelAttr.reason ? ` · ${cancelAttr.reason}` : ''}` : (row._delayInfo?.isCustomerHold ? (row._delayInfo.delayText || 'Customer Delayed') : formatStatusLabel(stageRaw))}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', maxWidth: '100%' }}>
                              {!cancelAttr.isCancelled && !row.isDelivered && !row._dispatch?.isDelivered && row._delayInfo?.isCustomerHold ? (
                                <StatusPill tone="violet" size="xs" label="Customer Delayed" />
                              ) : (
                                <StatusPill
                                  status={stageRaw}
                                  label={row.partialMeta?.isPartReady ? row.partialMeta.partReadyLabel : formatCompactStage(stageRaw)}
                                  tone={cancelAttr.isCancelled ? 'danger' : isOverdue ? 'danger' : row.partialMeta?.isPartReady ? 'blue' : undefined}
                                  size="xs"
                                />
                              )}
                              {row.hadPartialDeliveries && !row.isDelivered && !cancelAttr.isCancelled && (
                                <StatusPill tone="warn" size="xs" label={`Part deliv.${row.partialMeta?.trips?.length ? ` (${row.partialMeta.trips.length})` : ''}`} />
                              )}
                              {cancelAttr.isCancelled && cancelAttr.actorType !== 'unknown' && (
                                <StatusPill
                                  tone={cancelAttr.actorType === 'rider' ? 'danger' : cancelAttr.actorType === 'system' ? 'violet' : cancelAttr.actorType === 'customer' ? 'neutral' : 'warn'}
                                  size="xs"
                                  label={cancelAttr.badgeLabel}
                                />
                              )}
                            </div>
                          </td>

                          <td style={{ maxWidth: 165, overflow: 'hidden' }}>
                            {row._riderInfo?.isAssigned && riderLine.clickable ? (
                              <div style={{ overflow: 'hidden' }}>
                                <button
                                  type="button"
                                  className="ck-link-btn"
                                  style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', maxWidth: '100%' }}
                                  title={row._riderInfo.label || 'Open rider profile'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRider(row._riderInfo.riderId || row._riderInfo.name);
                                  }}
                                >
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>
                                    {riderLine.primary}
                                  </span>
                                </button>
                                {riderLine.secondary && (
                                  <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {riderLine.secondary}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div style={{ overflow: 'hidden' }}>
                                <span
                                  title={riderLine.primary}
                                  style={{ fontSize: 12, color: 'var(--ck-text-muted)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                                >
                                  {riderLine.primary}
                                </span>
                                {riderLine.secondary && (
                                  <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {riderLine.secondary}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="ck-sticky-actions-td" style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <button
                                type="button"
                                className="ck-btn-ghost"
                                style={{ padding: '4px 7px', fontSize: 11.5, color: 'var(--ck-accent-2)' }}
                                onClick={() => { setOpenMenuRowId(null); openOrderDetails(row); }}
                                title="Open order details"
                              >
                                Details
                              </button>
                              <button
                                type="button"
                                className="ck-btn-secondary"
                                style={{ padding: '4px 8px', fontSize: 11.5 }}
                                onClick={() => { setOpenMenuRowId(null); triggerOrderEditor(row.id); }}
                                title="Open Full Order Editor"
                              >
                                <Edit3 size={11.5} /> Edit
                              </button>
                              {hasAnyMenuAction && (
                                <button
                                  ref={(el) => {
                                    if (el) menuAnchorRefs.current[row.id] = el;
                                    else delete menuAnchorRefs.current[row.id];
                                  }}
                                  type="button"
                                  className="ck-icon-btn"
                                  style={{ width: 28, height: 28 }}
                                  onClick={() => setOpenMenuRowId(menuOpen ? null : row.id)}
                                  aria-label="More actions"
                                  aria-haspopup="menu"
                                  aria-expanded={menuOpen}
                                >
                                  <MoreHorizontal size={14} />
                                </button>
                              )}
                            </div>

                            {hasAnyMenuAction && menuOpen && (
                              <ActionMenu
                                open={menuOpen}
                                onClose={() => setOpenMenuRowId(null)}
                                anchorRef={{ get current() { return menuAnchorRefs.current[row.id] || null; } }}
                                align="right"
                                minWidth={185}
                                zIndex={9860}
                                ariaLabel={`Actions for ${orderNum}`}
                              >
                                {!isViewer && (!rowClosed || isPriority) && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setTogglingPriority(row); }}
                                  >
                                    <span style={{ color: isPriority ? 'var(--ck-warn)' : 'var(--ck-text)' }}>
                                      {isPriority ? 'Unmark Priority' : 'Mark Priority'}
                                    </span>
                                  </button>
                                )}
                                {canAssignRow && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setAssigning(row); }}
                                  >
                                    <span>{row._riderInfo?.isAssigned ? 'Reassign Rider' : 'Assign Rider'}</span>
                                  </button>
                                )}
                                {canEditPaymentRow && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setEditingPayment(row); }}
                                  >
                                    <span>Edit Payment</span>
                                  </button>
                                )}
                                {canBagsRow && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); onManageBags(row); }}
                                  >
                                    <span>{isViewer ? 'View Bags' : 'Manage Bags'} ({row._bagTags.length})</span>
                                  </button>
                                )}
                                {!isViewer && !rowClosed && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setRescheduling(row); }}
                                  >
                                    <span>Reschedule Slot</span>
                                  </button>
                                )}
                                {!isViewer && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setChangingStatus(row); }}
                                  >
                                    <span>Change Status</span>
                                  </button>
                                )}
                                {!isViewer && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); setTogglingTest(row); }}
                                  >
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: isTestOrderLike(row) ? 'var(--ck-accent-2)' : 'var(--ck-warn)' }}>
                                      <FlaskConical size={12} /> {isTestOrderLike(row) ? 'Unmark Test Order' : 'This was a Test Order'}
                                    </span>
                                  </button>
                                )}
                                {canCancelRow && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="ck-store-opt"
                                    style={{ color: 'var(--ck-danger)' }}
                                    onClick={() => { setOpenMenuRowId(null); setCancelling(row); }}
                                  >
                                    <span>Cancel Order</span>
                                  </button>
                                )}
                              </ActionMenu>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </div>
          ))}
        </div>
      )}

      {!groupByRider && flatWin.hasMore && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '12px 0 4px' }}>
          <div ref={flatWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
          <button
            type="button"
            className="ck-btn-secondary"
            onClick={flatWin.showMore}
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            Show more ({flatWin.remaining} remaining)
          </button>
        </div>
      )}

      {/* Pagination Footer to Browse Older Historical Orders */}
      <div
        className="ck-surface"
        style={{
          marginTop: 14,
          padding: '11px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <span className="tabular" style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', fontWeight: 500 }}>
          {statusTab === 'cancelled'
            ? `Showing ${filteredRows.length} cancelled order${filteredRows.length === 1 ? '' : 's'}`
            : `Showing ${filteredRows.length} of ${hideCancelled ? statusCounts.all : statusCounts.all + statusCounts.cancelled} orders${hideTestOrders ? ' (tests hidden)' : ''}`}
        </span>
        {hasMore ? (
          <button
            type="button"
            className="ck-btn-primary"
            style={{ padding: '7px 14px', fontSize: 12.5 }}
            disabled={loadingMore}
            onClick={handleLoadOlder}
          >
            {loadingMore ? <Loader2 size={14} className="spin" /> : <ChevronDown size={14} />}
            <span>{loadingMore ? 'Loading older orders…' : `Load Older Orders (+${PAGE_SIZE})`}</span>
          </button>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
            All loaded history reached
          </span>
        )}
      </div>

      {/* Reused B2C Control Sheets */}
      {liveEditing && (
        <EditSheet
          row={liveEditing}
          pricesCatalog={pricesCatalog}
          onSaved={(id) => setLastEditedId(id)}
          onClose={() => setEditing(null)}
        />
      )}
      {upgrading && liveModalRow(upgrading.id) && (
        <UpgradeSheet
          row={liveModalRow(upgrading.id)}
          editing={upgrading.upgrade}
          pricesCatalog={pricesCatalog}
          onClose={() => setUpgrading(null)}
        />
      )}
      {liveEditingPayment && (
        <EditPaymentSheet
          row={liveEditingPayment}
          onClose={() => setEditingPayment(null)}
        />
      )}
      {rescheduling && liveModalRow(rescheduling.id) && (
        <RescheduleSheet
          row={liveModalRow(rescheduling.id)}
          onClose={() => setRescheduling(null)}
        />
      )}
      {changingStatus && liveModalRow(changingStatus.id) && (
        <StatusSheet
          row={liveModalRow(changingStatus.id)}
          onClose={() => setChangingStatus(null)}
        />
      )}
      {assigning && liveModalRow(assigning.id) && (
        <AssignRiderSheet
          row={liveModalRow(assigning.id)}
          onClose={() => setAssigning(null)}
        />
      )}
      {editingDetails && liveModalRow(editingDetails.id) && (
        <EditDetailsSheet
          row={liveModalRow(editingDetails.id)}
          onClose={() => setEditingDetails(null)}
        />
      )}
      {delaying && liveModalRow(delaying.id) && (
        <DelaySheet
          row={liveModalRow(delaying.id)}
          onClose={() => setDelaying(null)}
        />
      )}
      {togglingPriority && liveModalRow(togglingPriority.id) && (
        <PriorityConfirmSheet
          row={liveModalRow(togglingPriority.id)}
          onClose={() => setTogglingPriority(null)}
        />
      )}
      {togglingTest && liveModalRow(togglingTest.id) && (
        <TestOrderConfirmSheet
          row={liveModalRow(togglingTest.id)}
          onClose={() => setTogglingTest(null)}
        />
      )}
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails', { isAdmin, isDeveloper })}
        />
      )}
    </div>
  );
}
