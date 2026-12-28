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
import { RollingNumber, StatusPill, formatStatusLabel } from '../ui';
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
import { EmptyState, fmtDay, shiftDay } from './shared';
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
      return { label: `WALK-IN · COLLECTED ${dayTag}`, bg: '#e0f2fe', fg: '#075985', border: '#7dd3fc' };
    }
    if (targetWalkIn === 'walkin_ready') {
      return { label: 'WALK-IN · READY AT STORE', bg: '#1d4ed8', fg: '#ffffff', border: '#1e40af' };
    }
    return { label: 'WALK-IN · IN STORE', bg: '#dbeafe', fg: '#1e3a8a', border: '#93c5fd' };
  }

  if (activeBucket === 'pickup_today' || (!targetDelivery && targetPickup?.startsWith('pickup_today'))) {
    if (targetPickup === 'pickup_today_done') {
      return { label: `PICKED UP ${dayTag}`, bg: '#dbeafe', fg: '#1e3a8a', border: '#93c5fd' };
    }
    if (item.isCustomerHold) {
      return { label: `HOLD · ${item.holdSubReasonLabel || 'Customer'}`, bg: '#eef2ff', fg: '#3730a3', border: '#c7d2fe' };
    }
    return { label: `PICKUP ${dayTag}`, bg: '#1d4ed8', fg: '#ffffff', border: '#1e40af' };
  }

  if (activeBucket === 'delivery_today' || (!targetPickup && targetDelivery?.startsWith('delivery_today'))) {
    if (targetDelivery === 'delivery_today_cleanup') {
      return { label: 'CLEANUP · OLD ORDER', bg: '#f1f5f9', fg: '#334155', border: '#94a3b8' };
    }
    if (targetDelivery === 'delivery_today_done') {
      return { label: `DELIVERED ${dayTag}`, bg: '#e0f2fe', fg: '#075985', border: '#7dd3fc' };
    }
    if (targetDelivery === 'delivery_today_in_store') {
      return { label: `IN STORE · DUE ${dayTag}`, bg: '#f1f5f9', fg: '#334155', border: '#cbd5e1' };
    }
    if (item.isCustomerHold) {
      return { label: `HOLD · ${item.holdSubReasonLabel || 'Customer'}`, bg: '#eef2ff', fg: '#3730a3', border: '#c7d2fe' };
    }
    return { label: `DELIVERY ${dayTag}`, bg: '#0284c7', fg: '#ffffff', border: '#0369a1' };
  }

  if (activeBucket === 'pickup_delayed' || targetPickup === 'pickup_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    return {
      label: d >= 1 ? `PICKUP DELAYED ${d}d` : 'PICKUP DELAYED',
      bg: '#be123c',
      fg: '#ffffff',
      border: '#9f1239',
    };
  }

  if (activeBucket === 'delivery_delayed' || targetDelivery === 'delivery_delayed' || targetDelivery === 'delivery_in_store_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    if (targetDelivery === 'delivery_in_store_delayed') {
      return {
        label: d >= 1 ? `PROCESSING DELAYED ${d}d` : 'PROCESSING DELAYED',
        bg: '#b45309',
        fg: '#ffffff',
        border: '#92400e',
      };
    }
    return {
      label: d >= 1 ? `DELIVERY DELAYED ${d}d` : 'DELIVERY DELAYED',
      bg: '#c2410c',
      fg: '#ffffff',
      border: '#9a3412',
    };
  }

  if (activeBucket === 'pickup_future' || targetPickup === 'pickup_future') {
    return {
      label: `UPCOMING PICKUP · ${formatShortIstDate(item.pickupDay)}`,
      bg: '#eef2ff',
      fg: '#3730a3',
      border: '#c7d2fe',
    };
  }

  if (activeBucket === 'delivery_future' || targetDelivery === 'delivery_future' || targetDelivery === 'delivery_future_in_store') {
    const tag = targetDelivery === 'delivery_future_in_store' ? 'IN STORE · UPCOMING' : 'UPCOMING DELIVERY';
    return {
      label: `${tag} · ${formatShortIstDate(item.dropDay)}`,
      bg: '#dbeafe',
      fg: '#1e3a8a',
      border: '#93c5fd',
    };
  }

  return { label: item.statusLabel.toUpperCase(), bg: '#f1f5f9', fg: '#334155', border: '#cbd5e1' };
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
  const [busyActionId, setBusyActionId] = useState('');
  const [actionToast, setActionToast] = useState('');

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

  const showQuickToast = (msg) => {
    setActionToast(msg);
    setTimeout(() => setActionToast((cur) => (cur === msg ? '' : cur)), 4000);
  };

  const handleMarkWalkInCollected = async (item) => {
    if (!item?.id || busyActionId) return;
    if (!window.confirm(`Mark Store Walk-In ${item.orderNumber} (${item.customerName}) as Collected and free any linked jute bags?`)) return;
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
      showQuickToast(`${item.orderNumber} marked collected${boundBags.length > 0 ? ` · freed ${boundBags.length} bag(s)` : ''}.`);
    } catch (err) {
      window.alert(err?.message || 'Could not mark walk-in collected.');
    } finally {
      setBusyActionId('');
    }
  };

  const handleFreeStuckBags = async (item) => {
    const stuck = item?.stillBoundBags || [];
    if (!item?.id || stuck.length === 0 || busyActionId) return;
    if (!window.confirm(`Free ${stuck.length} still-bound bag(s) (${item.stillBoundBagCodes.join(', ')}) from delivered order ${item.orderNumber}?`)) return;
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
      showQuickToast(`Freed ${item.stillBoundBagCodes.join(', ')} from ${item.orderNumber}.`);
    } catch (err) {
      window.alert(err?.message || 'Could not free stuck bag(s).');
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

  const kpiCards = [
    {
      id: 'pickup_today',
      label: referenceDay === istToday ? 'Pickups Today' : `Pickups (${formatShortIstDate(referenceDay)})`,
      value: counts.pickupTodayTotal,
      sub: `${counts.pickupTodayPending} pending · ${counts.pickupTodayDone} done`,
      accent: '#1d4ed8',
      bg: '#eff6ff',
      border: '#93c5fd',
    },
    {
      id: 'delivery_today',
      label: referenceDay === istToday ? 'Deliveries Today' : `Deliveries (${formatShortIstDate(referenceDay)})`,
      value: counts.deliveryTodayRiderTotal,
      sub: `${counts.deliveryTodayActiveNonHold} active · ${counts.deliveryTodayDone} done${counts.deliveryTodayHolds > 0 ? ` · ${counts.deliveryTodayHolds} hold` : ''}${counts.deliveryTodayInStore > 0 ? ` · +${counts.deliveryTodayInStore} in store` : ''}${counts.deliveryTodayCleanup > 0 ? ` · ${counts.deliveryTodayCleanup} cleanup` : ''}`,
      accent: '#0284c7',
      bg: '#f0f9ff',
      border: '#7dd3fc',
    },
    {
      id: 'pickup_delayed',
      label: 'Pickups Delayed',
      value: counts.pickupDelayed,
      sub: 'P0 overdue pickups',
      accent: '#be123c',
      bg: '#fff1f2',
      border: '#fda4af',
    },
    {
      id: 'delivery_delayed',
      label: 'Deliveries Delayed',
      value: counts.deliveryDelayed,
      sub: counts.processingDelayed > 0
        ? `Delivery leg · +${counts.processingDelayed} in store`
        : 'Overdue delivery leg',
      accent: '#c2410c',
      bg: '#fff7ed',
      border: '#fdba74',
    },
    {
      id: 'pickup_future',
      label: 'Upcoming Pickups',
      value: counts.pickupFuture,
      sub: `After ${formatShortIstDate(referenceDay)}`,
      accent: '#4338ca',
      bg: '#eef2ff',
      border: '#c7d2fe',
    },
    {
      id: 'delivery_future',
      label: 'Upcoming Deliveries',
      value: counts.deliveryFutureTotal,
      sub: `${counts.deliveryFuture} ready · ${counts.deliveryFutureInStore} in store`,
      accent: '#1e3a8a',
      bg: '#eff6ff',
      border: '#bfdbfe',
    },
    {
      id: 'store_walkins',
      label: 'Store Walk-Ins',
      value: counts.walkInActiveTotal,
      sub: `${counts.walkInReady} ready · ${counts.walkInInStore} in store · ${counts.walkInCollectedToday} collected`,
      accent: '#0b1329',
      bg: '#f8fafc',
      border: '#94a3b8',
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {/* Toolbar: Date Presets + Rider Filter + Area Filter + Search */}
      <div
        className="ck-card"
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
                background: 'var(--ck-surface)',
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
                style={{ border: 'none', background: 'transparent', fontSize: 12, fontWeight: 600, color: 'var(--ck-text)', outline: 'none' }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {unassignedCount > 0 && (
              <button
                type="button"
                className="ck-btn-primary"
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
        <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 2 }}>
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
          <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 200 }}>
            <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
            <input
              type="text"
              className="form-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search #order, customer, phone, area, bag, rider..."
              style={{ paddingLeft: 32, margin: 0, width: '100%' }}
            />
          </div>

          <select
            className="form-input"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            aria-label="Filter dispatch board by rider"
            style={{ width: 'auto', minWidth: 210, margin: 0, fontSize: 12.5, fontWeight: 700 }}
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
            className="form-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter dispatch board by area"
            style={{ width: 'auto', minWidth: 165, margin: 0, fontSize: 12.5, fontWeight: 700 }}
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
              className="btn-ghost"
              style={{ minHeight: 36, padding: '0 10px', fontSize: 12 }}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: '#1e3a8a', fontWeight: 700 }}>
            <span style={{ background: '#dbeafe', padding: '3px 10px', borderRadius: 999, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Bike size={12} /> Filtered to: {activeRiderLabel}
              <button
                type="button"
                onClick={() => setRiderFilter('all')}
                aria-label="Clear rider filter"
                style={{ border: 'none', background: 'transparent', color: '#1e3a8a', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
              >
                <X size={12} />
              </button>
            </span>
            <span style={{ color: '#64748b', fontWeight: 600 }}>
              Pickup cards match pickup rider · Delivery cards match delivery rider
            </span>
          </div>
        )}
      </div>

      {error && <div className="form-error">{error}</div>}
      {actionToast && (
        <div style={{ background: '#eff6ff', border: '1px solid #93c5fd', color: '#1e3a8a', borderRadius: 12, padding: '9px 14px', fontSize: 12.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
          <CheckCircle2 size={15} /> {actionToast}
        </div>
      )}

      {/* Interactive Scoreboard (RollingNumber) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: 10,
        }}
      >
        {kpiCards.map((c) => {
          const isActive = activeBucket === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => selectBucket(c.id)}
              className="ck-card"
              style={{
                textAlign: 'left',
                background: isActive ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                border: `1px solid ${isActive ? 'var(--ck-accent)' : 'var(--ck-border)'}`,
                padding: '12px 14px',
                cursor: 'pointer',
              }}
            >
              <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-dim)' }}>
                {c.label}
              </div>
              <div style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.15, marginTop: 4, color: isActive ? 'var(--ck-accent-2)' : 'var(--ck-text)' }}>
                {loading ? '…' : <RollingNumber value={c.value} />}
              </div>
              <div className="tabular" style={{ fontSize: 11, fontWeight: 500, marginTop: 3, color: 'var(--ck-text-muted)' }}>
                {c.sub}
              </div>
            </button>
          );
        })}
      </div>

      {/* Extra quick info row: All Matching + Customer Holds + In-Store note */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className={`chip ${activeBucket === 'all' ? 'chip-active' : ''}`}
            onClick={() => selectBucket('all')}
          >
            All Matching ({summary.baseFiltered.filter((x) => x.hasRelevantBucket).length})
          </button>
          {subFilters.map((sf) => (
            <button
              key={sf.id}
              type="button"
              onClick={() => setSubFilter(sf.id)}
              style={{
                padding: '6px 11px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                border: `1px solid ${subFilter === sf.id ? '#0b1329' : '#cbd5e1'}`,
                background: subFilter === sf.id ? '#0b1329' : '#ffffff',
                color: subFilter === sf.id ? '#93c5fd' : '#334155',
              }}
            >
              {sf.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {counts.customerHoldCount > 0 && (
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 800,
                padding: '4px 10px',
                borderRadius: 999,
                background: '#eef2ff',
                border: '1px solid #c7d2fe',
                color: '#3730a3',
              }}
              title="Customer holds are excluded from operational delayed counts"
            >
              {counts.customerHoldCount} Customer Hold{counts.customerHoldCount === 1 ? '' : 's'} (excluded from Ops Delays)
            </span>
          )}
          <span style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>
            Showing {visibleItems.length} order{visibleItems.length === 1 ? '' : 's'} · IST {fmtDay(referenceDay)}
          </span>
        </div>
      </div>

      {/* Per-Rider Breakdown Matrix */}
      {showRiderTable && !loading && (
        <div className="panel" style={{ overflow: 'hidden', border: '1px solid #bfdbfe' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '10px 14px',
              background: '#0b1329',
              color: '#f8fafc',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 800 }}>
              <Truck size={15} color="#93c5fd" />
              <span>Per-Rider Pickups &amp; Deliveries Breakdown</span>
            </div>
            <span style={{ fontSize: 11, color: '#bfdbfe', fontWeight: 600 }}>
              Click any rider name or number to filter orders below
            </span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12.5, minWidth: 740 }}>
              <thead>
                <tr style={{ background: '#eff6ff', borderBottom: '1px solid #bfdbfe', fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: '#1e3a8a' }}>
                  <th style={{ padding: '10px 12px' }}>Rider</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Pickups Today</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Deliveries Today</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Pickups Delayed</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Deliveries Delayed</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Upcoming Pickups</th>
                  <th style={{ padding: '10px 10px', textAlign: 'center' }}>Upcoming Deliveries</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Open Load</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: 18, textAlign: 'center', color: '#64748b', fontWeight: 600 }}>
                      No riders or orders found for this date.
                    </td>
                  </tr>
                ) : (
                  breakdown.rows.map((r) => {
                    const isUnassigned = r.riderId === UNASSIGNED_RIDER_KEY;
                    const isSelectedRider = riderFilter === r.riderId;
                    const cellBtnStyle = (val, color = '#0f172a', bg = 'transparent') => ({
                      border: 'none',
                      borderRadius: 7,
                      padding: '4px 9px',
                      minWidth: 36,
                      background: val > 0 ? bg : 'transparent',
                      color: val > 0 ? color : '#94a3b8',
                      fontWeight: val > 0 ? 800 : 600,
                      fontSize: 12.5,
                      cursor: val > 0 ? 'pointer' : 'default',
                    });

                    return (
                      <tr
                        key={r.riderId}
                        style={{
                          borderBottom: '1px solid #f1f5f9',
                          background: isSelectedRider
                            ? '#dbeafe'
                            : isUnassigned
                              ? '#fff1f2'
                              : '#ffffff',
                        }}
                      >
                        <td style={{ padding: '9px 12px' }}>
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
                              gap: 6,
                              fontWeight: 800,
                              fontSize: 12.5,
                              color: isUnassigned ? '#9f1239' : '#0f172a',
                            }}
                          >
                            <span>{r.riderName}</span>
                            {!isUnassigned && (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 800,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: r.onDuty ? '#dbeafe' : '#f1f5f9',
                                  color: r.onDuty ? '#1d4ed8' : '#64748b',
                                }}
                              >
                                {r.onDuty ? 'ON' : 'OFF'}
                              </span>
                            )}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsTodayTotal === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_today')}
                            style={cellBtnStyle(r.pickupsTodayTotal, '#1d4ed8', '#eff6ff')}
                            title="Filter to this rider's pickups today"
                          >
                            {r.pickupsTodayTotal}
                            {r.pickupsTodayTotal > 0 && (
                              <span style={{ display: 'block', fontSize: 10, fontWeight: 700, color: '#475569' }}>
                                {r.pickupsTodayPending}p / {r.pickupsTodayDone}d
                              </span>
                            )}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesTodayTotal === 0 && r.deliveriesTodayInStore === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_today')}
                            style={cellBtnStyle(r.deliveriesTodayTotal + r.deliveriesTodayInStore, '#0284c7', '#f0f9ff')}
                            title="Filter to this rider's deliveries today"
                          >
                            {r.deliveriesTodayTotal}
                            {(r.deliveriesTodayTotal > 0 || r.deliveriesTodayInStore > 0) && (
                              <span style={{ display: 'block', fontSize: 10, fontWeight: 700, color: '#475569' }}>
                                {r.deliveriesTodayPending}p / {r.deliveriesTodayDone}d{r.deliveriesTodayInStore > 0 ? ` +${r.deliveriesTodayInStore}s` : ''}
                              </span>
                            )}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsDelayed === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_delayed')}
                            style={cellBtnStyle(r.pickupsDelayed, '#be123c', '#fee2e2')}
                          >
                            {r.pickupsDelayed}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesDelayed === 0 && r.processingDelayed === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_delayed')}
                            style={cellBtnStyle(r.deliveriesDelayed, '#c2410c', '#ffedd5')}
                          >
                            {r.deliveriesDelayed}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.pickupsFuture === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'pickup_future')}
                            style={cellBtnStyle(r.pickupsFuture, '#4338ca', '#eef2ff')}
                          >
                            {r.pickupsFuture}
                          </button>
                        </td>

                        <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                          <button
                            type="button"
                            disabled={r.deliveriesFuture + r.deliveriesFutureInStore === 0}
                            onClick={() => selectRiderAndBucket(r.riderId, 'delivery_future')}
                            style={cellBtnStyle(r.deliveriesFuture + r.deliveriesFutureInStore, '#1e3a8a', '#dbeafe')}
                          >
                            {r.deliveriesFuture + r.deliveriesFutureInStore}
                          </button>
                        </td>

                        <td className="tabular" style={{ padding: '8px 12px', textAlign: 'center', fontWeight: 700, color: '#0b1329', minWidth: 96 }}>
                          <div>{r.totalOpen}</div>
                          {!isUnassigned && (
                            <div style={{ marginTop: 4, height: 5, borderRadius: 999, background: '#e2e8f0', overflow: 'hidden' }}>
                              <div
                                style={{
                                  height: '100%',
                                  width: `${Math.min(100, Math.round(((r.totalOpen || 0) / maxRiderOpen) * 100))}%`,
                                  background: '#1a8cff',
                                  borderRadius: 999,
                                  transition: 'width 320ms cubic-bezier(0.22, 0.8, 0.2, 1)',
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
                  <tr style={{ background: '#f8fafc', borderTop: '2px solid #93c5fd', fontWeight: 900, color: '#0b1329' }}>
                    <td style={{ padding: '10px 12px' }}>Total (Assigned + Unassigned)</td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#1d4ed8' }}>
                      {breakdown.totalRow.pickupsTodayTotal}
                      <span style={{ display: 'block', fontSize: 10, fontWeight: 700, color: '#475569' }}>
                        {breakdown.totalRow.pickupsTodayPending}p / {breakdown.totalRow.pickupsTodayDone}d
                      </span>
                    </td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#0284c7' }}>
                      {breakdown.totalRow.deliveriesTodayTotal}
                      <span style={{ display: 'block', fontSize: 10, fontWeight: 700, color: '#475569' }}>
                        {breakdown.totalRow.deliveriesTodayPending}p / {breakdown.totalRow.deliveriesTodayDone}d
                      </span>
                    </td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#be123c' }}>{breakdown.totalRow.pickupsDelayed}</td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#c2410c' }}>{breakdown.totalRow.deliveriesDelayed}</td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#4338ca' }}>{breakdown.totalRow.pickupsFuture}</td>
                    <td style={{ padding: '10px 10px', textAlign: 'center', color: '#1e3a8a' }}>{breakdown.totalRow.deliveriesFuture + breakdown.totalRow.deliveriesFutureInStore}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>{breakdown.totalRow.totalOpen}</td>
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
                padding: '8px 14px',
                background: '#eff6ff',
                borderTop: '1px solid #bfdbfe',
                fontSize: 11.5,
                color: '#1e3a8a',
                fontWeight: 700,
              }}
            >
              <span>
                In Store (Not Yet Assigned for Delivery):{' '}
                <strong>{breakdown.inStoreSummary.dueToday}</strong> due {formatShortIstDate(referenceDay)} ·{' '}
                <strong>{breakdown.inStoreSummary.future}</strong> upcoming
                {breakdown.inStoreSummary.processingDelayed > 0 && (
                  <> · <strong style={{ color: '#b45309' }}>{breakdown.inStoreSummary.processingDelayed}</strong> processing delayed</>
                )}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {breakdown.inStoreSummary.dueToday > 0 && (
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ fontSize: 11, padding: '3px 8px', minHeight: 26 }}
                    onClick={() => selectBucket('delivery_today', 'in_store')}
                  >
                    View Due Today
                  </button>
                )}
                {breakdown.inStoreSummary.future > 0 && (
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ fontSize: 11, padding: '3px 8px', minHeight: 26 }}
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
        <div className="loading-state">
          <Loader2 size={20} className="spin" />
          <span>Loading live pickup &amp; delivery counts…</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="No orders in this bucket"
          sub={riderFilter !== 'all' ? `No matching orders for ${activeRiderLabel}. Try switching buckets or clearing filters.` : 'Try another date, bucket, or area filter.'}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: groupByRider ? 16 : 10 }}>
          {(groupByRider ? groupedItems : [{ key: '__flat__', label: '', items: visibleItems }]).map((grp) => (
            <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                    <Bike size={14} color="#93c5fd" /> {grp.label}
                  </span>
                  <span style={{ borderRadius: 999, background: 'rgba(147,197,253,0.2)', color: '#bfdbfe', padding: '2px 9px', fontSize: 11, fontWeight: 800 }}>
                    {grp.items.length} order{grp.items.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              <div className="ops-cards">
                {grp.items.map((item) => {
                  const pill = getBucketPill(item, activeBucket, referenceDay, istToday);
                  const services = formatServicesInline(item.order);
                  const pSlot = formatSlot24h(item.pickupSlot);
                  const dSlot = formatSlot24h(item.dropSlot);
                  const isBusy = busyActionId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="card"
                      style={{
                        padding: 14,
                        border: `1.5px solid ${pill.border}`,
                        background: '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 9,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontFamily: 'Outfit, sans-serif', fontSize: 15.5, fontWeight: 900, color: '#0b1329' }}>
                            {item.orderNumber}
                          </span>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontSize: 10.5,
                              fontWeight: 800,
                              background: pill.bg,
                              color: pill.fg,
                            }}
                          >
                            {pill.label}
                          </span>
                          {item.isEmployeeOrder && (
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 999,
                                fontSize: 10,
                                fontWeight: 800,
                                background: '#eef2ff',
                                color: '#3730a3',
                                border: '1px solid #c7d2fe',
                              }}
                            >
                              EMPLOYEE · LOW PRIORITY{item.employeeName ? ` · ${item.employeeName}` : ''}
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: 11, fontWeight: 700, color: '#475569', background: '#f1f5f9', padding: '2px 8px', borderRadius: 6, textTransform: 'capitalize' }}>
                          {item.statusLabel}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 800, color: '#0f172a' }}>
                          <User size={13} color="#1d4ed8" /> {item.customerName}
                        </span>
                        {item.phone && (
                          <a
                            href={`tel:${item.phone}`}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12, color: '#1d4ed8', fontWeight: 700, textDecoration: 'none' }}
                          >
                            <Phone size={11} /> {item.phone}
                          </a>
                        )}
                      </div>

                      {(item.area || item.address) && (
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: '#475569', lineHeight: 1.35 }}>
                          <MapPin size={13} color="#2563eb" style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>
                            {item.area && (
                              <strong style={{ color: '#1e3a8a', background: '#dbeafe', padding: '1px 6px', borderRadius: 5, marginRight: 6, fontSize: 11 }}>
                                {item.area}
                              </strong>
                            )}
                            {item.address}
                          </span>
                        </div>
                      )}

                      {/* Schedule dates strip */}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 6,
                          background: '#eff6ff',
                          border: '1px solid #dbeafe',
                          borderRadius: 9,
                          padding: '6px 9px',
                          fontSize: 11,
                          color: '#1e3a8a',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <Clock size={11} /> Booked: <strong>{formatShortIstDateTime(item.bookedMs)}</strong>
                        </span>
                        <span>|</span>
                        <span>
                          Pickup: <strong>{formatShortIstDate(item.pickupDay)}</strong>
                          {pSlot ? ` (${pSlot})` : ''}
                          {item.actualPickedUpDay ? ` · Done ${formatShortIstDate(item.actualPickedUpDay)}` : ''}
                        </span>
                        <span>|</span>
                        <span>
                          Delivery: <strong>{formatShortIstDate(item.dropDay)}</strong>
                          {dSlot ? ` (${dSlot})` : ''}
                          {item.actualDeliveredDay ? ` · Done ${formatShortIstDate(item.actualDeliveredDay)}` : ''}
                        </span>
                      </div>

                      {/* Rider attribution pills / Store Walk-In pill */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 }}>
                        {item.isPureStoreWalkIn ? (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 9px',
                              borderRadius: 999,
                              background: '#f1f5f9',
                              border: '1px solid #94a3b8',
                              color: '#0b1329',
                              fontWeight: 800,
                            }}
                          >
                            <Store size={11} /> Store Counter Pickup · No Rider Needed
                          </span>
                        ) : (
                          <>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: item.pickupRiderAssigned ? '#eff6ff' : '#fff1f2',
                                border: `1px solid ${item.pickupRiderAssigned ? '#93c5fd' : '#fda4af'}`,
                                color: item.pickupRiderAssigned ? '#1e40af' : '#be123c',
                                fontWeight: 700,
                              }}
                            >
                              <Bike size={11} /> Pickup: {item.pickupRiderName}
                            </span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: item.deliveryRiderAssigned ? '#f0f9ff' : '#f8fafc',
                                border: `1px solid ${item.deliveryRiderAssigned ? '#7dd3fc' : '#cbd5e1'}`,
                                color: item.deliveryRiderAssigned ? '#0369a1' : '#475569',
                                fontWeight: 700,
                              }}
                            >
                              <CalendarClock size={11} /> Delivery: {item.deliveryRiderAssigned ? item.deliveryRiderName : (item.phase === 'processing' ? 'Pending Ready' : 'Unassigned')}
                            </span>
                          </>
                        )}
                        {item.bagCodes.length > 0 && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 999, background: '#1e3a8a', color: '#dbeafe', fontFamily: 'monospace', fontSize: 10.5, fontWeight: 800 }}>
                            <Package size={10} /> {item.bagCodes.join(', ')}
                          </span>
                        )}
                        {item.stillBoundBagCodes?.length > 0 && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 999, background: '#fffbeb', border: '1px solid #f59e0b', color: '#92400e', fontSize: 10.5, fontWeight: 800 }}>
                            <AlertTriangle size={11} /> Bag still bound: {item.stillBoundBagCodes.join(', ')}
                          </span>
                        )}
                      </div>

                      {services.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {services.slice(0, 4).map((svc, idx) => (
                            <span key={idx} style={{ fontSize: 10.5, fontWeight: 600, color: '#334155', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6, padding: '2px 7px' }}>
                              {svc}
                            </span>
                          ))}
                          {services.length > 4 && (
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b' }}>+{services.length - 4} more</span>
                          )}
                        </div>
                      )}

                      {item.delayInfo?.isOperationalDelay && (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 800, color: '#be123c' }}>
                          <AlertTriangle size={12} /> {item.delayInfo.delayText}
                        </div>
                      )}

                      {/* Actions */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 6, borderTop: '1px solid #f1f5f9' }}>
                        {item.isPureStoreWalkIn && !item.isDelivered && (
                          <button
                            type="button"
                            className="btn-verify"
                            disabled={isBusy}
                            style={{ fontSize: 11.5, padding: '5px 10px', minHeight: 30, background: '#0b1329', borderColor: '#0b1329' }}
                            onClick={() => handleMarkWalkInCollected(item)}
                          >
                            {isBusy ? <Loader2 size={12} className="spin" /> : <CheckCircle2 size={12} />} Mark Collected
                          </button>
                        )}
                        {!item.isPureStoreWalkIn && !item.isDelivered && (
                          <button
                            type="button"
                            className="btn-verify"
                            style={{ fontSize: 11.5, padding: '5px 10px', minHeight: 30 }}
                            onClick={() => setAssigningItem(item)}
                          >
                            <Bike size={12} /> {item.phase === 'delivery' ? (item.deliveryRiderAssigned ? 'Reassign Rider' : 'Assign Delivery Rider') : (item.pickupRiderAssigned ? 'Reassign Rider' : 'Assign Rider')}
                          </button>
                        )}
                        {item.isDelivered && item.stillBoundBags?.length > 0 && (
                          <button
                            type="button"
                            disabled={isBusy}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 11.5,
                              fontWeight: 800,
                              padding: '5px 10px',
                              minHeight: 30,
                              borderRadius: 8,
                              border: '1px solid #f59e0b',
                              background: '#fffbeb',
                              color: '#92400e',
                              cursor: 'pointer',
                            }}
                            onClick={() => handleFreeStuckBags(item)}
                          >
                            {isBusy ? <Loader2 size={12} className="spin" /> : <Package size={12} />} Free Bag{item.stillBoundBags.length > 1 ? 's' : ''}
                          </button>
                        )}
                        {onOpenOrderEditor && (
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ fontSize: 11.5, padding: '5px 10px', minHeight: 30 }}
                            onClick={() => onOpenOrderEditor(item.id)}
                          >
                            <FileEdit size={12} /> Editor
                          </button>
                        )}
                        {onManageBags && (
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ fontSize: 11.5, padding: '5px 10px', minHeight: 30 }}
                            onClick={() => onManageBags({ id: item.id, order: item.order })}
                          >
                            <Package size={12} /> Bags
                          </button>
                        )}
                        {onOpenOrder && (
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ fontSize: 11.5, padding: '5px 10px', minHeight: 30 }}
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
