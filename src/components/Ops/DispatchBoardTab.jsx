import React, { useEffect, useMemo, useState } from 'react';
import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Bike,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileEdit,
  Loader2,
  MapPin,
  Package,
  Phone,
  Search,
  Store,
  Table2,
  Truck,
  User,
  X,
} from 'lucide-react';
import { auth, db, maskPhone } from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { MetricFormulaEye, RollingNumber, StatusPill } from '../ui';
import { logManagerActivity } from '../../lib/staffActivityLog';
import useDispatchData from '../../hooks/useDispatchData';
import {
  buildCanonicalRiderIndex,
  classifyOrderForDispatch,
  DISPATCH_SUB_FILTERS,
  filterDispatchItems,
  summarizeDispatch,
  UNASSIGNED_RIDER_KEY,
} from '../../lib/dispatchTracker';
import { formatShortIstDate, formatShortIstDateTime, todayIstDay } from '../../lib/delayClassification';
import { ALL_AREA_NAMES } from '../../lib/puneAreas';
import { formatSlot24h } from '../../lib/timeFormat';
import { EmptyState, fmtDay, Sheet, shiftDay } from './shared';
import { AssignRiderSheet } from './B2CTab';

function formatServicesInline(order) {
  const out = [];
  if (Array.isArray(order?.services) && order.services.length > 0) {
    for (const s of order.services) {
      if (typeof s === 'string') out.push(s);
      else if (s && typeof s === 'object') {
        const name = s.serviceName || s.service || s.name || s.title || 'Service';
        const qty = s.quantity ?? s.pieces ?? s.count ?? s.weight;
        out.push(qty ? `${name} (${qty})` : name);
      }
    }
  } else if (order?.services && typeof order.services === 'object') {
    for (const [k, v] of Object.entries(order.services)) {
      const qty = typeof v === 'number' ? v : Number(v?.quantity ?? v?.qty ?? 0);
      out.push(qty > 0 ? `${k} × ${qty}` : k);
    }
  }
  return out;
}

function getBucketPill(item, activeBucket, referenceDay = '', istToday = '') {
  const isTodayRef = !referenceDay || !istToday || referenceDay === istToday;
  const dayTag = isTodayRef ? 'TODAY' : formatShortIstDate(referenceDay).toUpperCase();
  const targetPickup = item.pickupBucket;
  const targetDelivery = item.deliveryBucket;
  const targetWalkIn = item.walkInBucket;

  if (item.isPureStoreWalkIn || activeBucket === 'store_walkins') {
    if (targetWalkIn === 'walkin_collected_today' || item.isDelivered) {
      return {
        label: `WALK-IN · COLLECTED ${dayTag}`,
        bg: 'var(--ck-ok-soft)',
        fg: 'var(--ck-ok)',
        border: 'var(--ck-ok-border)',
        rail: 'ck-urgency-rail-emerald',
      };
    }
    if (targetWalkIn === 'walkin_ready') {
      return {
        label: 'WALK-IN · READY AT STORE',
        bg: 'var(--ck-accent)',
        fg: '#ffffff',
        border: 'var(--ck-accent-border)',
        rail: 'ck-urgency-rail-emerald',
      };
    }
    return {
      label: 'WALK-IN · IN STORE',
      bg: 'var(--ck-accent-soft)',
      fg: 'var(--ck-accent-2)',
      border: 'var(--ck-accent-border)',
      rail: 'ck-urgency-rail-emerald',
    };
  }

  if (activeBucket === 'pickup_today' || (!targetDelivery && targetPickup?.startsWith('pickup_today'))) {
    if (targetPickup === 'pickup_today_done') {
      return {
        label: `PICKED UP ${dayTag}`,
        bg: 'var(--ck-ok-soft)',
        fg: 'var(--ck-ok)',
        border: 'var(--ck-ok-border)',
        rail: 'ck-urgency-rail-emerald',
      };
    }
    if (item.isCustomerHold) {
      return {
        label: `HOLD · ${item.holdSubReasonLabel || 'Customer'}`,
        bg: 'var(--ck-violet-soft)',
        fg: 'var(--ck-violet)',
        border: 'var(--ck-violet-border)',
        rail: 'ck-urgency-rail-violet',
      };
    }
    return {
      label: `PICKUP ${dayTag}`,
      bg: 'var(--ck-accent)',
      fg: '#ffffff',
      border: 'var(--ck-accent-border)',
      rail: 'ck-urgency-rail-blue',
    };
  }

  if (activeBucket === 'delivery_today' || (!targetPickup && targetDelivery?.startsWith('delivery_today'))) {
    if (targetDelivery === 'delivery_today_cleanup') {
      return {
        label: 'CLEANUP · OLD ORDER',
        bg: 'var(--ck-surface-2)',
        fg: 'var(--ck-text-dim)',
        border: 'var(--ck-border-strong)',
        rail: 'ck-urgency-rail-sky',
      };
    }
    if (targetDelivery === 'delivery_today_done') {
      return {
        label: `DELIVERED ${dayTag}`,
        bg: 'var(--ck-ok-soft)',
        fg: 'var(--ck-ok)',
        border: 'var(--ck-ok-border)',
        rail: 'ck-urgency-rail-emerald',
      };
    }
    if (targetDelivery === 'delivery_today_in_store') {
      return {
        label: `IN STORE · DUE ${dayTag}`,
        bg: 'var(--ck-surface-2)',
        fg: 'var(--ck-text-dim)',
        border: 'var(--ck-border-strong)',
        rail: 'ck-urgency-rail-sky',
      };
    }
    if (item.isCustomerHold) {
      return {
        label: `HOLD · ${item.holdSubReasonLabel || 'Customer'}`,
        bg: 'var(--ck-violet-soft)',
        fg: 'var(--ck-violet)',
        border: 'var(--ck-violet-border)',
        rail: 'ck-urgency-rail-violet',
      };
    }
    return {
      label: `DELIVERY ${dayTag}`,
      bg: 'var(--ck-accent-soft)',
      fg: 'var(--ck-accent-2)',
      border: 'var(--ck-accent-border)',
      rail: 'ck-urgency-rail-sky',
    };
  }

  if (activeBucket === 'pickup_delayed' || targetPickup === 'pickup_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    return {
      label: d >= 1 ? `P0 · PICKUP DELAYED ${d}d` : 'P0 · PICKUP DELAYED',
      bg: 'var(--ck-danger-solid)',
      fg: '#ffffff',
      border: 'var(--ck-danger-border)',
      rail: 'ck-urgency-rail-rose',
    };
  }

  if (activeBucket === 'delivery_delayed' || targetDelivery === 'delivery_delayed' || targetDelivery === 'delivery_in_store_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    if (targetDelivery === 'delivery_in_store_delayed') {
      return {
        label: d >= 1 ? `PROCESSING DELAYED ${d}d` : 'PROCESSING DELAYED',
        bg: 'var(--ck-warn-soft)',
        fg: 'var(--ck-warn)',
        border: 'var(--ck-warn-border)',
        rail: 'ck-urgency-rail-amber',
      };
    }
    return {
      label: d >= 1 ? `DELIVERY DELAYED ${d}d` : 'DELIVERY DELAYED',
      bg: 'var(--ck-warn-soft)',
      fg: 'var(--ck-warn)',
      border: 'var(--ck-warn-border)',
      rail: 'ck-urgency-rail-amber',
    };
  }

  if (activeBucket === 'pickup_future' || targetPickup === 'pickup_future') {
    return {
      label: `UPCOMING PICKUP · ${formatShortIstDate(item.pickupDay)}`,
      bg: 'var(--ck-violet-soft)',
      fg: 'var(--ck-violet)',
      border: 'var(--ck-violet-border)',
      rail: 'ck-urgency-rail-violet',
    };
  }

  if (activeBucket === 'delivery_future' || targetDelivery === 'delivery_future' || targetDelivery === 'delivery_future_in_store') {
    const tag = targetDelivery === 'delivery_future_in_store' ? 'IN STORE · UPCOMING' : 'UPCOMING DELIVERY';
    return {
      label: `${tag} · ${formatShortIstDate(item.dropDay)}`,
      bg: 'var(--ck-accent-soft)',
      fg: 'var(--ck-accent-2)',
      border: 'var(--ck-accent-border)',
      rail: 'ck-urgency-rail-blue',
    };
  }

  return {
    label: item.statusLabel.toUpperCase(),
    bg: 'var(--ck-surface-2)',
    fg: 'var(--ck-text-dim)',
    border: 'var(--ck-border-strong)',
    rail: 'ck-urgency-rail-blue',
  };
}

