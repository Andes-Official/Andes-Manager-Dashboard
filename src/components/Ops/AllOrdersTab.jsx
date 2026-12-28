import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import {
  Search, Loader2, Radio, Database, Bike, MapPin, Package, Phone, Clock,
  User, SlidersHorizontal, X, ChevronDown, Star, Sparkles, ArrowRight,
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
} from '../../firebase';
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
import { fmtDay, fmtKg, EmptyState, ReasonSheet, StatusBadge } from './shared';
import CustomerAvatar from './CustomerAvatar';
import CustomerDrawer from './CustomerDrawer';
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
    return { bg: '#fef2f2', color: '#dc2626', border: '#fecaca' };
  }
  if (bucket === 'closed') {
    return { bg: '#f1f5f9', color: '#334155', border: '#cbd5e1' };
  }
  if (bucket === 'delivery') {
    return { bg: '#eef2ff', color: '#4338ca', border: '#c7d2fe' };
  }
  if (bucket === 'store') {
    return { bg: '#f0f9ff', color: '#0369a1', border: '#bae6fd' };
  }
  if (bucket === 'pickup') {
    return { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
  }
  return { bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
}

function channelStyle(leadSource) {
  switch (leadSource) {
    case 'user_app':
      return { label: 'User App', bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' };
    case 'website':
      return { label: 'Website', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
    case 'whatsapp':
      return { label: 'WhatsApp', bg: '#f0f9ff', color: '#0369a1', border: '#bae6fd' };
    case 'walk_in':
      return { label: 'Walk In', bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
    case 'call':
      return { label: 'Phone Call', bg: '#f8fafc', color: '#334155', border: '#cbd5e1' };
    default:
      return { label: 'Other', bg: '#f1f5f9', color: '#475569', border: '#e2e8f0' };
  }
}

export default function AllOrdersTab({ focusId = null, onManageBags, onOpenGlobalSearch, onOpenOrderEditor, onOpenDispatch }) {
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
  const [selectedCustomer, setSelectedCustomer] = useState(null);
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
  }, [enrichedRows, isSearching, searchIndex, searchTokens, statusTab, channelFilter, riderFilter, areaFilter, categoryFilter, scheduleFilter, dateFilter, passOnly, hideCancelled]);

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

  const hasChildOverlayOpen = Boolean(
    editing
      || editingPayment
      || upgrading
      || rescheduling
      || delaying
      || assigning
      || editingDetails
      || changingStatus
      || cancelling
      || selectedCustomer,
  );

  // Esc closes Order Controls modal ONLY when no sub-sheet or drawer is open above it
  useEffect(() => {
    if (!selectedOrderId || hasChildOverlayOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setSelectedOrderId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedOrderId, hasChildOverlayOpen]);

  const liveModalRow = (targetId) => enrichedRows.find((r) => r.id === targetId) || null;
  const liveEditing = editing && liveModalRow(editing.id);
  const liveEditingPayment = editingPayment && liveModalRow(editingPayment.id);

  return (
    <div>
      {/* Compact Clickable Today & Schedule Top Boxes */}
      <div
        className="card"
        style={{
          marginBottom: 12,
          padding: '10px 12px',
          border: '1px solid #bfdbfe',
          background: '#ffffff',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="sv-live-pill"><Radio size={11} /> LIVE</span>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: '#0b1329' }}>
              Today &amp; Schedule{riderFilter !== 'all' ? ` · ${riderFilter === 'unassigned' ? 'Unassigned' : riderFilter}` : ''}
            </span>
            <span style={{ fontSize: 11.5, color: '#64748b', fontWeight: 600 }}>
              Click a box to filter · {enrichedRows.length} loaded ({statusCounts.active} active · {statusCounts.unassigned} unassigned)
            </span>
          </div>
          {onOpenDispatch && (
            <button
              type="button"
              className="btn-ghost"
              style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 28, borderColor: '#93c5fd', color: '#1d4ed8', background: '#eff6ff', fontWeight: 800 }}
              onClick={() => onOpenDispatch(scheduleFilter !== 'all' ? scheduleFilter : 'pickup_today', riderFilter === 'unassigned' ? UNASSIGNED_RIDER_KEY : (dispatchRiderIndex.byName.get(String(riderFilter).toLowerCase().trim())?.id || 'all'))}
            >
              Per-Rider Breakdown <ArrowRight size={12} />
            </button>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 8 }}>
          {[
            { id: 'pickup_today', label: 'Pickups Today', val: dispatchKpis.pickupTodayTotal, sub: `${dispatchKpis.pickupTodayPending} left · ${dispatchKpis.pickupTodayDone} done`, accent: '#1d4ed8', bg: '#eff6ff', border: '#93c5fd' },
            { id: 'delivery_today', label: 'Deliveries Today', val: dispatchKpis.deliveryTodayRiderTotal, sub: `${dispatchKpis.deliveryTodayPending} left · ${dispatchKpis.deliveryTodayDone} done`, accent: '#0284c7', bg: '#f0f9ff', border: '#7dd3fc' },
            { id: 'pickup_delayed', label: 'Pickups Delayed', val: dispatchKpis.pickupDelayed, sub: 'Overdue pickups', accent: '#be123c', bg: '#fff1f2', border: '#fda4af' },
            { id: 'delivery_delayed', label: 'Deliveries Delayed', val: dispatchKpis.deliveryDelayed, sub: dispatchKpis.processingDelayed > 0 ? `${dispatchKpis.processingDelayed} in store` : 'Overdue deliveries', accent: '#c2410c', bg: '#fff7ed', border: '#fdba74' },
            { id: 'pickup_future', label: 'Upcoming Pickups', val: dispatchKpis.pickupFuture, sub: 'After today', accent: '#4338ca', bg: '#eef2ff', border: '#c7d2fe' },
            { id: 'delivery_future', label: 'Upcoming Deliveries', val: dispatchKpis.deliveryFutureTotal, sub: `${dispatchKpis.deliveryFuture} rdy · ${dispatchKpis.deliveryFutureInStore} store`, accent: '#1e3a8a', bg: '#eff6ff', border: '#bfdbfe' },
          ].map((b) => {
            const active = scheduleFilter === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setScheduleFilter(active ? 'all' : b.id)}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  borderRadius: 11,
                  border: `${active ? 2 : 1}px solid ${active ? b.accent : b.border}`,
                  background: active ? b.accent : b.bg,
                  cursor: 'pointer',
                }}
              >
                <div style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.03em', color: active ? 'rgba(255,255,255,0.88)' : '#475569' }}>
                  {b.label}
                </div>
                <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: 21, fontWeight: 900, lineHeight: 1.15, color: active ? '#ffffff' : b.accent }}>
                  {dispatchFeed.loading ? '…' : b.val}
                </div>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: active ? 'rgba(255,255,255,0.9)' : '#64748b' }}>
                  {b.sub}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search Bar + Rider Dropdown */}
      <div
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'stretch',
          flexWrap: 'wrap',
          marginBottom: 12,
        }}
      >
        <div style={{ flex: '1 1 320px', position: 'relative' }}>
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
                    style={{ cursor: 'pointer', border: '1px solid #cbd5e1', background: '#f8fafc', padding: '2px 7px' }}
                    title="Type /all or press Ctrl+K to search everything"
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
                padding: '9px 12px', borderRadius: 10, border: '1px solid #bfdbfe', background: '#eff6ff',
                color: '#0f172a', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', textAlign: 'left',
                boxShadow: '0 8px 20px rgba(15,23,42,0.1)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 800, fontSize: 11.5, color: '#1d4ed8', background: '#dbeafe', padding: '1px 6px', borderRadius: 5 }}>/all</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Search everything{search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim()
                    ? ` for “${search.trim().replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim()}”`
                    : ' (Orders, B2B, Customers, Riders & Bags)'}
                </span>
              </span>
              <span style={{ fontSize: 10.5, color: '#64748b', flexShrink: 0 }}>Enter</span>
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="form-input"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            aria-label="Filter by rider"
            style={{ width: 'auto', minWidth: 180, margin: 0, height: 40, boxSizing: 'border-box' }}
          >
            <option value="all">All Riders ({enrichedRows.length})</option>
            <option value="unassigned">Unassigned Rider ({statusCounts.unassigned})</option>
            {riderFilterOptions.map((name) => (
              <option key={name} value={name}>Rider: {name}</option>
            ))}
          </select>
          <select
            className="form-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter by canonical area"
            style={{ width: 'auto', minWidth: 165, margin: 0, height: 40, boxSizing: 'border-box' }}
          >
            <option value="all">All Areas (19)</option>
            <option value="no_area">Unknown Area</option>
            {ALL_AREA_NAMES.map((areaName) => (
              <option key={areaName} value={areaName}>{areaName}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setGroupByRider((v) => !v)}
            className={`chip ${groupByRider ? 'chip-active' : ''}`}
            style={{
              height: 40,
              boxSizing: 'border-box',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 14px',
              ...(groupByRider ? { background: '#0b1329', borderColor: '#0b1329', color: '#93c5fd', fontWeight: 800 } : {}),
            }}
          >
            <Bike size={14} /> {groupByRider ? 'Grouped by Rider' : 'Group by Rider'}
          </button>
          <select
            className="form-input"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            style={{ width: 'auto', minWidth: 145, margin: 0, height: 40, boxSizing: 'border-box' }}
          >
            <option value="all">All Categories</option>
            <option value="wash_fold">Wash &amp; Fold</option>
            <option value="wash_iron">Wash &amp; Iron</option>
            <option value="dry_clean">Dry Clean</option>
            <option value="iron">Iron Only</option>
            <option value="shoes">Shoes &amp; Bags</option>
          </select>
          <select
            className="form-input"
            value={scheduleFilter}
            onChange={(e) => setScheduleFilter(e.target.value)}
            aria-label="Filter by pickup or delivery schedule"
            style={{ width: 'auto', minWidth: 170, margin: 0, height: 40, boxSizing: 'border-box' }}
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
            className="form-input"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="Filter by date"
            style={{ width: 'auto', margin: 0, height: 40, boxSizing: 'border-box' }}
          />
          <button
            type="button"
            onClick={() => setPassOnly((v) => !v)}
            className={`chip ${passOnly ? 'chip-active' : ''}`}
            style={{ height: 40, boxSizing: 'border-box', padding: '0 12px', display: 'inline-flex', alignItems: 'center' }}
          >
            Sub / Pass
          </button>
          <button
            type="button"
            onClick={() => setHideCancelled((v) => !v)}
            className={`chip ${hideCancelled ? 'chip-active' : ''}`}
            style={{
              height: 40,
              boxSizing: 'border-box',
              display: 'inline-flex',
              alignItems: 'center',
              padding: '0 14px',
              ...(hideCancelled ? { background: '#1e3a8a', borderColor: '#1e3a8a', color: '#dbeafe', fontWeight: 800 } : {}),
            }}
          >
            {hideCancelled ? 'Cancelled: Hidden' : 'Cancelled: Shown'}
          </button>
        </div>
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
                      ? { background: '#a21caf', borderColor: '#a21caf', color: '#fff' }
                      : { background: '#fdf4ff', borderColor: '#e879f9', color: '#a21caf', fontWeight: 800 }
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: groupByRider ? 16 : 10 }}>
          {(groupByRider ? groupedByRider : [['', filteredRows]]).map(([groupLabelName, groupItems]) => (
            <div key={groupLabelName || '__flat__'} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {groupByRider && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '9px 14px',
                    borderRadius: 12,
                    background: '#0b1329',
                    color: '#f8fafc',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 13 }}>
                    <Bike size={14} color="#93c5fd" /> {groupLabelName}
                  </span>
                  <span style={{ borderRadius: 999, background: 'rgba(147,197,253,0.2)', color: '#bfdbfe', padding: '2px 9px', fontSize: 11, fontWeight: 800 }}>
                    {groupItems.length} order{groupItems.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}
              {groupItems.map((row) => {
            const orderNum = row.globalOrderNumber
              ? `#${row.globalOrderNumber}`
              : `#${row.id.slice(-6).toUpperCase()}`;
            const ch = channelStyle(row.leadSource);
            const stStyle = statusBadgeStyle(row, row._bucket);
            const isSub = isSubscriptionRow(row);
            const isPriority = Boolean(row.order?.isPriority || row.order?.priority);
            const isSelected = selectedOrderId === row.id;

            return (
              <div
                key={row.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedOrderId(row.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedOrderId(row.id);
                  }
                }}
                className="card"
                style={{
                  padding: '14px 16px',
                  cursor: 'pointer',
                  border: isSelected
                    ? '1.5px solid #2563eb'
                    : row._isNew
                      ? '1.5px solid #3b82f6'
                      : '1px solid #e2e8f0',
                  background: row._isNew ? '#f8fbff' : '#ffffff',
                  transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {/* Row Top: Order # + Time + Where From + Status Badges + Controls Button */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontFamily: 'Outfit, sans-serif',
                        fontWeight: 800,
                        fontSize: 15,
                        color: '#0f172a',
                      }}
                    >
                      {orderNum}
                    </span>

                    {row.order?.conflictFlag && (
                      <span
                        className="badge"
                        title={row.order?.conflictReason || 'Bag conflict'}
                        style={{
                          background: '#a21caf',
                          color: '#ffffff',
                          border: '1px solid #c026d3',
                        }}
                      >
                        CONFLICT
                      </span>
                    )}

                    {row._isNew && (
                      <span
                        className="badge"
                        style={{
                          background: '#2563eb',
                          color: '#ffffff',
                          border: '1px solid #1d4ed8',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                        }}
                      >
                        <Sparkles size={10} /> NEW
                      </span>
                    )}

                    {isPriority && (
                      <span
                        className="badge"
                        style={{
                          background: '#fffbeb',
                          color: '#b45309',
                          border: '1px solid #fcd34d',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                        }}
                      >
                        <Star size={10} fill="#f59e0b" color="#d97706" /> Priority
                      </span>
                    )}

                    {row.order?.priorityAutoEscalated && (
                      <span
                        className="badge"
                        style={{ background: '#9f1239', color: '#ffffff', border: '1px solid #be123c' }}
                      >
                        AUTO-SLA{row.order?.priorityReason === 'sla_overdue' ? ' · OVERDUE' : row.order?.priorityReason === 'sla_warning' ? ' · WARN' : ''}
                      </span>
                    )}

                    {row.order?.slaApologyWhatsAppSent && (
                      <span
                        className="badge"
                        style={{ background: '#4338ca', color: '#eef2ff', border: '1px solid #6366f1' }}
                      >
                        WA SENT
                      </span>
                    )}

                    <span
                      className="badge"
                      style={{
                        background: ch.bg,
                        color: ch.color,
                        border: `1px solid ${ch.border}`,
                      }}
                    >
                      {ch.label}
                    </span>

                    {isPureStoreWalkIn(row.order) && (
                      <span
                        className="badge"
                        style={{
                          background: '#f1f5f9',
                          color: '#0b1329',
                          border: '1px solid #94a3b8',
                          fontWeight: 800,
                        }}
                      >
                        Store Walk-In
                      </span>
                    )}

                    {row.order?.isEmployeeOrder && (
                      <span
                        className="badge"
                        style={{
                          background: '#eef2ff',
                          color: '#3730a3',
                          border: '1px solid #c7d2fe',
                          fontWeight: 800,
                        }}
                      >
                        Employee · Low Priority
                      </span>
                    )}

                    {isSub && (
                      <span
                        className="badge"
                        style={{
                          background: '#eef2ff',
                          color: '#4338ca',
                          border: '1px solid #c7d2fe',
                        }}
                      >
                        Subscription
                      </span>
                    )}

                    {row.rewash?.isRewash && (
                      <span className="badge badge-rewash">Rewash</span>
                    )}

                    {row._createdLabel && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 11.5,
                          color: '#64748b',
                          fontWeight: 600,
                        }}
                      >
                        <Clock size={11} /> {row._createdLabel}
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span
                      className="badge"
                      style={{
                        background: stStyle.bg,
                        color: stStyle.color,
                        border: `1px solid ${stStyle.border}`,
                        fontWeight: 700,
                        textTransform: 'capitalize',
                      }}
                    >
                      {row._dispatch?.isDelivered ? 'Delivered' : (row._dispatch?.statusLabel || row.orderStatus || 'pending')}
                    </span>

                    <StatusBadge status={row.status} locked={row.locked} />

                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        color: '#1d4ed8',
                        fontSize: 12,
                        fontWeight: 700,
                      }}
                    >
                      <SlidersHorizontal size={12} /> Controls <ArrowRight size={12} />
                    </span>
                  </div>
                </div>

                {/* Row Body: Who Placed + Area, What Stuff Is Inside, Which Rider Assigned */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: 10,
                    paddingTop: 6,
                    borderTop: '1px solid #f1f5f9',
                  }}
                >
                  {/* 1. Customer & Where From */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Customer &amp; Location
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <User size={13} style={{ color: '#2563eb', flexShrink: 0 }} />
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: '#0f172a' }}>{row.customer}</span>
                      {row.phone && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12, color: '#475569' }}>
                          <Phone size={11} /> {row.phone}
                        </span>
                      )}
                    </div>
                    {(row._area || row.address) && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 6,
                          flexWrap: 'wrap',
                          fontSize: 12,
                          color: '#475569',
                          lineHeight: 1.35,
                        }}
                      >
                        {row._area && (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              borderRadius: 6,
                              border: '1px solid #93c5fd',
                              background: '#eff6ff',
                              color: '#1e3a8a',
                              padding: '1px 7px',
                              fontSize: 10.5,
                              fontWeight: 800,
                              flexShrink: 0,
                            }}
                          >
                            <MapPin size={10} /> {row._area}
                          </span>
                        )}
                        <span style={{ color: '#475569' }}>
                          {row.address || 'No address saved'}
                        </span>
                      </div>
                    )}
                    <div style={{ fontSize: 11.5, color: '#64748b' }}>
                      Pickup: <strong>{fmtDay(row.pickupDay) || '—'}</strong>
                      {row.pickupSlot ? ` (${formatSlot24h(row.pickupSlot)})` : ''}
                      {' · '}
                      Drop: <strong>{row.dropDay ? fmtDay(row.dropDay) : 'Standard'}</strong>
                    </div>
                  </div>

                  {/* 2. What Stuff Is Inside */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Items, Weight &amp; Bill
                    </div>
                    <div style={{ fontSize: 12.5, color: '#0f172a', fontWeight: 600, lineHeight: 1.4 }}>
                      {row._lineSummaries.length > 0
                        ? row._lineSummaries.join(' · ')
                        : <span style={{ color: '#94a3b8' }}>No items entered yet</span>}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                      {row.kg > 0 && <span style={{ color: '#334155', fontWeight: 700 }}>{fmtKg(row.kg)}</span>}
                      {row.clothes > 0 && <span style={{ color: '#475569' }}>{row.clothes} pcs</span>}
                      <span style={{ fontWeight: 800, color: '#0f172a' }}>₹{row.payment?.amount ?? 0}</span>
                      <span
                        className="badge"
                        style={
                          row.payment?.isPaid
                            ? { background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }
                            : { background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a' }
                        }
                      >
                        {row.payment?.isPaid ? `Paid (${row.payment.methodLabel})` : `Unpaid (${row.payment?.methodLabel || 'COD'})`}
                      </span>
                    </div>
                    {row._bagTags.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 2 }}>
                        <Package size={12} style={{ color: '#1e3a8a' }} />
                        {row._bagTags.map((tag) => (
                          <span
                            key={tag}
                            style={{
                              background: '#1e3a8a',
                              color: '#dbeafe',
                              borderRadius: 6,
                              padding: '1px 6px',
                              fontFamily: 'monospace',
                              fontSize: 11,
                              fontWeight: 800,
                            }}
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 3. Assigned Rider */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Assigned Rider
                    </div>
                    {row._riderInfo?.isAssigned ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Bike size={14} style={{ color: '#2563eb', flexShrink: 0 }} />
                        <span style={{ fontWeight: 700, fontSize: 13.5, color: '#0f172a' }}>
                          {row._riderInfo.label || row._riderInfo.name || 'Assigned Rider'}
                        </span>
                        {row._riderInfo.phone && (
                          <span style={{ fontSize: 12, color: '#64748b' }}>({row._riderInfo.phone})</span>
                        )}
                      </div>
                    ) : (
                      <div>
                        <span
                          className="badge"
                          style={{
                            background: '#fffbeb',
                            color: '#b45309',
                            border: '1px solid #fde68a',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontWeight: 700,
                          }}
                        >
                          <Bike size={12} /> Unassigned
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
            </div>
          ))}
        </div>
      )}

      {/* Pagination Footer to Browse Older Historical Orders */}
      <div
        style={{
          marginTop: 16,
          padding: '12px 14px',
          borderRadius: 12,
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <span style={{ fontSize: 12.5, color: '#475569', fontWeight: 600 }}>
          Showing {filteredRows.length} of {enrichedRows.length} loaded orders
        </span>
        {hasMore ? (
          <button
            type="button"
            className="btn-action-primary"
            style={{ padding: '8px 14px', fontSize: 12.5 }}
            disabled={loadingMore}
            onClick={handleLoadOlder}
          >
            {loadingMore ? <Loader2 size={14} className="spin" /> : <ChevronDown size={14} />}
            <span>{loadingMore ? 'Loading older orders…' : `Load Older Orders (+${PAGE_SIZE})`}</span>
          </button>
        ) : (
          <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>
            All loaded history reached
          </span>
        )}
      </div>

      {/* Click-to-Open Full Order Controls Modal (stacked below Sheet z=20 and CustomerDrawer z=40) */}
      {selectedRow && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Order controls"
          onClick={() => {
            if (!hasChildOverlayOpen) setSelectedOrderId(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 15,
            background: 'rgba(15, 23, 42, 0.45)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 920,
              maxHeight: '90vh',
              background: '#f8fafc',
              borderRadius: 20,
              border: '1px solid #cbd5e1',
              boxShadow: '0 24px 48px rgba(15, 23, 42, 0.25)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '14px 20px',
                background: '#ffffff',
                borderBottom: '1px solid #e2e8f0',
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                <CustomerAvatar
                  userId={selectedRow.order?.userId || selectedRow.order?.uid || ''}
                  phone={selectedRow.phone}
                  name={selectedRow.customer}
                  size={40}
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: 'Outfit, sans-serif', fontWeight: 800, fontSize: 16, color: '#0f172a' }}>
                    Order {selectedRow.globalOrderNumber ? `#${selectedRow.globalOrderNumber}` : `#${selectedRow.id.slice(-6).toUpperCase()}`} · {selectedRow.customer}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSelectedOrderId(null)}
                title="Close (Esc)"
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 16, overflowY: 'auto' }}>
              <OrderRow
                row={selectedRow}
                highlight={selectedRow.id === focusId}
                isJustEdited={selectedRow.id === lastEditedId}
                searchMatch={null}
                searchTokens={null}
                onOpenCustomer={setSelectedCustomer}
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
                onOpenOrderEditor={onOpenOrderEditor ? (row) => {
                  setSelectedOrderId(null);
                  onOpenOrderEditor(row?.id || row);
                } : undefined}
              />
            </div>
          </div>
        </div>
      )}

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
      {selectedCustomer && (
        <CustomerDrawer
          customer={selectedCustomer}
          categories={categoriesMap}
          onClose={() => setSelectedCustomer(null)}
        />
      )}
    </div>
  );
}
