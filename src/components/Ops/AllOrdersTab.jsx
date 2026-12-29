import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import {
  Search, Loader2, Radio, Bike, MapPin, Package, Phone, Clock,
  User, SlidersHorizontal, X, ChevronDown, Star, ArrowRight, MoreHorizontal, Edit3, EyeOff,
} from 'lucide-react';
import {
  subscribeRecentB2cOrders,
  fetchOlderB2cOrders,
  subscribeRecentVerifications,
  fetchVerificationsByIds,
  subscribeSingleB2cOrder,
  searchOrdersInDatabase,
  fetchServiceCategories,
  fetchPricesCatalog,
  fetchActiveRiders,
  saveB2cVerification,
  cancelOrderAsManager,
  maskPhone,
} from '../../firebase';
import { RollingNumber, SlideOverDrawer, StatusPill, formatStatusLabel } from '../ui';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import {
  buildB2cRow,
  isSubscriptionRow,
  stageOf,
  isOrderClosed,
  isCancelledOrder,
  LEAD_SOURCE_TYPES,
  SERVICE_GROUPS,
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
import { formatSlot24h } from '../../lib/timeFormat';
import { buildB2cSearchIndex, matchB2cRow, tokenizeQuery } from '../../lib/b2cSearch';
import { ALL_AREA_NAMES, extractOrderCoordinates, normalizeAreaKey, resolveActivatedArea } from '../../lib/puneAreas';
import { getShortcutLabels } from '../../lib/platformShortcuts';
import { fmtDay, fmtKg, EmptyState, ReasonSheet, StatusBadge } from './shared';
import CustomerAvatar from './CustomerAvatar';
import {
  OrderRow,
  EditSheet,
  UpgradeSheet,
  EditPaymentSheet,
  RescheduleSheet,
  StatusSheet,
  AssignRiderSheet,
  EditDetailsSheet,
  DelaySheet,
} from './B2CTab';

const PAGE_SIZE = 150;

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const leadLabels = Object.fromEntries(LEAD_SOURCE_TYPES.map((l) => [l.id, l.label]));

const STATUS_TABS = [
  { id: 'all', label: 'All Active & Done' },
  { id: 'active', label: 'Live Active' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'placed', label: 'New / Placed' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'pickup', label: 'Pickup' },
  { id: 'store', label: 'In Progress' },
  { id: 'ready', label: 'Order Ready' },
  { id: 'delivery', label: 'Out for Delivery' },
  { id: 'completed', label: 'Completed' },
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

function fmtCreatedIst(order) {
  const ms = timestampMsOf(order);
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

function extractOrderBagTags(order) {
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
      const name = String(l.name || 'Laundry').trim();
      const isKg = l.group === 'wash_fold' || l.group === 'wash_iron';
      const kg = Number(l.kg) || 0;
      const qty = Number(l.qty) || 0;
      if (isKg && kg > 0) {
        return qty > 0 ? `${name} (${kg} kg · ${qty} pcs)` : `${name} (${kg} kg)`;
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
        const name = String(s.serviceName || s.service || s.name || '').trim();
        const qty = Number(s.quantity || s.pieces || 0);
        if (!name) return null;
        return qty > 0 ? `${name} × ${qty}` : name;
      })
      .filter(Boolean);
  }
  if (rawSvcs && typeof rawSvcs === 'object') {
    return Object.entries(rawSvcs).map(([k, v]) => {
      const qty = typeof v === 'number' ? v : Number(v?.quantity || v?.qty || 0);
      return qty > 0 ? `${k} × ${qty}` : k;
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

function isTestOrderLike(row) {
  const o = row?.order || {};
  if (o.isTestOrder || o.isTest || o.testOrder || o.isDemo) return true;
  const name = String(row?.customer || o.userName || o.customerName || '').trim().toLowerCase();
  const phone = String(row?.phone || o.userMobile || o.phone || '').replace(/\D/g, '');
  const notes = String(o.customerNote || o.dark_store_note || o.notes || o.note || '').toLowerCase();
  if (/^(test|qa|dummy|demo)\b|\b(test order|dummy order|qa test)\b/.test(name)) return true;
  if (/\[test\]|#test|\btest order\b/.test(notes)) return true;
  if (phone && (/^0{8,}$/.test(phone) || /^9{10}$/.test(phone) || /^123456789/.test(phone))) return true;
  return false;
}

function getPaymentPill(row) {
  const isSub = isSubscriptionRow(row);
  const hasPass = Boolean(row?._hasPass || row?.order?.andesPassApplied || row?.order?.passApplied);
  const amt = Math.round(Number(row?.payment?.amount ?? 0));
  if (hasPass || (isSub && amt <= 0)) {
    return { tone: 'violet', label: 'Andes Pass' };
  }
  if (row?.payment?.isPaid || row?.payment?.status === 'paid') {
    const methodRaw = String(row?.payment?.method || '').toLowerCase();
    const isCash = methodRaw.includes('cash') && !methodRaw.includes('upi');
    return { tone: 'ok', label: isCash ? 'Cash Paid' : 'UPI Paid' };
  }
  return { tone: 'warn', label: `UPI Due ₹${amt.toLocaleString('en-IN')}` };
}

export default function AllOrdersTab({
  focusId = null,
  onManageBags,
  onOpenGlobalSearch,
  onOpenOrderEditor,
  onOpenDispatch,
  isAdmin = false,
  isDeveloper = false,
}) {
  const {
    openCustomer,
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
  const dispatchFeed = useDispatchData({ referenceDay: istToday, enabled: true });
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
  const [riders, setRiders] = useState([]);

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusTab, setStatusTab] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [riderFilter, setRiderFilter] = useState('all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [scheduleFilter, setScheduleFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  const [passOnly, setPassOnly] = useState(false);
  const [hideCancelled, setHideCancelled] = useState(true);
  const [hideTestOrders, setHideTestOrders] = useState(true);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [openMenuRowId, setOpenMenuRowId] = useState(null);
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
  const [lastEditedId, setLastEditedId] = useState(null);

  useEffect(() => {
    fetchServiceCategories()
      .then((c) => setCategoriesMap(c || {}))
      .catch((err) => console.error('fetchServiceCategories error:', err));
    fetchPricesCatalog()
      .then((p) => setPricesCatalog(p || {}))
      .catch((err) => console.error('fetchPricesCatalog error:', err));
    fetchActiveRiders()
      .then((list) => setRiders(list || []))
      .catch((err) => console.error('fetchActiveRiders error:', err));
  }, []);

  useEffect(() => {
    const unsubOrders = subscribeRecentB2cOrders(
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
            window.setTimeout(() => {
              setNewArrivalIds((prev) => {
                const next = new Set(prev);
                fresh.forEach((id) => next.delete(id));
                return next;
              });
            }, 90000);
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

    const unsubVers = subscribeRecentVerifications(
      250,
      (vMap) => setLiveVerifications(vMap || {}),
      (err) => console.error('AllOrders subscribeRecentVerifications error:', err),
    );

    return () => {
      try { unsubOrders?.(); } catch { /* ignore */ }
      try { unsubVers?.(); } catch { /* ignore */ }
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

  const dispatchKpis = useMemo(() => {
    const idx = buildCanonicalRiderIndex(dispatchFeed.riders.length ? dispatchFeed.riders : riders);
    const classified = [];
    for (const o of dispatchFeed.orders) {
      const c = classifyOrderForDispatch(o, {
        referenceDay: istToday,
        riderIndex: idx,
        liveBagsByOrderId: dispatchFeed.liveBagsByOrderId,
      });
      if (c) classified.push(c);
    }
    let rf = 'all';
    if (riderFilter === 'unassigned') rf = UNASSIGNED_RIDER_KEY;
    else if (riderFilter !== 'all') {
      const hit = idx.byName.get(String(riderFilter).toLowerCase().trim());
      rf = hit ? hit.id : 'all';
    }
    return summarizeDispatch(classified, {
      riders: dispatchFeed.riders.length ? dispatchFeed.riders : riders,
      riderFilter: rf,
      areaFilter,
      search: '',
      includeDoneToday: true,
    }).counts;
  }, [dispatchFeed.orders, dispatchFeed.riders, riders, riderFilter, areaFilter, istToday]);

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
    // Oldest/extra layers first, live recent snapshot overrides, open single-order snapshot wins
    dbExtraOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    olderOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    recentOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    if (activeLiveOrder?.id) byId.set(activeLiveOrder.id, activeLiveOrder);
    return [...byId.values()].sort((a, b) => {
      const diff = timestampMsOf(b) - timestampMsOf(a);
      if (diff !== 0) return diff;
      return String(b.id).localeCompare(String(a.id));
    });
  }, [dbExtraOrders, olderOrders, recentOrders, activeLiveOrder]);

  const enrichedRows = useMemo(
    () => mergedOrders.map((order) => {
      const row = buildB2cRow(order, mergedVerifications[order.id], categoriesMap);
      const riderInfo = resolveRiderInfo(row, ridersById);
      const bucket = statusBucketOf(row, riderInfo);
      const lineSummaries = summarizeLines(row);
      const bagTags = extractOrderBagTags(order);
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
        _delayInfo: classifyOrderDelay(order),
        _dispatch: classifyOrderForDispatch(order, {
          referenceDay: todayIstDay(),
          riderIndex: dispatchRiderIndex,
          liveBagsByOrderId: dispatchFeed.liveBagsByOrderId,
        }),
        _isReady: String(row.orderStatus || '').toLowerCase().includes('ready for delivery'),
        _hasPass: Boolean(order.passApplied || order.andesPassApplied || order.passPlanId),
        _createdLabel: fmtCreatedIst(order),
        _isNew: newArrivalIds.has(order.id),
      };
    }),
    [mergedOrders, mergedVerifications, categoriesMap, ridersById, dispatchRiderIndex, newArrivalIds],
  );

  // Rider options for dropdown filter
  const riderFilterOptions = useMemo(() => {
    const map = new Map();
    riders.forEach((r) => {
      if (r.name) map.set(r.name, r.name);
    });
    enrichedRows.forEach((r) => {
      if (r._riderInfo?.name) map.set(r._riderInfo.name, r._riderInfo.name);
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

  const statusCounts = useMemo(() => {
    const c = {
      all: 0,
      active: 0,
      overdue: 0,
      placed: 0,
      unassigned: 0,
      pickup: 0,
      store: 0,
      ready: 0,
      delivery: 0,
      completed: 0,
      cancelled: 0,
      conflicts: 0,
    };
    enrichedRows.forEach((r) => {
      const isCanc = isCancelledOrder(r.order || {}) || /cancel/i.test(String(r.orderStatus || ''));
      if (r.order?.conflictFlag) c.conflicts += 1;
      if (isCanc) {
        c.cancelled += 1;
        if (!hideCancelled) c.all += 1;
        return;
      }
      c.all += 1;
      if (r._bucket === 'closed') {
        c.completed += 1;
      } else {
        c.active += 1;
        if (r._delayInfo?.isOperationalDelay || r.isDelayed) c.overdue += 1;
        if (r._isReady) c.ready += 1;
        if (!r._riderInfo?.isAssigned) c.unassigned += 1;
        if (c[r._bucket] !== undefined) c[r._bucket] += 1;
      }
    });
    return c;
  }, [enrichedRows, hideCancelled]);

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
      if (statusTab === 'cancelled') {
        if (!isCanc) return false;
      } else if (statusTab === 'completed') {
        if (isCanc || r._bucket !== 'closed') return false;
      } else if (statusTab === 'conflicts') {
        if (!r.order?.conflictFlag) return false;
        if (hideCancelled && isCanc) return false;
      } else if (statusTab === 'active') {
        if (isCanc || r._bucket === 'closed') return false;
      } else if (statusTab === 'overdue') {
        if (isCanc || r._bucket === 'closed' || !(r._delayInfo?.isOperationalDelay || r.isDelayed)) return false;
      } else if (statusTab === 'ready') {
        if (isCanc || r._bucket === 'closed' || !r._isReady) return false;
      } else if (statusTab === 'unassigned') {
        if (isCanc || r._bucket === 'closed' || r._riderInfo?.isAssigned) return false;
      } else if (statusTab !== 'all') {
        if (isCanc || r._bucket !== statusTab) return false;
      } else if (hideCancelled && isCanc) {
        return false;
      }

      if (categoryFilter !== 'all') {
        const hitCat = (r.lines || []).some((l) => l.group === categoryFilter);
        if (!hitCat) return false;
      }
      if (dateFilter) {
        const matchesDay = r.pickupDay === dateFilter || r.dropDay === dateFilter;
        if (!matchesDay) return false;
      }
      if (scheduleFilter !== 'all') {
        const d = r._dispatch;
        if (!d) return false;
        if (scheduleFilter === 'pickup_today' && d.pickupBucket !== 'pickup_today_pending' && d.pickupBucket !== 'pickup_today_done') return false;
        if (scheduleFilter === 'delivery_today' && d.deliveryBucket !== 'delivery_today_pending' && d.deliveryBucket !== 'delivery_today_done' && d.deliveryBucket !== 'delivery_today_in_store') return false;
        if (scheduleFilter === 'pickup_delayed' && d.pickupBucket !== 'pickup_delayed') return false;
        if (scheduleFilter === 'delivery_delayed' && d.deliveryBucket !== 'delivery_delayed' && d.deliveryBucket !== 'delivery_in_store_delayed') return false;
        if (scheduleFilter === 'pickup_future' && d.pickupBucket !== 'pickup_future') return false;
        if (scheduleFilter === 'delivery_future' && d.deliveryBucket !== 'delivery_future' && d.deliveryBucket !== 'delivery_future_in_store') return false;
      }
      if (passOnly && !r._hasPass && !isSubscriptionRow(r)) return false;
      if (hideTestOrders && isTestOrderLike(r)) return false;

      if (channelFilter === 'subscription') {
        if (!isSubscriptionRow(r)) return false;
      } else if (channelFilter !== 'all') {
        if ((r.leadSource || 'other') !== channelFilter) return false;
      }

      if (riderFilter === 'unassigned') {
        if (scheduleFilter === 'pickup_today' || scheduleFilter === 'pickup_delayed' || scheduleFilter === 'pickup_future') {
          if (r._dispatch?.pickupRiderAssigned) return false;
        } else if (scheduleFilter === 'delivery_today' || scheduleFilter === 'delivery_delayed' || scheduleFilter === 'delivery_future') {
          if (r._dispatch?.deliveryRiderAssigned || r._dispatch?.isInStoreUnassignedDelivery) return false;
        } else if (r._riderInfo?.isAssigned) {
          return false;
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
  }, [enrichedRows, isSearching, searchIndex, searchTokens, statusTab, channelFilter, riderFilter, areaFilter, categoryFilter, scheduleFilter, dateFilter, passOnly, hideCancelled, hideTestOrders]);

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

  const selectedRow = useMemo(
    () => (selectedOrderId ? enrichedRows.find((r) => r.id === selectedOrderId) || null : null),
    [selectedOrderId, enrichedRows],
  );

  const activeExtraFilterCount = useMemo(() => (
    (categoryFilter !== 'all' ? 1 : 0)
    + (scheduleFilter !== 'all' ? 1 : 0)
    + (dateFilter ? 1 : 0)
    + (passOnly ? 1 : 0)
    + (!hideTestOrders ? 1 : 0)
    + (!hideCancelled ? 1 : 0)
    + (groupByRider ? 1 : 0)
  ), [categoryFilter, scheduleFilter, dateFilter, passOnly, hideTestOrders, hideCancelled, groupByRider]);

  const resetExtraFilters = () => {
    setCategoryFilter('all');
    setScheduleFilter('all');
    setDateFilter('');
    setPassOnly(false);
    setHideTestOrders(true);
    setHideCancelled(true);
    setGroupByRider(false);
  };

  const hasChildOverlayOpen = Boolean(
    editing
      || editingPayment
      || upgrading
      || rescheduling
      || delaying
      || assigning
      || editingDetails
      || changingStatus
      || cancelling,
  );

  const liveModalRow = (targetId) => enrichedRows.find((r) => r.id === targetId) || null;
  const liveEditing = editing && liveModalRow(editing.id);
  const liveEditingPayment = editingPayment && liveModalRow(editingPayment.id);

  return (
    <div style={{ color: 'var(--ck-text)' }}>
      {/* Compact Clickable Today & Schedule Top Boxes */}
      <div
        className="ck-card"
        style={{
          marginBottom: 12,
          padding: '12px 14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <StatusPill tone="blue" size="xs" label="LIVE" />
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>
              Today &amp; Schedule{riderFilter !== 'all' ? ` · ${riderFilter === 'unassigned' ? 'Unassigned' : riderFilter}` : ''}
            </span>
            <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', fontWeight: 500 }}>
              {enrichedRows.length} loaded ({statusCounts.active} active · {statusCounts.unassigned} unassigned)
            </span>
          </div>
          {(onOpenDispatch || navOpenDispatch) && (
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ fontSize: 11.5, padding: '5px 10px' }}
              onClick={() => triggerDispatch(scheduleFilter !== 'all' ? scheduleFilter : 'pickup_today', riderFilter === 'unassigned' ? UNASSIGNED_RIDER_KEY : (dispatchRiderIndex.byName.get(String(riderFilter).toLowerCase().trim())?.id || 'all'))}
            >
              Per-Rider Breakdown <ArrowRight size={12} />
            </button>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 8 }}>
          {[
            { id: 'pickup_today', label: 'Pickups Today', val: dispatchKpis.pickupTodayTotal, sub: `${dispatchKpis.pickupTodayPending} left · ${dispatchKpis.pickupTodayDone} done`, color: 'var(--ck-accent-2)' },
            { id: 'delivery_today', label: 'Deliveries Today', val: dispatchKpis.deliveryTodayRiderTotal, sub: `${dispatchKpis.deliveryTodayPending} left · ${dispatchKpis.deliveryTodayDone} done`, color: 'var(--ck-accent-2)' },
            { id: 'pickup_delayed', label: 'Pickups Delayed', val: dispatchKpis.pickupDelayed, sub: 'Overdue pickups', color: 'var(--ck-danger)' },
            { id: 'delivery_delayed', label: 'Deliveries Delayed', val: dispatchKpis.deliveryDelayed, sub: dispatchKpis.processingDelayed > 0 ? `${dispatchKpis.processingDelayed} in store` : 'Overdue deliveries', color: 'var(--ck-warn)' },
            { id: 'pickup_future', label: 'Upcoming Pickups', val: dispatchKpis.pickupFuture, sub: 'After today', color: 'var(--ck-violet)' },
            { id: 'delivery_future', label: 'Upcoming Deliveries', val: dispatchKpis.deliveryFutureTotal, sub: `${dispatchKpis.deliveryFuture} rdy · ${dispatchKpis.deliveryFutureInStore} store`, color: 'var(--ck-accent-2)' },
          ].map((b) => {
            const active = scheduleFilter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setScheduleFilter(active ? 'all' : b.id)}
                style={{
                  textAlign: 'left',
                  padding: '9px 11px',
                  borderRadius: 11,
                  border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border)'}`,
                  background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                  cursor: 'pointer',
                  transition: 'border-color 140ms var(--ck-ease), background 140ms var(--ck-ease)',
                }}
              >
                <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-dim)' }}>
                  {b.label}
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.2, color: active ? 'var(--ck-accent-2)' : b.color, marginTop: 2 }}>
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

      {/* Primary Single-Row Filter Bar + Collapsible Secondary Filters Tray */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ flex: '1 1 300px', position: 'relative' }}>
            <div className={`b2c-search-bar ${search ? 'has-query' : ''}`} style={{ marginBottom: 0 }}>
              <Search size={17} className="b2c-search-icon" />
              <input
                type="text"
                className="b2c-search-input"
                placeholder="Search #order, customer, phone, area, rider, bag… or type /all for everything"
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
                {dbLookup.loading ? (
                  <span className="b2c-search-pill">
                    <Loader2 size={12} className="spin" /> Searching DB…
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
                      : ' (Orders, B2B, Customers, Riders & Bags)'}
                  </span>
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', flexShrink: 0 }}>Enter</span>
              </button>
            )}
          </div>

          <select
            className="ck-input"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            aria-label="Filter by rider"
            style={{ width: 'auto', minWidth: 168, height: 40, padding: '0 10px', margin: 0, boxSizing: 'border-box' }}
          >
            <option value="all">All Riders ({enrichedRows.length})</option>
            <option value="unassigned">Unassigned ({statusCounts.unassigned})</option>
            {riderFilterOptions.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>

          <select
            className="ck-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter by canonical area"
            style={{ width: 'auto', minWidth: 150, height: 40, padding: '0 10px', margin: 0, boxSizing: 'border-box' }}
          >
            <option value="all">All Areas (19)</option>
            <option value="no_area">Unknown Area</option>
            {ALL_AREA_NAMES.map((areaName) => (
              <option key={areaName} value={areaName}>{areaName}</option>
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
                  background: filtersExpanded || activeExtraFilterCount > 0 ? 'rgba(255,255,255,0.22)' : 'var(--ck-accent-soft)',
                  color: filtersExpanded || activeExtraFilterCount > 0 ? '#ffffff' : 'var(--ck-accent-2)',
                }}
              >
                {activeExtraFilterCount}
              </span>
            )}
          </button>
        </div>

        {filtersExpanded && (
          <div
            className="ck-surface"
            style={{
              padding: '10px 12px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              alignItems: 'center',
              background: 'var(--ck-surface-2)',
              borderColor: 'var(--ck-border-strong)',
            }}
          >
            <select
              className="ck-input"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              style={{ width: 'auto', minWidth: 140, height: 34, padding: '0 10px', fontSize: 12, background: 'var(--ck-surface)' }}
            >
              <option value="all">All Categories</option>
              <option value="wash_fold">Wash &amp; Fold</option>
              <option value="wash_iron">Wash &amp; Iron</option>
              <option value="dry_clean">Dry Clean</option>
              <option value="iron">Iron Only</option>
              <option value="shoes">Shoes &amp; Bags</option>
            </select>
            <select
              className="ck-input"
              value={scheduleFilter}
              onChange={(e) => setScheduleFilter(e.target.value)}
              aria-label="Filter by pickup or delivery schedule"
              style={{ width: 'auto', minWidth: 162, height: 34, padding: '0 10px', fontSize: 12, background: 'var(--ck-surface)' }}
            >
              <option value="all">All Schedule</option>
              <option value="pickup_today">Pickups Today</option>
              <option value="delivery_today">Deliveries Today</option>
              <option value="pickup_delayed">Pickups Delayed</option>
              <option value="delivery_delayed">Deliveries Delayed</option>
              <option value="pickup_future">Upcoming Pickups</option>
              <option value="delivery_future">Upcoming Deliveries</option>
            </select>
            <input
              type="date"
              className="ck-input"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              aria-label="Filter by date"
              style={{ width: 'auto', height: 34, padding: '0 10px', fontSize: 12, background: 'var(--ck-surface)' }}
            />
            <button
              type="button"
              onClick={() => setPassOnly((v) => !v)}
              className={passOnly ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ height: 34, padding: '0 11px', fontSize: 12 }}
            >
              Sub / Pass
            </button>
            <button
              type="button"
              onClick={() => setGroupByRider((v) => !v)}
              className={groupByRider ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ height: 34, padding: '0 11px', fontSize: 12 }}
            >
              <Bike size={13} /> {groupByRider ? 'Grouped by Rider' : 'Group by Rider'}
            </button>
            <button
              type="button"
              onClick={() => setHideTestOrders((v) => !v)}
              className={hideTestOrders ? 'ck-btn-secondary' : 'ck-btn-primary'}
              style={{ height: 34, padding: '0 11px', fontSize: 12 }}
              title="Hide QA, demo, and test orders (ON by default)"
            >
              <EyeOff size={13} /> {hideTestOrders ? 'Test: Hidden' : 'Test: Shown'}
            </button>
            <button
              type="button"
              onClick={() => setHideCancelled((v) => !v)}
              className={hideCancelled ? 'ck-btn-secondary' : 'ck-btn-primary'}
              style={{ height: 34, padding: '0 11px', fontSize: 12 }}
            >
              {hideCancelled ? 'Cancelled: Hidden' : 'Cancelled: Shown'}
            </button>
            {activeExtraFilterCount > 0 && (
              <button
                type="button"
                className="ck-btn-ghost"
                onClick={resetExtraFilters}
                style={{ height: 34, padding: '0 10px', fontSize: 12, marginLeft: 'auto' }}
              >
                <X size={13} /> Reset filters
              </button>
            )}
          </div>
        )}
      </div>

      {dbLookup.error && <div className="form-error" style={{ marginBottom: 10 }}>{dbLookup.error}</div>}

      {/* Filter Chips: Lifecycle Status + Source Channel */}
      <div className="b2c-filter-group" style={{ marginBottom: 14 }}>
        <div className="b2c-filter-row">
          <span className="b2c-filter-lbl">Stage</span>
          <div className="chip-row scroll">
            {STATUS_TABS.filter((t) => t.id !== 'conflicts' || (statusCounts.conflicts > 0 || statusTab === 'conflicts')).map((t) => (
              <button
                key={t.id}
                type="button"
                className={`chip ${statusTab === t.id ? 'chip-active' : ''}`}
                style={
                  t.id === 'conflicts'
                    ? statusTab === 'conflicts'
                      ? { background: 'var(--ck-danger-solid)', borderColor: 'var(--ck-danger-solid)', color: '#ffffff' }
                      : { background: 'var(--ck-violet-soft)', borderColor: 'var(--ck-violet-border)', color: 'var(--ck-violet)', fontWeight: 800 }
                    : undefined
                }
                onClick={() => setStatusTab(t.id)}
              >
                {t.label} ({statusCounts[t.id] ?? 0})
              </button>
            ))}
          </div>
        </div>
        <div className="b2c-filter-row">
          <span className="b2c-filter-lbl">Source</span>
          <div className="chip-row scroll">
            {CHANNEL_FILTERS.map((ch) => (
              <button
                key={ch.id}
                type="button"
                className={`chip ${channelFilter === ch.id ? 'chip-active' : ''}`}
                onClick={() => setChannelFilter(ch.id)}
              >
                {ch.label}
              </button>
            ))}
          </div>
        </div>
      </div>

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
              ? 'Searched live and historical orders in Firestore. Try clearing stage, source, or rider filters or changing your query.'
              : hasMore
                ? 'Try clearing filters or loading older orders below.'
                : 'Try adjusting the stage, source, or rider filters.'
          }
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {(groupByRider ? groupedByRider : [['', filteredRows]]).map(([groupLabelName, groupItems]) => (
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

              <div className="ck-table-wrap">
                <table className="ck-table" style={{ minWidth: 960 }}>
                  <thead>
                    <tr>
                      <th>Order #</th>
                      <th>Customer &amp; Area</th>
                      <th style={{ textAlign: 'right' }}>Weight (kg)</th>
                      <th style={{ textAlign: 'right' }}>Pieces</th>
                      <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                      <th>UPI Status</th>
                      <th>Stage</th>
                      <th>Rider</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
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
                      const isPriority = Boolean(row.order?.isPriority || row.order?.priority);
                      const stageRaw = row._dispatch?.isDelivered
                        ? 'delivered'
                        : (row._dispatch?.statusLabel || row.orderStatus || 'pending');
                      const menuOpen = openMenuRowId === row.id;

                      return (
                        <tr
                          key={row.id}
                          onClick={() => {
                            setOpenMenuRowId(null);
                            setSelectedOrderId(row.id);
                          }}
                          style={{
                            cursor: 'pointer',
                            background: isSelected ? 'var(--ck-accent-soft)' : undefined,
                          }}
                        >
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                              {isConflict && <StatusPill tone="danger" size="xs" label="Conflict" />}
                              {isPriority && <Star size={12} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />}
                              {row._isNew && <StatusPill tone="blue" size="xs" label="New" />}
                            </div>
                            <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 3, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                              <span>{row._createdLabel || fmtDay(row.pickupDay) || '—'}</span>
                              {row._bagTags.slice(0, 3).map((code) => (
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
                              {row._bagTags.length > 3 && (
                                <span style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>+{row._bagTags.length - 3}</span>
                              )}
                            </div>
                          </td>

                          <td style={{ maxWidth: 260 }}>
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
                            <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 2 }}>
                              {row._area && (
                                <span style={{ color: 'var(--ck-accent-2)', fontWeight: 600 }}>{row._area}</span>
                              )}
                              {row._area && row.phone && <span>·</span>}
                              {row.phone && <span className="tabular">{maskPhone(row.phone, showRawPhone)}</span>}
                              {isPureStoreWalkIn(row.order) && (
                                <StatusPill tone="neutral" size="xs" label="Walk-In" />
                              )}
                            </div>
                          </td>

                          <td className="tabular" style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {row.kg > 0 ? fmtKg(row.kg) : (row.weightPending ? <span style={{ color: 'var(--ck-warn)', fontSize: 11.5 }}>Pending</span> : '—')}
                          </td>

                          <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {row.clothes > 0 ? `${row.clothes}` : '—'}
                          </td>

                          <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-text)', whiteSpace: 'nowrap' }}>
                            ₹{Math.round(Number(row.payment?.amount ?? 0)).toLocaleString('en-IN')}
                          </td>

                          <td style={{ whiteSpace: 'nowrap' }}>
                            <StatusPill tone={payPill.tone} size="xs" label={payPill.label} />
                          </td>

                          <td style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <StatusPill
                                status={stageRaw}
                                label={formatStatusLabel(stageRaw)}
                                tone={isOverdue ? 'danger' : undefined}
                                size="xs"
                              />
                            </div>
                          </td>

                          <td style={{ whiteSpace: 'nowrap' }}>
                            {row._riderInfo?.isAssigned ? (
                              <div>
                                <button
                                  type="button"
                                  className="ck-link-btn"
                                  style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}
                                  title="Open rider profile"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRider(row._riderInfo.riderId || row._riderInfo.name);
                                  }}
                                >
                                  {row._riderInfo.label || row._riderInfo.name || 'Assigned'}
                                </button>
                                {row._riderInfo.phone && (
                                  <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>
                                    {maskPhone(row._riderInfo.phone, showRawPhone)}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>Unassigned</span>
                            )}
                          </td>

                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap', position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <button
                                type="button"
                                className="ck-btn-secondary"
                                style={{ padding: '5px 9px', fontSize: 11.5 }}
                                onClick={() => triggerOrderEditor(row.id)}
                                title="Open Order Editor slide-over"
                              >
                                <Edit3 size={12} /> Edit
                              </button>
                              <button
                                type="button"
                                className="ck-btn-ghost"
                                style={{ padding: '5px 9px', fontSize: 11.5, color: 'var(--ck-accent-2)' }}
                                onClick={() => setSelectedOrderId(row.id)}
                                title="Open full controls"
                              >
                                <SlidersHorizontal size={12} />
                              </button>
                              <button
                                type="button"
                                className="ck-icon-btn"
                                style={{ width: 28, height: 28 }}
                                onClick={() => setOpenMenuRowId(menuOpen ? null : row.id)}
                                aria-label="More actions"
                              >
                                <MoreHorizontal size={14} />
                              </button>
                            </div>

                            {menuOpen && (
                              <div
                                style={{
                                  position: 'absolute',
                                  right: 14,
                                  top: 'calc(100% - 4px)',
                                  zIndex: 30,
                                  minWidth: 165,
                                  background: 'var(--ck-surface-2)',
                                  border: '1px solid var(--ck-border-strong)',
                                  borderRadius: 10,
                                  padding: 4,
                                  boxShadow: 'var(--ck-shadow-md)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                  textAlign: 'left',
                                }}
                              >
                                <button
                                  type="button"
                                  className="ck-store-opt"
                                  onClick={() => { setOpenMenuRowId(null); setAssigning(row); }}
                                >
                                  <span>Assign Rider</span>
                                </button>
                                <button
                                  type="button"
                                  className="ck-store-opt"
                                  onClick={() => { setOpenMenuRowId(null); setEditingPayment(row); }}
                                >
                                  <span>Edit Payment</span>
                                </button>
                                {onManageBags && (
                                  <button
                                    type="button"
                                    className="ck-store-opt"
                                    onClick={() => { setOpenMenuRowId(null); onManageBags(row); }}
                                  >
                                    <span>Manage Bags ({row._bagTags.length})</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="ck-store-opt"
                                  style={{ color: 'var(--ck-danger)' }}
                                  onClick={() => { setOpenMenuRowId(null); setCancelling(row); }}
                                >
                                  <span>Cancel Order</span>
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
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
          Showing {filteredRows.length} of {enrichedRows.length} loaded orders
          {hideTestOrders ? ' (test orders hidden)' : ''}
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

      {/* Portaled Order Controls SlideOverDrawer (zIndex 9150, below global CustomerDrawer 9250 & Sheets 9600) */}
      <SlideOverDrawer
        open={Boolean(selectedRow)}
        onClose={() => {
          if (!hasChildOverlayOpen) setSelectedOrderId(null);
        }}
        zIndex={9150}
        widthClass="max-w-[780px]"
        title={selectedRow ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <CustomerAvatar
              userId={selectedRow.order?.userId || selectedRow.order?.uid || ''}
              phone={selectedRow.phone}
              name={selectedRow.customer}
              size={30}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Order {selectedRow.globalOrderNumber ? `#${selectedRow.globalOrderNumber}` : `#${selectedRow.id.slice(-6).toUpperCase()}`} · {selectedRow.customer}
            </span>
          </span>
        ) : ''}
        subtitle={selectedRow ? [
          formatStatusLabel(selectedRow._dispatch?.isDelivered ? 'delivered' : (selectedRow._dispatch?.statusLabel || selectedRow.orderStatus || 'pending')),
          selectedRow._area,
          selectedRow.phone ? maskPhone(selectedRow.phone, showRawPhone) : '',
        ].filter(Boolean).join(' · ') : undefined}
        headerActions={selectedRow ? (
          <button
            type="button"
            className="ck-btn-secondary"
            style={{ padding: '5px 10px', fontSize: 11.5 }}
            onClick={() => openCustomer({
              userId: selectedRow.order?.userId || selectedRow.order?.uid || '',
              name: selectedRow.customer,
              phone: selectedRow.phone,
              address: selectedRow.address || '',
              orderId: selectedRow.id,
              order: selectedRow.order,
            })}
          >
            <User size={13} /> Customer Dossier
          </button>
        ) : null}
      >
        {selectedRow && (
          <OrderRow
            row={selectedRow}
            showRawPhone={showRawPhone}
            highlight={selectedRow.id === focusId}
            isJustEdited={selectedRow.id === lastEditedId}
            searchMatch={null}
            searchTokens={null}
            onOpenCustomer={openCustomer}
            onEdit={setEditing}
            onCancel={setCancelling}
            onEditPayment={setEditingPayment}
            onUpgrade={(row, upgrade) => setUpgrading({ id: row.id, upgrade })}
            onReschedule={setRescheduling}
            onDelay={setDelaying}
            onAssign={setAssigning}
            onEditDetails={setEditingDetails}
            onChangeStatus={setChangingStatus}
            onManageBags={(row) => {
              setSelectedOrderId(null);
              onManageBags?.(row);
            }}
            onOpenOrderEditor={(row) => {
              setSelectedOrderId(null);
              triggerOrderEditor(row?.id || row);
            }}
          />
        )}
      </SlideOverDrawer>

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
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails')}
        />
      )}
    </div>
  );
}