function defaultSubFilterFor(bucketId) {
  if (bucketId === 'delivery_today') return 'rider';
  if (bucketId === 'delivery_delayed') return 'delivery_only';
  if (bucketId === 'store_walkins') return 'active';
  return 'all';
}

export default function DispatchBoardTab({
  initialBucket = 'pickup_today',
  initialRiderId = 'all',
  onInitialHandled,
  onOpenOrder,
  onOpenOrderEditor,
  onManageBags,
  isAdmin = false,
  isDeveloper = false,
}) {
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const { notify } = useConsoleNotice();
  const istToday = todayIstDay();
  const [referenceDay, setReferenceDay] = useState(istToday);
  const [activeBucket, setActiveBucket] = useState(initialBucket || 'pickup_today');
  const [subFilter, setSubFilter] = useState(() => defaultSubFilterFor(initialBucket || 'pickup_today'));
  const [riderFilter, setRiderFilter] = useState(initialRiderId || 'all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [includeDoneToday, setIncludeDoneToday] = useState(true);
  const [groupByRider, setGroupByRider] = useState(false);
  const [showRiderTable, setShowRiderTable] = useState(true);
  const [assigningItem, setAssigningItem] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [busyActionId, setBusyActionId] = useState('');

  useEffect(() => {
    if (initialBucket || initialRiderId) {
      if (initialBucket) {
        setActiveBucket(initialBucket);
        setSubFilter(defaultSubFilterFor(initialBucket));
      }
      if (initialRiderId) {
        setRiderFilter(initialRiderId);
      }
      onInitialHandled?.();
    }
  }, [initialBucket, initialRiderId, onInitialHandled]);

  const { orders, riders, liveBagsByOrderId, loading, error } = useDispatchData({
    referenceDay,
    enabled: true,
  });

  const riderIndex = useMemo(() => buildCanonicalRiderIndex(riders), [riders]);

  const classified = useMemo(() => {
    const out = [];
    for (const o of orders) {
      const c = classifyOrderForDispatch(o, {
        referenceDay,
        riderIndex,
        liveBagsByOrderId,
      });
      if (c) out.push(c);
    }
    return out;
  }, [orders, referenceDay, riderIndex, liveBagsByOrderId]);

  const summary = useMemo(
    () =>
      summarizeDispatch(classified, {
        riders,
        riderFilter,
        areaFilter,
        search,
        includeDoneToday,
      }),
    [classified, riders, riderFilter, areaFilter, search, includeDoneToday],
  );

  // Separate unfiltered breakdown for dropdown labels so rider totals always show accurately
  const dropdownSummary = useMemo(
    () =>
      summarizeDispatch(classified, {
        riders,
        riderFilter: 'all',
        areaFilter,
        search: '',
        includeDoneToday,
      }),
    [classified, riders, areaFilter, includeDoneToday],
  );

  const visibleItems = useMemo(
    () =>
      filterDispatchItems(summary.baseFiltered, {
        bucket: activeBucket,
        subFilter,
        riderFilter,
        includeDoneToday,
      }),
    [summary.baseFiltered, activeBucket, subFilter, riderFilter, includeDoneToday],
  );

  const groupedItems = useMemo(() => {
    if (!groupByRider) return [];
    const map = new Map();
    const isPickupView = activeBucket === 'pickup_today' || activeBucket === 'pickup_delayed' || activeBucket === 'pickup_future';
    const isDeliveryView = activeBucket === 'delivery_today' || activeBucket === 'delivery_delayed' || activeBucket === 'delivery_future';

    for (const item of visibleItems) {
      let key;
      let label;
      if (isPickupView) {
        key = item.pickupRiderKey;
        label = item.pickupRiderName;
      } else if (isDeliveryView) {
        if (item.isInStoreUnassignedDelivery) {
          key = '__in_store__';
          label = 'In Store (Not Yet Assigned for Delivery)';
        } else {
          key = item.deliveryRiderKey;
          label = item.deliveryRiderName;
        }
      } else {
        key = item.phase === 'pickup' ? item.pickupRiderKey : item.deliveryRiderKey;
        label = item.phase === 'pickup' ? item.pickupRiderName : item.deliveryRiderName;
      }
      if (!map.has(key)) map.set(key, { key, label, items: [] });
      map.get(key).items.push(item);
    }

    return [...map.values()].sort((a, b) => {
      if (a.key === UNASSIGNED_RIDER_KEY) return -1;
      if (b.key === UNASSIGNED_RIDER_KEY) return 1;
      if (a.key === '__in_store__') return 1;
      if (b.key === '__in_store__') return -1;
      return b.items.length - a.items.length || a.label.localeCompare(b.label);
    });
  }, [groupByRider, visibleItems, activeBucket]);

  const selectBucket = (bucketId, nextSub = null) => {
    setActiveBucket(bucketId);
    setSubFilter(nextSub ?? defaultSubFilterFor(bucketId));
  };

  const selectRiderAndBucket = (rId, bucketId, nextSub = null) => {
    setRiderFilter(rId);
    if (bucketId) {
      setActiveBucket(bucketId);
      setSubFilter(nextSub ?? defaultSubFilterFor(bucketId));
    }
  };

  const executeMarkWalkInCollected = async (item) => {
    if (!item?.id || busyActionId) return;
    setBusyActionId(item.id);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const boundBags = liveBagsByOrderId instanceof Map ? (liveBagsByOrderId.get(item.id) || []) : [];
      const deliveredIds = Array.from(new Set([
        ...(Array.isArray(item.order?.deliveredJuteBagIds) ? item.order.deliveredJuteBagIds : []),
        ...boundBags.map((b) => b.id),
      ]));
      const batch = writeBatch(db);
      const affectedSlots = new Map();
      for (const bag of boundBags) {
        batch.set(doc(db, 'jute_bags', bag.id), {
          status: 'unassigned',
          bag_stage: '',
          service_lane: null,
          slot_id: null,
          current_order_id: null,
          current_collection: null,
          current_customer_name: null,
          current_service: null,
          order_global_number: null,
          cloth_count: null,
          cloth_count_verified: null,
          verified_cloth_count: null,
          weight_kg: null,
          order_total_kg: null,
          order_total_pieces: null,
          service_breakdown: null,
          split_note: '',
          conflict_flag: false,
          conflict_reason: null,
          conflict_slot_id: null,
          conflict_order_id: null,
          awaiting_crate_return: true,
          updated_at: serverTimestamp(),
          updated_by: actorEmail,
        }, { merge: true });
        const slotId = String(bag.slot_id || '').trim().toUpperCase();
        if (slotId) {
          if (!affectedSlots.has(slotId)) affectedSlots.set(slotId, new Set());
          affectedSlots.get(slotId).add(bag.id);
        }
      }
      for (const [slotId, removeIds] of affectedSlots.entries()) {
        const sSnap = await getDoc(doc(db, 'dark_store_slots', slotId)).catch(() => null);
        if (sSnap?.exists()) {
          const cur = Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : [];
          const next = cur.filter((id) => !removeIds.has(id));
          batch.set(doc(db, 'dark_store_slots', slotId), { bagIds: next, usedUnits: next.length, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      batch.set(doc(db, 'cartdetails', item.id), {
        status: 'delivered',
        zoneStatus: 'delivered',
        deliveredAt: serverTimestamp(),
        deliveryCompletedAt: serverTimestamp(),
        deliveredMarkedAt: serverTimestamp(),
        completedAt: serverTimestamp(),
        deliverySource: 'store_walkin_pickup',
        juteBagsDelivered: true,
        juteBagsDeliveredAt: serverTimestamp(),
        deliveredJuteBagIds: deliveredIds,
        juteBagIds: [],
        deliveryJuteBagIds: [],
        readyBagIds: [],
        bags: [],
        lastUpdatedByManager: actorEmail,
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail,
      }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'walkin_marked_collected',
        details: `Marked store walk-in ${item.orderNumber} (${item.customerName}) collected; freed ${boundBags.length} bag(s)`,
        metadata: { orderId: item.id, freedBags: boundBags.map((b) => b.id) },
      });
      setConfirmAction(null);
      notify.success('Walk-in marked collected', {
        message: `${item.orderNumber} collected${boundBags.length > 0 ? ` · freed ${boundBags.length} bag(s)` : ''}.`,
      });
    } catch (err) {
      notify.error(err, {
        code: 'ANDES-DISPATCH-WALKIN',
        title: 'Could not mark walk-in collected',
        action: 'executeMarkWalkInCollected',
      });
    } finally {
      setBusyActionId('');
    }
  };

  const executeFreeStuckBags = async (item) => {
    const stuck = item?.stillBoundBags || [];
    if (!item?.id || stuck.length === 0 || busyActionId) return;
    setBusyActionId(item.id);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const deliveredIds = Array.from(new Set([
        ...(Array.isArray(item.order?.deliveredJuteBagIds) ? item.order.deliveredJuteBagIds : []),
        ...stuck.map((b) => b.id),
      ]));
      const batch = writeBatch(db);
      const affectedSlots = new Map();
      for (const bag of stuck) {
        batch.set(doc(db, 'jute_bags', bag.id), {
          status: 'unassigned',
          bag_stage: '',
          service_lane: null,
          slot_id: null,
          current_order_id: null,
          current_collection: null,
          current_customer_name: null,
          current_service: null,
          order_global_number: null,
          cloth_count: null,
          cloth_count_verified: null,
          verified_cloth_count: null,
          weight_kg: null,
          order_total_kg: null,
          order_total_pieces: null,
          service_breakdown: null,
          split_note: '',
          conflict_flag: false,
          conflict_reason: null,
          conflict_slot_id: null,
          conflict_order_id: null,
          awaiting_crate_return: true,
          updated_at: serverTimestamp(),
          updated_by: actorEmail,
        }, { merge: true });
        const slotId = String(bag.slot_id || '').trim().toUpperCase();
        if (slotId) {
          if (!affectedSlots.has(slotId)) affectedSlots.set(slotId, new Set());
          affectedSlots.get(slotId).add(bag.id);
        }
      }
      for (const [slotId, removeIds] of affectedSlots.entries()) {
        const sSnap = await getDoc(doc(db, 'dark_store_slots', slotId)).catch(() => null);
        if (sSnap?.exists()) {
          const cur = Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : [];
          const next = cur.filter((id) => !removeIds.has(id));
          batch.set(doc(db, 'dark_store_slots', slotId), { bagIds: next, usedUnits: next.length, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      batch.set(doc(db, 'cartdetails', item.id), {
        deliveredJuteBagIds: deliveredIds,
        juteBagIds: [],
        deliveryJuteBagIds: [],
        readyBagIds: [],
        juteBagsDelivered: true,
        juteBagsDeliveredAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail,
      }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'delivered_order_bags_freed',
        details: `Freed ${stuck.length} stuck bag(s) (${item.stillBoundBagCodes.join(', ')}) from delivered ${item.orderNumber}`,
        metadata: { orderId: item.id, freedBags: stuck.map((b) => b.id) },
      });
      setConfirmAction(null);
      notify.success('Stuck bag(s) freed', {
        message: `Released ${item.stillBoundBagCodes.join(', ')} from ${item.orderNumber}.`,
      });
    } catch (err) {
      notify.error(err, {
        code: 'ANDES-DISPATCH-FREEBAGS',
        title: 'Could not free stuck bag(s)',
        action: 'executeFreeStuckBags',
      });
    } finally {
      setBusyActionId('');
    }
  };

  const activeRiderLabel = useMemo(() => {
    if (riderFilter === 'all') return '';
    if (riderFilter === UNASSIGNED_RIDER_KEY) return 'Unassigned Only';
    const hit = dropdownSummary.breakdown.rows.find((r) => r.riderId === riderFilter);
    return hit?.riderName || 'Selected Rider';
  }, [riderFilter, dropdownSummary.breakdown.rows]);

  const { counts, breakdown } = summary;
  const subFilters = DISPATCH_SUB_FILTERS[activeBucket] || [];

  // STRICT 7-KPI SCOREBOARD PARITY (1-to-1 with DISPATCH_BUCKETS)
  const kpiCards = [
    {
      id: 'pickup_today',
      label: referenceDay === istToday ? 'Pickups Today' : `Pickups (${formatShortIstDate(referenceDay)})`,
      value: counts.pickupTodayTotal,
      sub: `${counts.pickupTodayPending} pending · ${counts.pickupTodayDone} done`,
      railClass: 'ck-urgency-rail-blue',
      accentText: 'var(--ck-accent-2)',
      formula: 'pickup_today_pending + (includeDoneToday ? pickup_today_done : 0)',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Excludes pure store walk-ins and cancelled/archived orders. Matches pickup rider only.',
    },
    {
      id: 'delivery_today',
      label: referenceDay === istToday ? 'Deliveries Today' : `Deliveries (${formatShortIstDate(referenceDay)})`,
      value: counts.deliveryTodayRiderTotal,
      sub: `${counts.deliveryTodayActiveNonHold} active · ${counts.deliveryTodayDone} done${counts.deliveryTodayHolds > 0 ? ` · ${counts.deliveryTodayHolds} hold` : ''}${counts.deliveryTodayInStore > 0 ? ` · +${counts.deliveryTodayInStore} in store` : ''}${counts.deliveryTodayCleanup > 0 ? ` · ${counts.deliveryTodayCleanup} cleanup` : ''}`,
      railClass: 'ck-urgency-rail-sky',
      accentText: 'var(--ck-accent-2)',
      formula: 'delivery_today_pending + (includeDoneToday ? delivery_today_done : 0)',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Rider delivery leg only. In-store unassigned orders and manual cleanups are shown separately in sub-filters.',
    },
    {
      id: 'pickup_delayed',
      label: 'Pickups Delayed',
      value: counts.pickupDelayed,
      sub: 'P0 overdue pickups',
      railClass: 'ck-urgency-rail-rose',
      accentText: 'var(--ck-danger)',
      formula: "count(phase === 'pickup' && category === 'pickup_delay' && !walkInDropOff)",
      source: 'delayClassification.classifyOrderDelay()',
      note: 'Customer holds and store walk-ins are excluded from P0 overdue pickup counts.',
    },
    {
      id: 'delivery_delayed',
      label: 'Deliveries Delayed',
      value: counts.deliveryDelayed,
      sub: counts.processingDelayed > 0
        ? `Delivery leg · +${counts.processingDelayed} in store`
        : 'Overdue delivery leg',
      railClass: 'ck-urgency-rail-amber',
      accentText: 'var(--ck-warn)',
      formula: "count(phase === 'delivery' && category === 'delivery_delay')",
      source: 'delayClassification.classifyOrderDelay()',
      note: 'Headline count tracks overdue delivery-leg orders only; processing delays appear in the sub-label and sub-filter.',
    },
    {
      id: 'pickup_future',
      label: 'Upcoming Pickups',
      value: counts.pickupFuture,
      sub: `After ${formatShortIstDate(referenceDay)}`,
      railClass: 'ck-urgency-rail-violet',
      accentText: 'var(--ck-violet)',
      formula: "count(phase === 'pickup' && pickupDay > referenceDay)",
      source: 'dispatchTracker.classifyOrderForDispatch()',
      note: 'Scheduled future pickups excluding pure store walk-ins.',
    },
    {
      id: 'delivery_future',
      label: 'Upcoming Deliveries',
      value: counts.deliveryFutureTotal,
      sub: `${counts.deliveryFuture} ready · ${counts.deliveryFutureInStore} in store`,
      railClass: 'ck-urgency-rail-blue',
      accentText: 'var(--ck-accent-2)',
      formula: 'delivery_future + delivery_future_in_store',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Combines future ready/assigned deliveries with future-due orders still in store.',
    },
    {
      id: 'store_walkins',
      label: 'Store Walk-Ins',
      value: counts.walkInActiveTotal,
      sub: `${counts.walkInReady} ready · ${counts.walkInInStore} in store · ${counts.walkInCollectedToday} collected`,
      railClass: 'ck-urgency-rail-emerald',
      accentText: 'var(--ck-ok)',
      formula: 'walkin_ready + walkin_in_store',
      source: 'isPureStoreWalkIn()',
      note: 'Counter drop-offs & self-pickups requiring no rider. Collected today is tracked separately.',
    },
  ];

  const isDayPreset = (day) => referenceDay === day;

  const maxRiderOpen = useMemo(
    () => Math.max(1, ...breakdown.rows.filter((x) => x.riderId !== UNASSIGNED_RIDER_KEY).map((x) => x.totalOpen || 0)),
    [breakdown.rows],
  );
  const unassignedCount = useMemo(() => {
    const u = breakdown.rows.find((r) => r.riderId === UNASSIGNED_RIDER_KEY);
    return u ? u.totalOpen : 0;
  }, [breakdown.rows]);

  const cellBtnStyle = (val, colorVar, bgVar, borderVar = 'transparent') => ({
    border: `1px solid ${val > 0 ? borderVar : 'transparent'}`,
    borderRadius: 8,
    padding: '4px 9px',
    minWidth: 38,
    background: val > 0 ? bgVar : 'transparent',
    color: val > 0 ? colorVar : 'var(--ck-text-muted)',
    fontWeight: val > 0 ? 700 : 500,
    fontSize: 12.5,
    fontFamily: 'var(--ck-font)',
    cursor: val > 0 ? 'pointer' : 'default',
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    lineHeight: 1.15,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {/* Toolbar: Date Presets + Rider Filter + Area Filter + Search */}
      <div
        className="ck-bento"
        style={{
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {[
              { id: 'yesterday', label: 'Yesterday', day: shiftDay(istToday, -1) },
              { id: 'today', label: 'Today', day: istToday },
              { id: 'tomorrow', label: 'Tomorrow', day: shiftDay(istToday, 1) },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                className={isDayPreset(p.day) ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
                onClick={() => setReferenceDay(p.day)}
              >
                {p.label}
              </button>
            ))}
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border-strong)',
                borderRadius: 10,
                padding: '5px 10px',
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--ck-text-dim)',
              }}
            >
              <Calendar size={13} style={{ color: 'var(--ck-accent-2)' }} />
              <input
                type="date"
                value={referenceDay}
                onChange={(e) => e.target.value && setReferenceDay(e.target.value)}
                aria-label="Dispatch reference date"
                style={{
                  border: 'none',
                  background: 'transparent',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--ck-text)',
                  outline: 'none',
                  fontFamily: 'var(--ck-font)',
                }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {unassignedCount > 0 && (
              <button
                type="button"
                className="ck-btn-danger"
                style={{ fontSize: 12, padding: '6px 12px' }}
                onClick={() => selectRiderAndBucket(UNASSIGNED_RIDER_KEY, 'all')}
              >
                Unassigned Queue ({unassignedCount})
              </button>
            )}
            <button
              type="button"
              className={includeDoneToday ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ fontSize: 12, padding: '6px 12px' }}
              onClick={() => setIncludeDoneToday((v) => !v)}
            >
              <CheckCircle2 size={12} /> {includeDoneToday ? 'Done Today: Shown' : 'Done Today: Hidden'}
            </button>
            <button
              type="button"
              className={groupByRider ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ fontSize: 12, padding: '6px 12px' }}
              onClick={() => setGroupByRider((v) => !v)}
            >
              <Bike size={12} /> {groupByRider ? 'Grouped by Rider' : 'Group by Rider'}
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ fontSize: 12, padding: '6px 12px' }}
              onClick={() => setShowRiderTable((v) => !v)}
            >
              <Table2 size={12} /> {showRiderTable ? 'Hide Rider Table' : 'Show Rider Table'}
              {showRiderTable ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>
        </div>

        {/* 19 Pune Area Chips Strip */}
        <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 2, scrollbarWidth: 'none' }}>
          <button
            type="button"
            className={areaFilter === 'all' ? 'ck-btn-primary' : 'ck-btn-ghost'}
            style={{ borderRadius: 999, padding: '4px 10px', fontSize: 11, flexShrink: 0 }}
            onClick={() => setAreaFilter('all')}
          >
            All Areas (19)
          </button>
          {ALL_AREA_NAMES.map((a) => (
            <button
              key={a}
              type="button"
              className={areaFilter === a ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ borderRadius: 999, padding: '4px 10px', fontSize: 11, flexShrink: 0 }}
              onClick={() => setAreaFilter(areaFilter === a ? 'all' : a)}
            >
              {a}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 0 }}>
            <Search
              size={14}
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ck-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="text"
              className="ck-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search #order, customer, phone, area, bag, rider..."
              style={{ paddingLeft: 34, margin: 0, width: '100%' }}
            />
          </div>

          <select
            className="ck-input"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            aria-label="Filter dispatch board by rider"
            style={{ width: 'auto', minWidth: 0, maxWidth: '100%', flex: '0 1 240px', margin: 0, fontSize: 12.5, fontWeight: 600 }}
          >
            <option value="all">
              All Riders (P: {dropdownSummary.counts.pickupTodayTotal} · D: {dropdownSummary.counts.deliveryTodayRiderTotal})
            </option>
            <option value={UNASSIGNED_RIDER_KEY}>
              Unassigned Only ({(() => {
                const u = dropdownSummary.breakdown.rows.find((r) => r.riderId === UNASSIGNED_RIDER_KEY);
                return u ? u.totalOpen : 0;
              })()} open)
            </option>
            {dropdownSummary.breakdown.rows
              .filter((r) => r.riderId !== UNASSIGNED_RIDER_KEY)
              .map((r) => (
                <option key={r.riderId} value={r.riderId}>
                  {r.riderName} (P:{r.pickupsTodayTotal} · D:{r.deliveriesTodayTotal} · Del:{r.pickupsDelayed + r.deliveriesDelayed})
                </option>
              ))}
          </select>

          <select
            className="ck-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter dispatch board by area"
            style={{ width: 'auto', minWidth: 0, maxWidth: '100%', flex: '0 1 175px', margin: 0, fontSize: 12.5, fontWeight: 600 }}
          >
            <option value="all">All Areas (19)</option>
            <option value="no_area">Unknown Area</option>
            {ALL_AREA_NAMES.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>

          {(riderFilter !== 'all' || areaFilter !== 'all' || search.trim()) && (
            <button
              type="button"
              className="ck-btn-ghost"
              style={{ padding: '7px 10px', fontSize: 12 }}
              onClick={() => {
                setRiderFilter('all');
                setAreaFilter('all');
                setSearch('');
              }}
            >
              <X size={13} /> Reset Filters
            </button>
          )}
        </div>

        {activeRiderLabel && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
            <span
              className="ck-pill ck-pill-sm ck-pill-blue"
              style={{ gap: 6, paddingRight: 6 }}
            >
              <Bike size={12} /> Filtered to: {activeRiderLabel}
              <button
                type="button"
                onClick={() => setRiderFilter('all')}
                aria-label="Clear rider filter"
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  padding: 0,
                  display: 'inline-flex',
                }}
              >
                <X size={12} />
              </button>
            </span>
            <span style={{ color: 'var(--ck-text-dim)', fontWeight: 500 }}>
              Pickup cards match pickup rider · Delivery cards match delivery rider
            </span>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '10px 14px',
            borderRadius: 12,
            background: 'var(--ck-danger-soft)',
            border: '1px solid var(--ck-danger-border)',
            color: 'var(--ck-danger)',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          {error}
        </div>
      )}

      {/* Interactive 7-KPI Scoreboard (strict 1-to-1 parity with Dispatch buckets) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(168px, 1fr))',
          gap: 10,
        }}
      >
        {kpiCards.map((c) => {
          const isActive = activeBucket === c.id;
          return (
            <div
              key={c.id}
              role="button"
              tabIndex={0}
              onClick={() => selectBucket(c.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  selectBucket(c.id);
                }
              }}
              className={`ck-bento ck-bento-interactive ${c.railClass}`}
              style={{
                textAlign: 'left',
                background: isActive ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                borderColor: isActive ? 'var(--ck-accent)' : 'var(--ck-border)',
                padding: '13px 14px',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.045em',
                    color: isActive ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {c.label}
                </span>
                <MetricFormulaEye
                  title={c.label}
                  formula={c.formula}
                  source={c.source}
                  note={c.note}
                />
              </div>
              <div
                style={{
                  fontSize: 27,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  letterSpacing: '-0.025em',
                  color: isActive ? 'var(--ck-accent-2)' : 'var(--ck-text)',
                }}
              >
                {loading ? '…' : <RollingNumber value={c.value} />}
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  color: c.value > 0 && (c.id === 'pickup_delayed' || c.id === 'delivery_delayed')
                    ? c.accentText
                    : 'var(--ck-text-muted)',
                  lineHeight: 1.35,
                }}
              >
                {c.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* Extra quick info row: All Matching + Sub-Filters + Customer Holds */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className={activeBucket === 'all' ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
            onClick={() => selectBucket('all')}
          >
            All Matching ({summary.baseFiltered.filter((x) => x.hasRelevantBucket).length})
          </button>
          {subFilters.map((sf) => {
            const active = subFilter === sf.id;
            return (
              <button
                key={sf.id}
                type="button"
                className={active ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{ borderRadius: 999, padding: '6px 11px', fontSize: 11.5 }}
                onClick={() => setSubFilter(sf.id)}
              >
                {sf.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {counts.customerHoldCount > 0 && (
            <span
              className="ck-pill ck-pill-sm ck-pill-violet"
              title="Customer holds are excluded from operational delayed counts"
            >
              {counts.customerHoldCount} Customer Hold{counts.customerHoldCount === 1 ? '' : 's'} (excluded from Ops Delays)
            </span>
          )}
          <span className="tabular" style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
            Showing {visibleItems.length} order{visibleItems.length === 1 ? '' : 's'} · IST {fmtDay(referenceDay)}
          </span>
        </div>
      </div>

      {/* Per-Rider Breakdown Matrix */}
      {showRiderTable && !loading && (
        <div className="ck-table-wrap">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '12px 16px',
              background: 'var(--ck-surface-2)',
              borderBottom: '1px solid var(--ck-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>
              <Truck size={15} style={{ color: 'var(--ck-accent-2)' }} />
              <span>Per-Rider Pickups &amp; Deliveries Breakdown</span>
              <MetricFormulaEye
                title="Active-Leg Rider Load"
                formula="Open Load = pickupsTodayPending + deliveriesTodayPending + pickupsDelayed + deliveriesDelayed + pickupsFuture + deliveriesFuture"
                source="buildRiderBreakdownRows()"
                note="Active legs only. Completed trips, manual cleanups, pure store walk-ins, and unassigned in-store orders are excluded from rider open load."
              />
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
              Click any rider or metric cell to filter below
            </span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="ck-table" style={{ minWidth: 760 }}>
              <thead>
                <tr>
                  <th>Rider</th>
                  <th style={{ textAlign: 'center' }}>Pickups Today</th>
                  <th style={{ textAlign: 'center' }}>Deliveries Today</th>
                  <th style={{ textAlign: 'center' }}>Pickups Delayed</th>
                  <th style={{ textAlign: 'center' }}>Deliveries Delayed</th>
                  <th style={{ textAlign: 'center' }}>Upcoming Pickups</th>
                  <th style={{ textAlign: 'center' }}>Upcoming Deliveries</th>
                  <th style={{ textAlign: 'center' }}>Active Open Load</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: 20, textAlign: 'center', color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                      No riders or orders found for this date.
                    </td>
                  </tr>
                ) : (
                  breakdown.rows.map((r) => {
                    const isUnassigned = r.riderId === UNASSIGNED_RIDER_KEY;
                    const isSelectedRider = riderFilter === r.riderId;
                    const hasDelayed = (r.pickupsDelayed + r.deliveriesDelayed) > 0;
                    const loadPct = Math.min(100, Math.round(((r.totalOpen || 0) / maxRiderOpen) * 100));

                    return (
                      <tr
                        key={r.riderId}
                        style={{
                          background: isSelectedRider
                            ? 'var(--ck-accent-soft)'
                            : isUnassigned
                              ? 'var(--ck-danger-soft)'
                              : 'transparent',
                        }}
                      >
                        <td>
                          <button
                            type="button"
                            onClick={() => setRiderFilter(isSelectedRider ? 'all' : r.riderId)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 7,
                              fontWeight: 700,
                              fontSize: 12.5,
                              fontFamily: 'var(--ck-font)',
                              color: isUnassigned ? 'var(--ck-danger)' : 'var(--ck-text)',
                            }}
                          >
                            <span>{r.riderName}</span>
                            {!isUnassigned && (
                              <StatusPill
                                tone={r.onDuty ? 'ok' : 'neutral'}
                                size="xs"
                                label={r.onDuty ? 'ON' : 'OFF'}
                              />
                            )}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsTodayTotal === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_today')}
                            style={cellBtnStyle(r.pickupsTodayTotal, 'var(--ck-accent-2)', 'var(--ck-accent-soft)', 'var(--ck-accent-border)')}
                            title="Filter to this rider's pickups today"
                          >
                            <span>{r.pickupsTodayTotal}</span>
                            {r.pickupsTodayTotal > 0 && (
                              <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                                {r.pickupsTodayPending}p / {r.pickupsTodayDone}d
                              </span>
                            )}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesTodayTotal === 0 && r.deliveriesTodayInStore === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_today')}
                            style={cellBtnStyle(r.deliveriesTodayTotal + r.deliveriesTodayInStore, 'var(--ck-accent-2)', 'var(--ck-accent-soft)', 'var(--ck-accent-border)')}
                            title="Filter to this rider's deliveries today"
                          >
                            <span>{r.deliveriesTodayTotal}</span>
                            {(r.deliveriesTodayTotal > 0 || r.deliveriesTodayInStore > 0) && (
                              <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                                {r.deliveriesTodayPending}p / {r.deliveriesTodayDone}d{r.deliveriesTodayInStore > 0 ? ` +${r.deliveriesTodayInStore}s` : ''}
                              </span>
                            )}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsDelayed === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_delayed')}
                            style={cellBtnStyle(r.pickupsDelayed, 'var(--ck-danger)', 'var(--ck-danger-soft)', 'var(--ck-danger-border)')}
                          >
                            {r.pickupsDelayed}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesDelayed === 0 && r.processingDelayed === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_delayed')}
                            style={cellBtnStyle(r.deliveriesDelayed, 'var(--ck-warn)', 'var(--ck-warn-soft)', 'var(--ck-warn-border)')}
                          >
                            {r.deliveriesDelayed}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsFuture === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_future')}
                            style={cellBtnStyle(r.pickupsFuture, 'var(--ck-violet)', 'var(--ck-violet-soft)', 'var(--ck-violet-border)')}
                          >
                            {r.pickupsFuture}
                          </button>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesFuture + r.deliveriesFutureInStore === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_future')}
                            style={cellBtnStyle(r.deliveriesFuture + r.deliveriesFutureInStore, 'var(--ck-accent-2)', 'var(--ck-accent-soft)', 'var(--ck-accent-border)')}
                          >
                            {r.deliveriesFuture + r.deliveriesFutureInStore}
                          </button>
                        </td>

                        <td className="tabular" style={{ textAlign: 'center', fontWeight: 700, color: 'var(--ck-text)', minWidth: 112 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: isUnassigned ? 0 : 4 }}>
                            <span style={{ fontSize: 12.5 }}>{r.totalOpen}</span>
                            {!isUnassigned && (
                              <span style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
                                {loadPct}%
                              </span>
                            )}
                          </div>
                          {!isUnassigned && (
                            <div
                              style={{
                                height: 6,
                                borderRadius: 999,
                                background: 'var(--ck-surface-2)',
                                border: '1px solid var(--ck-border)',
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  height: '100%',
                                  width: `${loadPct}%`,
                                  background: hasDelayed ? 'var(--ck-warn)' : 'var(--ck-accent)',
                                  borderRadius: 999,
                                  transition: 'width 280ms var(--ck-ease)',
                                }}
                              />
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}

                {breakdown.rows.length > 0 && (
                  <tr
                    style={{
                      background: 'var(--ck-surface-2)',
                      borderTop: '1px solid var(--ck-border-strong)',
                      fontWeight: 700,
                      color: 'var(--ck-text)',
                    }}
                  >
                    <td>Total (Assigned + Unassigned)</td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                      <div>{breakdown.totalRow.pickupsTodayTotal}</div>
                      <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                        {breakdown.totalRow.pickupsTodayPending}p / {breakdown.totalRow.pickupsTodayDone}d
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                      <div>{breakdown.totalRow.deliveriesTodayTotal}</div>
                      <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                        {breakdown.totalRow.deliveriesTodayPending}p / {breakdown.totalRow.deliveriesTodayDone}d
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-danger)' }}>{breakdown.totalRow.pickupsDelayed}</td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-warn)' }}>{breakdown.totalRow.deliveriesDelayed}</td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-violet)' }}>{breakdown.totalRow.pickupsFuture}</td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                      {breakdown.totalRow.deliveriesFuture + breakdown.totalRow.deliveriesFutureInStore}
                    </td>
                    <td style={{ textAlign: 'center', color: 'var(--ck-text)' }}>{breakdown.totalRow.totalOpen}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {(breakdown.inStoreSummary.dueToday > 0 || breakdown.inStoreSummary.future > 0 || breakdown.inStoreSummary.processingDelayed > 0) && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 16px',
                background: 'var(--ck-accent-soft)',
                borderTop: '1px solid var(--ck-accent-border)',
                fontSize: 11.5,
                color: 'var(--ck-text)',
                fontWeight: 600,
              }}
            >
              <span>
                In Store (Not Yet Assigned for Delivery):{' '}
                <strong>{breakdown.inStoreSummary.dueToday}</strong> due {formatShortIstDate(referenceDay)} ·{' '}
                <strong>{breakdown.inStoreSummary.future}</strong> upcoming
                {breakdown.inStoreSummary.processingDelayed > 0 && (
                  <> · <strong style={{ color: 'var(--ck-warn)' }}>{breakdown.inStoreSummary.processingDelayed}</strong> processing delayed</>
                )}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {breakdown.inStoreSummary.dueToday > 0 && (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => selectBucket('delivery_today', 'in_store')}
                  >
                    View Due Today
                  </button>
                )}
                {breakdown.inStoreSummary.future > 0 && (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => selectBucket('delivery_future', 'in_store')}
                  >
                    View Upcoming In Store
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filtered Order List */}
      {loading ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            padding: '56px 16px',
            color: 'var(--ck-text-dim)',
            fontSize: 13,
          }}
        >
          <Loader2 size={20} className="spin" style={{ color: 'var(--ck-accent-2)' }} />
          <span>Loading live pickup &amp; delivery counts…</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="No orders in this bucket"
          sub={riderFilter !== 'all' ? `No matching orders for ${activeRiderLabel}. Try switching buckets or clearing filters.` : 'Try another date, bucket, or area filter.'}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: groupByRider ? 16 : 12 }}>
          {(groupByRider ? groupedItems : [{ key: '__flat__', label: '', items: visibleItems }]).map((grp) => (
            <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {groupByRider && (
                <div
                  className="ck-bento"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    background: 'var(--ck-surface-2)',
                    borderColor: 'var(--ck-border-strong)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13, color: 'var(--ck-text)' }}>
                    <Bike size={14} style={{ color: 'var(--ck-accent-2)' }} /> {grp.label}
                  </span>
                  <span className="ck-pill ck-pill-xs ck-pill-blue">
                    {grp.items.length} order{grp.items.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))',
                  gap: 12,
                  alignItems: 'start',
                }}
              >
                {grp.items.map((item) => {
                  const pill = getBucketPill(item, activeBucket, referenceDay, istToday);
                  const services = formatServicesInline(item.order);
                  const pSlot = formatSlot24h(item.pickupSlot);
                  const dSlot = formatSlot24h(item.dropSlot);
                  const isBusy = busyActionId === item.id;
                  const displayPhone = item.phone ? (showRawPhone ? item.phone : maskPhone(item.phone)) : '';

                  return (
                    <div
                      key={item.id}
                      className={`ck-bento ck-bento-interactive ${pill.rail}`}
                      style={{
                        padding: 14,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                        minWidth: 0,
                      }}
                    >
                      {/* Top Header: Order #, P0 / Bucket Pill First, Status */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            className="tabular"
                            style={{
                              fontSize: 15,
                              fontWeight: 700,
                              letterSpacing: '-0.015em',
                              color: 'var(--ck-text)',
                            }}
                          >
                            {item.orderNumber}
                          </span>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 999,
                              fontSize: 10,
                              fontWeight: 700,
                              letterSpacing: '0.03em',
                              background: pill.bg,
                              color: pill.fg,
                              border: `1px solid ${pill.border}`,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {pill.label}
                          </span>
                          {item.isEmployeeOrder && (
                            <span className="ck-pill ck-pill-xs ck-pill-violet">
                              EMPLOYEE · LOW PRIORITY{item.employeeName ? ` · ${item.employeeName}` : ''}
                            </span>
                          )}
                        </div>
                        <StatusPill status={item.statusLabel} size="xs" />
                      </div>

                      {/* Customer & Phone */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 700, color: 'var(--ck-text)' }}>
                          <User size={13} style={{ color: 'var(--ck-accent-2)' }} /> {item.customerName}
                        </span>
                        {item.phone && (
                          <a
                            href={`tel:${item.phone}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 12,
                              color: 'var(--ck-accent-2)',
                              fontWeight: 600,
                              textDecoration: 'none',
                            }}
                          >
                            <Phone size={11} /> {displayPhone}
                          </a>
                        )}
                      </div>

                      {/* Area & Address */}
                      {(item.area || item.address) && (
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: 'var(--ck-text-dim)', lineHeight: 1.4 }}>
                          <MapPin size={13} style={{ color: 'var(--ck-accent-2)', flexShrink: 0, marginTop: 2 }} />
                          <span style={{ minWidth: 0, wordBreak: 'break-word' }}>
                            {item.area && (
                              <strong
                                style={{
                                  color: 'var(--ck-accent-2)',
                                  background: 'var(--ck-accent-soft)',
                                  border: '1px solid var(--ck-accent-border)',
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  marginRight: 6,
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                }}
                              >
                                {item.area}
                              </strong>
                            )}
                            {item.address}
                          </span>
                        </div>
                      )}

                      {/* Upfront Schedule Dates Strip (Booked / Pickup / Delivery) */}
                      <div
                        className="tabular"
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '5px 8px',
                          background: 'var(--ck-surface-2)',
                          border: '1px solid var(--ck-border)',
                          borderRadius: 10,
                          padding: '7px 10px',
                          fontSize: 11,
                          color: 'var(--ck-text-dim)',
                          lineHeight: 1.4,
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Clock size={11} style={{ color: 'var(--ck-text-muted)' }} /> Booked:{' '}
                          <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDateTime(item.bookedMs)}</strong>
                        </span>
                        <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                        <span>
                          Pickup: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(item.pickupDay)}</strong>
                          {pSlot ? ` (${pSlot})` : ''}
                          {item.actualPickedUpDay ? ` · Done ${formatShortIstDate(item.actualPickedUpDay)}` : ''}
                        </span>
                        <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                        <span>
                          Delivery: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(item.dropDay)}</strong>
                          {dSlot ? ` (${dSlot})` : ''}
                          {item.actualDeliveredDay ? ` · Done ${formatShortIstDate(item.actualDeliveredDay)}` : ''}
                        </span>
                      </div>

                      {/* Rider Attribution Pills + Bag Chips */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
                        {item.isPureStoreWalkIn ? (
                          <span className="ck-pill ck-pill-xs ck-pill-ok">
                            <Store size={11} /> Store Counter Pickup · No Rider Needed
                          </span>
                        ) : (
                          <>
                            <span
                              className={`ck-pill ck-pill-xs ${item.pickupRiderAssigned ? 'ck-pill-blue' : 'ck-pill-danger'}`}
                            >
                              <Bike size={11} /> Pickup: {item.pickupRiderName}
                            </span>
                            <span
                              className={`ck-pill ck-pill-xs ${item.deliveryRiderAssigned ? 'ck-pill-sky' : 'ck-pill-neutral'}`}
                            >
                              <CalendarClock size={11} /> Delivery:{' '}
                              {item.deliveryRiderAssigned
                                ? item.deliveryRiderName
                                : (item.phase === 'processing' ? 'Pending Ready' : 'Unassigned')}
                            </span>
                          </>
                        )}
                        {item.bagCodes.length > 0 && (
                          <span
                            className="ck-pill ck-pill-xs ck-pill-blue"
                            style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 700 }}
                          >
                            <Package size={10} /> {item.bagCodes.join(', ')}
                          </span>
                        )}
                        {item.stillBoundBagCodes?.length > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-warn">
                            <AlertTriangle size={11} /> Bag still bound: {item.stillBoundBagCodes.join(', ')}
                          </span>
                        )}
                      </div>

                      {services.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {services.slice(0, 4).map((svc, idx) => (
                            <span
                              key={idx}
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                color: 'var(--ck-text-dim)',
                                background: 'var(--ck-surface-2)',
                                border: '1px solid var(--ck-border)',
                                borderRadius: 6,
                                padding: '2px 7px',
                              }}
                            >
                              {svc}
                            </span>
                          ))}
                          {services.length > 4 && (
                            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)', alignSelf: 'center' }}>
                              +{services.length - 4} more
                            </span>
                          )}
                        </div>
                      )}

                      {item.delayInfo?.isOperationalDelay && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: 'var(--ck-danger)' }}>
                          <AlertTriangle size={12.5} /> {item.delayInfo.delayText}
                        </div>
                      )}

                      {/* 1-Tap Actions */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 8, borderTop: '1px solid var(--ck-border)' }}>
                        {item.isPureStoreWalkIn && !item.isDelivered && (
                          <button
                            type="button"
                            className="ck-btn-primary"
                            disabled={isBusy}
                            style={{ fontSize: 11.5, padding: '6px 10px' }}
                            onClick={() => setConfirmAction({ kind: 'walkin_collect', item })}
                          >
                            {isBusy ? <Loader2 size={12} className="spin" /> : <CheckCircle2 size={12} />} Mark Collected
                          </button>
                        )}
                        {!item.isPureStoreWalkIn && !item.isDelivered && (
                          <button
                            type="button"
                            className="ck-btn-primary"
                            style={{ fontSize: 11.5, padding: '6px 10px' }}
                            onClick={() => setAssigningItem(item)}
                          >
                            <Bike size={12} />{' '}
                            {item.phase === 'delivery'
                              ? (item.deliveryRiderAssigned ? 'Reassign Rider' : 'Assign Delivery Rider')
                              : (item.pickupRiderAssigned ? 'Reassign Rider' : 'Assign Rider')}
                          </button>
                        )}
                        {item.isDelivered && item.stillBoundBags?.length > 0 && (
                          <button
                            type="button"
                            className="ck-btn-secondary"
                            disabled={isBusy}
                            style={{
                              fontSize: 11.5,
                              padding: '6px 10px',
                              borderColor: 'var(--ck-warn-border)',
                              background: 'var(--ck-warn-soft)',
                              color: 'var(--ck-warn)',
                            }}
                            onClick={() => setConfirmAction({ kind: 'free_bags', item })}
                          >
                            {isBusy ? <Loader2 size={12} className="spin" /> : <Package size={12} />} Free Bag{item.stillBoundBags.length > 1 ? 's' : ''}
                          </button>
                        )}
                        {onOpenOrderEditor && (
                          <button
                            type="button"
                            className="ck-btn-ghost"
                            style={{ fontSize: 11.5, padding: '6px 10px' }}
                            onClick={() => onOpenOrderEditor(item.id)}
                          >
                            <FileEdit size={12} /> Editor
                          </button>
                        )}
                        {onManageBags && (
                          <button
                            type="button"
                            className="ck-btn-ghost"
                            style={{ fontSize: 11.5, padding: '6px 10px' }}
                            onClick={() => onManageBags({ id: item.id, order: item.order })}
                          >
                            <Package size={12} /> Bags
                          </button>
                        )}
                        {onOpenOrder && (
                          <button
                            type="button"
                            className="ck-btn-ghost"
                            style={{ fontSize: 11.5, padding: '6px 10px' }}
                            onClick={() => onOpenOrder(item.id)}
                          >
                            All Orders <ArrowRight size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Styled In-App Confirmation Modal (replaces window.confirm) */}
      {confirmAction && (
        <Sheet
          title={confirmAction.kind === 'walkin_collect' ? 'Confirm Walk-In Collection' : 'Free Still-Bound Bags'}
          onClose={() => !busyActionId && setConfirmAction(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                background: confirmAction.kind === 'walkin_collect' ? 'var(--ck-accent-soft)' : 'var(--ck-warn-soft)',
                border: `1px solid ${confirmAction.kind === 'walkin_collect' ? 'var(--ck-accent-border)' : 'var(--ck-warn-border)'}`,
                borderRadius: 12,
                padding: '12px 14px',
                fontSize: 13,
                color: 'var(--ck-text)',
                lineHeight: 1.5,
              }}
            >
              {confirmAction.kind === 'walkin_collect' ? (
                <>
                  Mark Store Walk-In <strong>{confirmAction.item.orderNumber}</strong> ({confirmAction.item.customerName}) as{' '}
                  <strong>Collected</strong> and free any linked jute bags back to the crate return queue?
                </>
              ) : (
                <>
                  Free <strong>{confirmAction.item.stillBoundBags?.length || 0}</strong> still-bound bag(s) (
                  <strong style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                    {(confirmAction.item.stillBoundBagCodes || []).join(', ')}
                  </strong>
                  ) from delivered order <strong>{confirmAction.item.orderNumber}</strong>?
                </>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="ck-btn-secondary"
                disabled={Boolean(busyActionId)}
                onClick={() => setConfirmAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={confirmAction.kind === 'walkin_collect' ? 'ck-btn-primary' : 'ck-btn-danger'}
                disabled={Boolean(busyActionId)}
                onClick={() => {
                  if (confirmAction.kind === 'walkin_collect') {
                    executeMarkWalkInCollected(confirmAction.item);
                  } else {
                    executeFreeStuckBags(confirmAction.item);
                  }
                }}
              >
                {busyActionId && <Loader2 size={13} className="spin" />}
                {confirmAction.kind === 'walkin_collect' ? 'Confirm Collected' : 'Confirm Free Bags'}
              </button>
            </div>
          </div>
        </Sheet>
      )}

      {assigningItem && (
        <AssignRiderSheet
          row={{
            id: assigningItem.id,
            order: assigningItem.order,
            globalOrderNumber: assigningItem.globalOrderNumber,
            customer: assigningItem.customerName,
            address: assigningItem.address,
          }}
          onClose={() => setAssigningItem(null)}
        />
      )}
    </div>
  );
}
