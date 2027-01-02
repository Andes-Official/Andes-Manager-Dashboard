import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Bike,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileEdit,
  LayoutGrid,
  List,
  Loader2,
  MapPin,
  Package,
  Phone,
  Search,
  Store,
  Table2,
  Truck,
  X,
  Zap,
} from 'lucide-react';
import { auth, db, maskPhone } from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { MetricFormulaEye, RollingNumber, SlideOverDrawer } from '../ui';
import VoiceSearchButton from '../ui/VoiceSearchButton';
import { logManagerActivity } from '../../lib/staffActivityLog';
import ManualDeliveryPaymentModal from './ManualDeliveryPaymentModal';
import { computeManualDeliveryPaymentPatch, getManualDeliveryDueState } from '../../lib/manualDeliveryPayment';
import useDispatchData from '../../hooks/useDispatchData';
import useMediaQuery from '../../hooks/useMediaQuery';
import useRenderWindow from '../../hooks/useRenderWindow';
import {
  buildCanonicalRiderIndex,
  classifyOrderForDispatch,
  filterDispatchItems,
  formatDispatchSchedule,
  getDispatchSubFilters,
  getRiderDispatchOrders,
  summarizeDispatch,
  UNASSIGNED_RIDER_KEY,
} from '../../lib/dispatchTracker';
import {
  cleanServiceName,
  getPriorityMeta,
  humanizeOrderStatus,
  isActivePriorityOrder,
} from '../../lib/orders';
import { getOrderPartialMeta, fmtInrPlain } from '../../lib/partialDelivery';
import { formatShortIstDate, formatShortIstDateTime, todayIstDay } from '../../lib/delayClassification';
import { ALL_AREA_NAMES } from '../../lib/puneAreas';
import { formatSlot24h } from '../../lib/timeFormat';
import { EmptyState, fmtDay, Sheet, shiftDay } from './shared';
import { AssignRiderSheet } from './OrderActionSheets';

function formatServicesInline(order, verification = null) {
  const out = [];
  const src = (Array.isArray(verification?.lines) && verification.lines.length > 0)
    ? verification.lines
    : (Array.isArray(verification?.services) && verification.services.length > 0)
      ? verification.services
      : (Array.isArray(order?.verifiedServices) && order.verifiedServices.length > 0)
        ? order.verifiedServices
        : order?.services;
  if (Array.isArray(src) && src.length > 0) {
    for (const s of src) {
      if (typeof s === 'string') out.push(cleanServiceName(s));
      else if (s && typeof s === 'object') {
        const name = cleanServiceName(s.serviceName || s.service || s.name || s.title || 'Service');
        const qty = s.quantity ?? s.qty ?? s.pieces ?? s.count ?? s.weight;
        out.push(qty ? `${name} × ${qty}` : name);
      }
    }
  } else if (src && typeof src === 'object') {
    for (const [k, v] of Object.entries(src)) {
      const qty = typeof v === 'number' ? v : Number(v?.quantity ?? v?.qty ?? 0);
      const label = cleanServiceName(k);
      out.push(qty > 0 ? `${label} × ${qty}` : label);
    }
  }
  return out;
}

function getBucketMeta(item, activeBucket, referenceDay = '', istToday = '') {
  const isTodayRef = !referenceDay || !istToday || referenceDay === istToday;
  const dayTag = isTodayRef ? 'Today' : formatShortIstDate(referenceDay);
  const targetPickup = item.pickupBucket;
  const targetDelivery = item.deliveryBucket;
  const targetWalkIn = item.walkInBucket;

  if (item.isPureStoreWalkIn || activeBucket === 'store_walkins') {
    if (targetWalkIn === 'walkin_collected_today' || item.isDelivered) {
      return { label: `Walk-in · Collected ${dayTag}`, dotClass: 'ck-dot-ok', fg: 'var(--ck-ok)' };
    }
    if (targetWalkIn === 'walkin_ready') {
      return { label: 'Walk-in · Ready', dotClass: 'ck-dot-ok', fg: 'var(--ck-ok)' };
    }
    return { label: 'Walk-in · In Store', dotClass: 'ck-dot-blue', fg: 'var(--ck-text-dim)' };
  }

  if (activeBucket === 'pickup_today' || (!targetDelivery && targetPickup?.startsWith('pickup_today'))) {
    if (targetPickup === 'pickup_today_done') {
      return { label: `Picked up ${dayTag}`, dotClass: 'ck-dot-ok', fg: 'var(--ck-ok)' };
    }
    if (item.isCustomerHold) {
      return { label: `Customer Delayed · ${item.holdSubReasonLabel || 'Customer'}`, dotClass: 'ck-dot-violet', fg: 'var(--ck-violet)' };
    }
    return { label: `Pickup ${dayTag}`, dotClass: 'ck-dot-blue', fg: 'var(--ck-text-dim)' };
  }

  if (activeBucket === 'delivery_today' || (!targetPickup && targetDelivery?.startsWith('delivery_today'))) {
    if (targetDelivery === 'delivery_today_cleanup') {
      return { label: 'Cleanup · Old order', dotClass: 'ck-dot-neutral', fg: 'var(--ck-text-muted)' };
    }
    if (targetDelivery === 'delivery_today_done') {
      return { label: `Delivered ${dayTag}`, dotClass: 'ck-dot-ok', fg: 'var(--ck-ok)' };
    }
    if (targetDelivery === 'delivery_today_in_store') {
      return { label: `In Store · Due ${dayTag}`, dotClass: 'ck-dot-neutral', fg: 'var(--ck-text-dim)' };
    }
    if (item.isCustomerHold) {
      return { label: `Customer Delayed · ${item.holdSubReasonLabel || 'Customer'}`, dotClass: 'ck-dot-violet', fg: 'var(--ck-violet)' };
    }
    return { label: `Delivery ${dayTag}`, dotClass: 'ck-dot-blue', fg: 'var(--ck-text-dim)' };
  }

  if (activeBucket === 'pickup_delayed' || targetPickup === 'pickup_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    return { label: d >= 1 ? `P0 · Pickup +${d}d` : 'P0 · Pickup delayed', dotClass: 'ck-dot-rose', fg: 'var(--ck-danger)' };
  }

  if (activeBucket === 'delivery_delayed' || targetDelivery === 'delivery_delayed' || targetDelivery === 'delivery_in_store_delayed') {
    const d = item.delayInfo?.delayDays || 0;
    if (targetDelivery === 'delivery_in_store_delayed') {
      return { label: d >= 1 ? `Processing +${d}d` : 'Processing delayed', dotClass: 'ck-dot-amber', fg: 'var(--ck-warn)' };
    }
    return { label: d >= 1 ? `Delivery +${d}d` : 'Delivery delayed', dotClass: 'ck-dot-amber', fg: 'var(--ck-warn)' };
  }

  if (activeBucket === 'pickup_future' || targetPickup === 'pickup_future') {
    return { label: `Upcoming pickup · ${formatShortIstDate(item.pickupDay)}`, dotClass: 'ck-dot-violet', fg: 'var(--ck-violet)' };
  }

  if (activeBucket === 'delivery_future' || targetDelivery === 'delivery_future' || targetDelivery === 'delivery_future_in_store') {
    const tag = targetDelivery === 'delivery_future_in_store' ? 'In Store' : 'Upcoming delivery';
    return { label: `${tag} · ${formatShortIstDate(item.dropDay)}`, dotClass: 'ck-dot-blue', fg: 'var(--ck-text-dim)' };
  }

  if (item.isCustomerHold) {
    return { label: `Customer Delayed · ${item.holdSubReasonLabel || 'Customer'}`, dotClass: 'ck-dot-violet', fg: 'var(--ck-violet)' };
  }
  return { label: humanizeOrderStatus(item.statusLabel || 'Active'), dotClass: 'ck-dot-neutral', fg: 'var(--ck-text-dim)' };
}

function defaultSubFilterFor(bucketId) {
  if (bucketId === 'delivery_today') return 'rider';
  if (bucketId === 'delivery_delayed') return 'delivery_only';
  if (bucketId === 'store_walkins') return 'active';
  return 'all';
}

const bagChipStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '2px 6px',
  borderRadius: 5,
  border: '1px solid var(--ck-border-strong)',
  background: 'var(--ck-surface-2)',
  color: 'var(--ck-text)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 10.5,
  fontWeight: 600,
  cursor: 'pointer',
  lineHeight: 1.25,
};

export default function DispatchBoardTab({
  initialBucket = 'pickup_today',
  initialRiderId = 'all',
  onInitialHandled,
  onOpenOrder,
  onOpenOrderEditor,
  onManageBags,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
}) {
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const { notify } = useConsoleNotice();
  const {
    openCustomer,
    openOrderDetails,
    openOrderEditor,
    openBag,
    openRider,
    openOrderInAllOrders,
  } = useOpsNavigation();

  const isWideScoreboard = useMediaQuery('(min-width: 1120px)', true);
  const isMobile = useMediaQuery('(max-width: 767px)', false);
  const isNarrowPhone = useMediaQuery('(max-width: 459px)', false);
  const isDesktopTable = useMediaQuery('(min-width: 900px)', true);
  const [userViewMode, setUserViewMode] = useState(null);
  const viewMode = userViewMode ?? (isDesktopTable ? 'table' : 'cards');

  const istToday = todayIstDay();
  const [referenceDay, setReferenceDay] = useState(istToday);
  const dayShort = referenceDay === istToday ? 'Today' : formatShortIstDate(referenceDay);
  const [activeBucket, setActiveBucket] = useState(initialBucket || 'pickup_today');
  const [subFilter, setSubFilter] = useState(() => defaultSubFilterFor(initialBucket || 'pickup_today'));
  const [riderFilter, setRiderFilter] = useState(initialRiderId || 'all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [priorityOnly, setPriorityOnly] = useState(false);
  const [includeDoneToday, setIncludeDoneToday] = useState(true);
  const [groupByRider, setGroupByRider] = useState(false);
  const [showRiderTable, setShowRiderTable] = useState(true);
  const [showAreaChips, setShowAreaChips] = useState(false);
  const [inspectedRiderId, setInspectedRiderId] = useState('');
  const [riderDrawerTab, setRiderDrawerTab] = useState('all');
  const [assigningItem, setAssigningItem] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null);
  const [busyActionId, setBusyActionId] = useState('');

  const openRiderDrawer = (rId) => {
    const clean = String(rId || '').trim();
    if (!clean) return;
    setInspectedRiderId(clean);
    setRiderDrawerTab('all');
  };

  const handleEditOrder = (orderId) => {
    if (onOpenOrderEditor) onOpenOrderEditor(orderId);
    else openOrderEditor(orderId);
  };

  const handleOpenAllOrders = (orderId) => {
    if (onOpenOrder) onOpenOrder(orderId);
    else openOrderInAllOrders(orderId);
  };

  const handleOpenCustomer = (item) => {
    openCustomer({
      userId: item.order?.userId || item.order?.uid,
      name: item.customerName,
      phone: item.phone,
      address: item.address,
      orderId: item.id,
      order: item.order,
    });
  };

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

  const { orders, riders, verifications, liveBagsByOrderId, loading, syncingDay, error } = useDispatchData({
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
        search: deferredSearch,
        includeDoneToday,
        referenceDay,
      }),
    [classified, riders, riderFilter, areaFilter, deferredSearch, includeDoneToday, referenceDay],
  );

  // Reuse summary when unfiltered so we don't summarize twice per keystroke/snapshot.
  const hasActiveNarrowing = Boolean((riderFilter && riderFilter !== 'all') || String(deferredSearch || '').trim());
  const dropdownSummary = useMemo(
    () => (
      !hasActiveNarrowing
        ? summary
        : summarizeDispatch(classified, {
          riders,
          riderFilter: 'all',
          areaFilter,
          search: '',
          includeDoneToday,
          referenceDay,
        })
    ),
    [hasActiveNarrowing, summary, classified, riders, areaFilter, includeDoneToday, referenceDay],
  );

  const filteredBase = useMemo(
    () => filterDispatchItems(summary.baseFiltered, {
      bucket: activeBucket,
      subFilter,
      riderFilter,
      includeDoneToday,
    }),
    [summary.baseFiltered, activeBucket, subFilter, riderFilter, includeDoneToday],
  );

  const priorityCount = useMemo(
    () => filteredBase.filter((item) => isActivePriorityOrder(item.order)).length,
    [filteredBase],
  );

  const visibleItems = useMemo(() => {
    const narrowed = priorityOnly ? filteredBase.filter((item) => isActivePriorityOrder(item.order)) : filteredBase;
    return [...narrowed].sort((a, b) => {
      const ap = isActivePriorityOrder(a.order) ? 1 : 0;
      const bp = isActivePriorityOrder(b.order) ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return 0;
    });
  }, [filteredBase, priorityOnly]);

  const itemsWin = useRenderWindow(
    visibleItems,
    { initialCount: 60, step: 60, resetKey: `${referenceDay}|${activeBucket}|${subFilter}|${riderFilter}|${areaFilter}|${deferredSearch}|${priorityOnly}` },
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

  const executeMarkWalkInCollected = async (item, paymentChoice = null) => {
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
          order_number: null,
          globalOrderNumber: null,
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
      const pm = getOrderPartialMeta(item.order, { liveBags: boundBags });
      const actorName = auth.currentUser?.displayName || actorEmail;
      const actorUid = auth.currentUser?.uid || '';
      const actorRole = isDeveloper ? 'developer' : isAdmin ? 'admin' : 'manager';
      const payPatch = computeManualDeliveryPaymentPatch(
        item.order || {},
        paymentChoice || {},
        { email: actorEmail, name: actorName, uid: actorUid, role: actorRole },
        { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
      );
      batch.set(doc(db, 'cartdetails', item.id), {
        status: 'delivered',
        zoneStatus: 'delivered',
        deliveredAt: serverTimestamp(),
        deliveryCompletedAt: serverTimestamp(),
        deliveredMarkedAt: serverTimestamp(),
        completedAt: serverTimestamp(),
        deliveredReason: 'store_walkin_pickup',
        deliverySource: 'store_walkin_pickup',
        juteBagsDelivered: true,
        juteBagsDeliveredAt: serverTimestamp(),
        deliveredJuteBagIds: deliveredIds,
        juteBagIds: [],
        pendingJuteBagIds: [],
        deliveryJuteBagIds: [],
        readyBagIds: [],
        partialDeliveryReady: false,
        bags: [],
        lastUpdatedByManager: actorEmail,
        updatedAt: serverTimestamp(),
        ...payPatch,
      }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'walkin_marked_collected',
        details: `Marked store walk-in ${item.orderNumber} (${item.customerName}) collected; freed ${boundBags.length} bag(s)${paymentChoice?.outcome ? ` · Payment: ${paymentChoice.outcome}` : ''}`,
        metadata: { orderId: item.id, freedBags: boundBags.map((b) => b.id), settledDue: pm.amountDue, paymentOutcome: paymentChoice?.outcome || null },
      });
      setConfirmAction(null);
      notify.success('Walk-in marked collected', {
        message: `${item.orderNumber} collected${boundBags.length > 0 ? ` · freed ${boundBags.length} bag(s)` : ''}${pm.amountDue > 0 ? ` · settled ₹${fmtInrPlain(pm.amountDue)}` : ''}.`,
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
          order_number: null,
          globalOrderNumber: null,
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
  const fleetSummary = breakdown.fleetSummary || {
    totalRiders: breakdown.rows.filter((r) => r.riderId !== UNASSIGNED_RIDER_KEY).length,
    onDutyRiders: breakdown.rows.filter((r) => r.riderId !== UNASSIGNED_RIDER_KEY && r.onDuty).length,
    offDutyRiders: 0,
    activeRidersCount: 0,
    assignedOpen: 0,
    unassignedOpen: 0,
    totalDoneToday: breakdown.totalRow.totalDoneToday || 0,
    pickupsDoneToday: breakdown.totalRow.pickupsTodayDone || 0,
    deliveriesDoneToday: breakdown.totalRow.deliveriesTodayDone || 0,
    assignedHandled: 0,
    totalHandledAll: breakdown.totalRow.totalHandled || 0,
  };
  const inspectedRiderRow = useMemo(() => {
    if (!inspectedRiderId) return null;
    return (
      breakdown.rows.find((r) => r.riderId === inspectedRiderId)
      || dropdownSummary.breakdown.rows.find((r) => r.riderId === inspectedRiderId)
      || null
    );
  }, [inspectedRiderId, breakdown.rows, dropdownSummary.breakdown.rows]);
  const inspectedRiderOrders = useMemo(
    () => getRiderDispatchOrders(summary.baseFiltered, inspectedRiderId),
    [summary.baseFiltered, inspectedRiderId],
  );
  const subFilters = getDispatchSubFilters(dayShort)[activeBucket] || [];

  // STRICT 7-KPI SCOREBOARD PARITY (1-to-1 with DISPATCH_BUCKETS)
  const kpiCards = [
    {
      id: 'pickup_today',
      label: referenceDay === istToday ? 'Pickups Today' : `Pickups (${formatShortIstDate(referenceDay)})`,
      value: counts.pickupTodayTotal,
      sub: `${counts.pickupTodayPending} pending · ${counts.pickupTodayDone} done`,
      dotClass: 'ck-dot-blue',
      accentText: 'var(--ck-text-muted)',
      formula: 'pickup_today_pending + (includeDoneToday ? pickup_today_done : 0)',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Excludes pure store walk-ins and cancelled/archived orders. Matches pickup rider only.',
    },
    {
      id: 'delivery_today',
      label: referenceDay === istToday ? 'Deliveries Today' : `Deliveries (${formatShortIstDate(referenceDay)})`,
      value: counts.deliveryTodayRiderTotal,
      sub: `${counts.deliveryTodayActiveNonHold} active · ${counts.deliveryTodayDone} done${counts.deliveryTodayHolds > 0 ? ` · ${counts.deliveryTodayHolds} cust. delayed` : ''}${counts.deliveryTodayInStore > 0 ? ` · +${counts.deliveryTodayInStore} store` : ''}${counts.deliveryTodayCleanup > 0 ? ` · ${counts.deliveryTodayCleanup} cleanup` : ''}`,
      dotClass: 'ck-dot-blue',
      accentText: 'var(--ck-text-muted)',
      formula: 'delivery_today_pending + (includeDoneToday ? delivery_today_done : 0)',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Rider delivery leg only. In-store unassigned orders and manual cleanups are shown separately in sub-filters.',
    },
    {
      id: 'pickup_delayed',
      label: 'Pickups Delayed',
      value: counts.pickupDelayed,
      sub: referenceDay > istToday ? 'Live delays only apply to Today' : 'P0 overdue pickups',
      dotClass: 'ck-dot-rose',
      accentText: 'var(--ck-danger)',
      formula: "count(phase === 'pickup' && category === 'pickup_delay' && !walkInDropOff)",
      source: 'delayClassification.classifyOrderDelay()',
      note: 'Customer delayed and store walk-ins are excluded from P0 overdue pickup counts.',
    },
    {
      id: 'delivery_delayed',
      label: 'Deliveries Delayed',
      value: counts.deliveryDelayed,
      sub: referenceDay > istToday
        ? 'Live delays only apply to Today'
        : counts.processingDelayed > 0
          ? `Delivery leg · +${counts.processingDelayed} store`
          : 'Overdue delivery leg',
      dotClass: 'ck-dot-amber',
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
      dotClass: 'ck-dot-violet',
      accentText: 'var(--ck-text-muted)',
      formula: "count(phase === 'pickup' && pickupDay > referenceDay)",
      source: 'dispatchTracker.classifyOrderForDispatch()',
      note: 'Scheduled future pickups excluding pure store walk-ins.',
    },
    {
      id: 'delivery_future',
      label: 'Upcoming Deliveries',
      value: counts.deliveryFutureTotal,
      sub: `${counts.deliveryFuture} ready · ${counts.deliveryFutureInStore} store`,
      dotClass: 'ck-dot-blue',
      accentText: 'var(--ck-text-muted)',
      formula: 'delivery_future + delivery_future_in_store',
      source: 'dispatchTracker.summarizeDispatch()',
      note: 'Combines future ready/assigned deliveries with future-due orders still in store.',
    },
    {
      id: 'store_walkins',
      label: 'Store Walk-Ins',
      value: counts.walkInActiveTotal,
      sub: `${counts.walkInReady} ready · ${counts.walkInInStore} store · ${counts.walkInCollectedToday} done`,
      dotClass: 'ck-dot-ok',
      accentText: 'var(--ck-text-muted)',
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
    borderRadius: 6,
    padding: '3px 8px',
    minWidth: 34,
    background: val > 0 ? bgVar : 'transparent',
    color: val > 0 ? colorVar : 'var(--ck-text-muted)',
    fontWeight: val > 0 ? 600 : 500,
    fontSize: 12,
    fontFamily: 'var(--ck-font)',
    cursor: val > 0 ? 'pointer' : 'default',
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    lineHeight: 1.15,
  });

  const renderPrimaryCta = (item, compact = false) => {
    if (isViewer) return null;
    const isBusy = busyActionId === item.id;
    const pad = compact ? '4px 8px' : '5px 10px';
    const fs = compact ? 11 : 11.5;

    if (item.isPureStoreWalkIn && !item.isDelivered) {
      return (
        <button
          type="button"
          className="ck-btn-primary"
          disabled={isBusy}
          style={{ fontSize: fs, padding: pad, borderRadius: 7, boxShadow: 'none' }}
          onClick={() => setConfirmAction({ kind: 'walkin_collect', item })}
        >
          {isBusy ? <Loader2 size={11.5} className="spin" /> : <CheckCircle2 size={11.5} />}
          {compact ? 'Collect' : 'Mark Collected'}
        </button>
      );
    }
    if (!item.isPureStoreWalkIn && !item.isDelivered) {
      const assigned = item.phase === 'delivery' ? item.deliveryRiderAssigned : item.pickupRiderAssigned;
      return (
        <button
          type="button"
          className={assigned ? 'ck-btn-secondary' : 'ck-btn-primary'}
          style={{ fontSize: fs, padding: pad, borderRadius: 7, boxShadow: 'none' }}
          onClick={() => setAssigningItem(item)}
        >
          <Bike size={11.5} />
          {assigned ? (compact ? 'Reassign' : 'Reassign Rider') : (compact ? 'Assign' : item.phase === 'delivery' ? 'Assign Delivery' : 'Assign Rider')}
        </button>
      );
    }
    if (item.isDelivered && item.stillBoundBags?.length > 0) {
      return (
        <button
          type="button"
          className="ck-btn-secondary"
          disabled={isBusy}
          style={{
            fontSize: fs,
            padding: pad,
            borderRadius: 7,
            borderColor: 'var(--ck-warn-border)',
            color: 'var(--ck-warn)',
          }}
          onClick={() => setConfirmAction({ kind: 'free_bags', item })}
        >
          {isBusy ? <Loader2 size={11.5} className="spin" /> : <Package size={11.5} />}
          Free Bag{item.stillBoundBags.length > 1 ? 's' : ''}
        </button>
      );
    }
    return null;
  };

  const renderRiderLink = (riderKey, riderName, isAssigned, item, phaseLabel) => {
    if (isAssigned && riderKey && riderKey !== UNASSIGNED_RIDER_KEY) {
      return (
        <button
          type="button"
          className="ck-link-btn"
          onClick={(e) => { e.stopPropagation(); openRiderDrawer(riderKey); }}
          title={`View ${riderName}'s orders & stats`}
          style={{ fontSize: 12, fontWeight: 500, color: 'var(--ck-text)' }}
        >
          {riderName}
        </button>
      );
    }
    if (phaseLabel === 'D' && item.phase === 'processing') {
      return <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>In Store (not ready)</span>;
    }
    if (!item.isDelivered && !isViewer) {
      return (
        <button
          type="button"
          className="ck-link-btn"
          onClick={(e) => { e.stopPropagation(); setAssigningItem(item); }}
          style={{ fontSize: 11.5, fontWeight: 600, color: phaseLabel === 'P' ? 'var(--ck-danger)' : 'var(--ck-accent-2)' }}
        >
          Assign
        </button>
      );
    }
    return <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>Unassigned</span>;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, color: 'var(--ck-text)' }}>
      {/* 1. Compact Utilitarian Primary Toolbar */}
      <div
        className="ck-bento"
        style={{
          padding: '10px 12px',
          borderRadius: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Row 1: Date Controls + Compact Utility Toggles */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 2,
                borderRadius: 8,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
              }}
            >
              {[
                { id: 'yesterday', label: 'Yesterday', day: shiftDay(istToday, -1) },
                { id: 'today', label: 'Today', day: istToday },
                { id: 'tomorrow', label: 'Tomorrow', day: shiftDay(istToday, 1) },
              ].map((p) => {
                const active = isDayPreset(p.day);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setReferenceDay(p.day)}
                    style={{
                      border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                      background: active ? 'var(--ck-surface)' : 'transparent',
                      color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                      borderRadius: 6,
                      padding: '4px 10px',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontFamily: 'var(--ck-font)',
                      boxShadow: active ? 'var(--ck-sheen)' : 'none',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
                borderRadius: 8,
                padding: '4px 9px',
                fontSize: 12,
                fontWeight: 500,
                color: 'var(--ck-text-dim)',
              }}
            >
              <Calendar size={12.5} style={{ color: 'var(--ck-text-muted)' }} />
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
            {syncingDay && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--ck-accent-2)',
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: 'var(--ck-accent-soft)',
                  border: '1px solid var(--ck-accent-border)',
                }}
              >
                <Loader2 size={11} className="spin" /> Syncing…
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
            {unassignedCount > 0 && (
              <button
                type="button"
                className="ck-btn-danger"
                style={{ fontSize: 11.5, padding: '5px 10px', borderRadius: 7, boxShadow: 'none' }}
                onClick={() => selectRiderAndBucket(UNASSIGNED_RIDER_KEY, 'all')}
              >
                Unassigned ({unassignedCount})
              </button>
            )}
            <button
              type="button"
              className="ck-btn-secondary"
              style={{
                fontSize: 11.5,
                padding: '5px 10px',
                borderRadius: 7,
                background: showAreaChips ? 'var(--ck-accent-soft)' : undefined,
                borderColor: showAreaChips ? 'var(--ck-accent-border)' : undefined,
                color: showAreaChips ? 'var(--ck-accent-2)' : undefined,
              }}
              onClick={() => setShowAreaChips((v) => !v)}
            >
              <MapPin size={12} /> Areas ({ALL_AREA_NAMES.length})
              {showAreaChips ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{
                fontSize: 11.5,
                padding: '5px 10px',
                borderRadius: 7,
                color: includeDoneToday ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              }}
              onClick={() => setIncludeDoneToday((v) => !v)}
            >
              <CheckCircle2 size={12} style={{ color: includeDoneToday ? 'var(--ck-ok)' : 'var(--ck-text-muted)' }} />
              {includeDoneToday ? 'Done: Shown' : 'Done: Hidden'}
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{
                fontSize: 11.5,
                padding: '5px 10px',
                borderRadius: 7,
                background: groupByRider ? 'var(--ck-accent-soft)' : undefined,
                borderColor: groupByRider ? 'var(--ck-accent-border)' : undefined,
                color: groupByRider ? 'var(--ck-accent-2)' : undefined,
              }}
              onClick={() => setGroupByRider((v) => !v)}
            >
              <Bike size={12} /> {groupByRider ? 'Grouped' : 'Group by Rider'}
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ fontSize: 11.5, padding: '5px 10px', borderRadius: 7 }}
              onClick={() => setShowRiderTable((v) => !v)}
            >
              <Table2 size={12} /> {showRiderTable ? 'Hide Riders' : 'Riders'}
              {showRiderTable ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>
        </div>

        {/* Row 2: Search + Rider Select + Area Select + Reset */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: isMobile ? '1 1 100%' : '1 1 220px', minWidth: 0 }}>
            <Search
              size={13.5}
              style={{
                position: 'absolute',
                left: 10,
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
              style={{ padding: '7px 38px 7px 32px', borderRadius: 8, fontSize: 12.5, margin: 0, width: '100%' }}
            />
            <VoiceSearchButton
              onResult={(spoken) => setSearch(spoken)}
              style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)' }}
            />
          </div>

          <select
            className="ck-input"
            value={riderFilter}
            onChange={(e) => setRiderFilter(e.target.value)}
            aria-label="Filter dispatch board by rider"
            style={{
              width: 'auto',
              minWidth: 0,
              maxWidth: '100%',
              flex: isMobile ? '1 1 calc(50% - 4px)' : '0 1 230px',
              margin: 0,
              padding: '7px 10px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 500,
            }}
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
                  {r.riderName} (P:{r.pickupsTodayTotal} · D:{r.deliveriesTodayTotal} · Done:{r.totalDoneToday} · Delayed:{r.pickupsDelayed + r.deliveriesDelayed})
                </option>
              ))}
          </select>

          <select
            className="ck-input"
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter dispatch board by area"
            style={{
              width: 'auto',
              minWidth: 0,
              maxWidth: '100%',
              flex: isMobile ? '1 1 calc(50% - 4px)' : '0 1 165px',
              margin: 0,
              padding: '7px 10px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            <option value="all">All Areas ({ALL_AREA_NAMES.length})</option>
            <option value="no_area">Unknown Area</option>
            {ALL_AREA_NAMES.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>

          {(riderFilter !== 'all' || areaFilter !== 'all' || search.trim()) && (
            <button
              type="button"
              className="ck-btn-ghost"
              style={{ padding: '6px 9px', fontSize: 12, borderRadius: 7 }}
              onClick={() => {
                setRiderFilter('all');
                setAreaFilter('all');
                setSearch('');
              }}
            >
              <X size={13} /> Reset
            </button>
          )}
        </div>

        {/* Collapsible 19 Pune Area Chips Drawer */}
        {showAreaChips && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 5,
              paddingTop: 8,
              borderTop: '1px solid var(--ck-border)',
            }}
          >
            <button
              type="button"
              className={areaFilter === 'all' ? 'ck-btn-primary' : 'ck-btn-ghost'}
              style={{ borderRadius: 6, padding: '3px 9px', fontSize: 11, boxShadow: 'none' }}
              onClick={() => setAreaFilter('all')}
            >
              All ({ALL_AREA_NAMES.length})
            </button>
            {ALL_AREA_NAMES.map((a) => (
              <button
                key={a}
                type="button"
                className={areaFilter === a ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{ borderRadius: 6, padding: '3px 9px', fontSize: 11, boxShadow: 'none' }}
                onClick={() => setAreaFilter(areaFilter === a ? 'all' : a)}
              >
                {a}
              </button>
            ))}
          </div>
        )}

        {activeRiderLabel && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
            <span
              className="ck-pill ck-pill-xs ck-pill-blue"
              style={{ gap: 5, paddingRight: 5 }}
            >
              <Bike size={11} /> Rider: {activeRiderLabel}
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
                <X size={11} />
              </button>
            </span>
            <span style={{ color: 'var(--ck-text-muted)' }}>
              Pickup rows match pickup rider · Delivery rows match delivery rider
            </span>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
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

      {/* 2. Calm, Utilitarian 7-KPI Metric Strip (strict 1-to-1 parity with DISPATCH_BUCKETS) */}
      <div
        className="ck-bento"
        style={{
          borderRadius: 12,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: isWideScoreboard
            ? 'repeat(7, minmax(0, 1fr))'
            : isMobile
              ? 'repeat(2, minmax(0, 1fr))'
              : 'repeat(auto-fit, minmax(150px, 1fr))',
        }}
      >
        {kpiCards.map((c, idx) => {
          const isActive = activeBucket === c.id;
          const isLastWide = isWideScoreboard && idx === kpiCards.length - 1;
          const showDelayTint = c.value > 0 && (c.id === 'pickup_delayed' || c.id === 'delivery_delayed');
          const spanLastMobile = isMobile && kpiCards.length % 2 === 1 && idx === kpiCards.length - 1;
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
              style={{
                position: 'relative',
                textAlign: 'left',
                padding: isMobile ? '10px 11px 11px' : '12px 13px 13px',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                minWidth: 0,
                gridColumn: spanLastMobile ? '1 / -1' : undefined,
                background: isActive ? 'var(--ck-surface-2)' : 'transparent',
                borderRight: isWideScoreboard
                  ? (isLastWide ? 'none' : '1px solid var(--ck-border)')
                  : isMobile && (idx % 2 === 1 || spanLastMobile)
                    ? 'none'
                    : '1px solid var(--ck-border)',
                borderBottom: isWideScoreboard ? 'none' : (spanLastMobile ? 'none' : '1px solid var(--ck-border)'),
                boxShadow: isActive ? 'inset 0 -2px 0 #2589f5' : 'none',
                transition: 'background 130ms var(--ck-ease), box-shadow 130ms var(--ck-ease)',
              }}
              onMouseEnter={(e) => {
                if (!isActive) e.currentTarget.style.background = 'var(--ck-surface-hover)';
              }}
              onMouseLeave={(e) => {
                if (!isActive) e.currentTarget.style.background = 'transparent';
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                  <span className={`ck-dot ${c.dotClass}`} />
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.045em',
                      color: isActive ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.label}
                  </span>
                </div>
                <MetricFormulaEye
                  title={c.label}
                  formula={c.formula}
                  source={c.source}
                  note={c.note}
                />
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: 24,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  letterSpacing: '-0.025em',
                  color: showDelayTint ? c.accentText : 'var(--ck-text)',
                }}
              >
                <RollingNumber value={c.value} loading={loading} skeletonWidth="2.8ch" />
              </div>
              <div
                className="tabular"
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: showDelayTint ? c.accentText : 'var(--ck-text-muted)',
                  lineHeight: 1.3,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={c.sub}
              >
                {c.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* 3. Sub-Filters (Cards/Table switcher sits directly inside Orders Panel header below!) */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
          <button
            type="button"
            className={activeBucket === 'all' ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ borderRadius: 7, padding: '5px 10px', fontSize: 11.5, boxShadow: 'none' }}
            onClick={() => selectBucket('all')}
          >
            All Matching ({riderFilter === 'all' ? summary.baseFiltered.filter((x) => x.hasRelevantBucket).length : summary.baseFiltered.filter((x) => !x.isPureStoreWalkIn && !x.walkInBucket && ((x.pickupBucket && x.pickupRiderKey === riderFilter) || (x.deliveryBucket && x.deliveryRiderKey === riderFilter))).length})
          </button>
          {subFilters.map((sf) => {
            const active = subFilter === sf.id;
            return (
              <button
                key={sf.id}
                type="button"
                onClick={() => setSubFilter(sf.id)}
                style={{
                  borderRadius: 7,
                  padding: '5px 10px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border-strong)'}`,
                  background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                  color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                  cursor: 'pointer',
                  fontFamily: 'var(--ck-font)',
                }}
              >
                {sf.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setPriorityOnly((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              borderRadius: 7,
              padding: '5px 10px',
              fontSize: 11.5,
              fontWeight: 700,
              border: `1px solid ${priorityOnly ? 'var(--ck-warn-border)' : 'var(--ck-border-strong)'}`,
              background: priorityOnly ? 'var(--ck-warn-soft)' : 'var(--ck-surface)',
              color: priorityOnly ? 'var(--ck-warn)' : 'var(--ck-text-dim)',
              cursor: 'pointer',
              fontFamily: 'var(--ck-font)',
            }}
            title="Show only active priority orders"
          >
            <Zap size={12} /> Priority ({priorityCount})
          </button>
          {counts.customerHoldCount > 0 && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: 'var(--ck-violet)',
                marginLeft: 4,
              }}
              title="Customer delayed orders are excluded from operational delayed counts"
            >
              <span className="ck-dot ck-dot-violet" />
              {counts.customerHoldCount} Customer Delayed
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className="tabular" style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ck-text-muted)' }}>
            IST {fmtDay(referenceDay)} · {visibleItems.length} order{visibleItems.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      {/* 4. Per-Rider Breakdown Matrix (Fleet summary + active-leg counts + Done/Total + Rider Drawer) */}
      {showRiderTable && !loading && (
        <div className="ck-table-wrap" style={{ borderRadius: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '10px 14px',
              background: 'var(--ck-surface-2)',
              borderBottom: '1px solid var(--ck-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}>
              <Truck size={14} style={{ color: 'var(--ck-text-muted)' }} />
              <span>Riders &amp; Performance Breakdown</span>
              <MetricFormulaEye
                title="Active-Leg Load vs Completed"
                formula="Open Load = active pending + delayed + upcoming legs · Done = pickups + deliveries completed on selected day · Total = Open + Done"
                source="buildRiderBreakdownRows()"
                note="Active Open Load counts active legs only so completed trips never inflate cap load. Pure store walk-ins and manual cleanups are excluded."
              />
            </div>
            <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
              {isMobile ? 'Tap any rider to inspect orders & stats' : 'Click any rider to inspect · click a number to filter'}
            </span>
          </div>

          {/* Fleet & Riders Summary Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 1,
              background: 'var(--ck-border)',
              borderBottom: '1px solid var(--ck-border)',
            }}
          >
            {[
              {
                label: 'Total Riders',
                value: fleetSummary.totalRiders,
                sub: `${fleetSummary.onDutyRiders} on duty · ${fleetSummary.activeRidersCount} with orders`,
                color: 'var(--ck-text)',
              },
              {
                label: `Total Orders (${dayShort})`,
                value: fleetSummary.totalHandledAll,
                sub: `${fleetSummary.assignedHandled} assigned · ${fleetSummary.unassignedOpen} unassigned`,
                color: 'var(--ck-text)',
              },
              {
                label: `Completed (${dayShort})`,
                value: fleetSummary.totalDoneToday,
                sub: `${fleetSummary.pickupsDoneToday} pickups · ${fleetSummary.deliveriesDoneToday} deliveries`,
                color: 'var(--ck-ok)',
              },
              {
                label: 'Active Open Load',
                value: breakdown.totalRow.totalOpen,
                sub: `${fleetSummary.assignedOpen} assigned · ${fleetSummary.unassignedOpen} unassigned · ${breakdown.totalRow.totalDelayed || 0} delayed`,
                color: (breakdown.totalRow.totalDelayed || 0) > 0 ? 'var(--ck-warn)' : 'var(--ck-accent-2)',
              },
            ].map((s) => (
              <div key={s.label} style={{ padding: isMobile ? '10px 12px' : '11px 14px', background: 'var(--ck-surface)' }}>
                <div style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.045em', color: 'var(--ck-text-muted)' }}>
                  {s.label}
                </div>
                <div className="tabular" style={{ fontSize: isMobile ? 19 : 20, fontWeight: 700, color: s.color, lineHeight: 1.2, marginTop: 2 }}>
                  <RollingNumber value={s.value} />
                </div>
                <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', marginTop: 2, lineHeight: 1.3 }}>
                  {s.sub}
                </div>
              </div>
            ))}
          </div>

          {isMobile ? (
            /* Touch-friendly Rider Cards on mobile */
            <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {breakdown.rows.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 12.5 }}>
                  No riders or orders found for this date.
                </div>
              ) : (
                breakdown.rows.map((r) => {
                  const isUnassigned = r.riderId === UNASSIGNED_RIDER_KEY;
                  const hasDelayed = r.totalDelayed > 0;
                  const loadPct = Math.min(100, Math.round(((r.totalOpen || 0) / maxRiderOpen) * 100));
                  return (
                    <button
                      key={r.riderId}
                      type="button"
                      onClick={() => openRiderDrawer(r.riderId)}
                      className="ck-bento"
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '11px 12px',
                        borderRadius: 11,
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        background: isUnassigned ? 'var(--ck-danger-soft)' : 'var(--ck-surface-2)',
                        borderColor: isUnassigned ? 'var(--ck-danger-border)' : 'var(--ck-border)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                          {!isUnassigned && (
                            <span className={`ck-dot ${r.onDuty ? 'ck-dot-ok' : 'ck-dot-neutral'}`} />
                          )}
                          <span style={{ fontSize: 13.5, fontWeight: 700, color: isUnassigned ? 'var(--ck-danger)' : 'var(--ck-text)' }}>
                            {r.riderName}
                          </span>
                          {!isUnassigned && (
                            <span className={`ck-pill ck-pill-xs ${r.onDuty ? 'ck-pill-ok' : 'ck-pill-neutral'}`}>
                              {r.onDuty ? 'ON DUTY' : 'OFF'}
                            </span>
                          )}
                        </div>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 600, color: 'var(--ck-accent-2)', flexShrink: 0 }}>
                          Inspect <ArrowRight size={12} />
                        </span>
                      </div>

                      {!isUnassigned && r.assignedAreas?.length > 0 && (
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' }}>
                          {r.assignedAreas.slice(0, 3).join(' · ')}{r.assignedAreas.length > 3 ? ` +${r.assignedAreas.length - 3}` : ''}
                        </div>
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, width: '100%' }}>
                        <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '6px 7px' }}>
                          <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Total</div>
                          <div className="tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', marginTop: 1 }}>{r.totalHandled}</div>
                        </div>
                        <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '6px 7px' }}>
                          <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Done</div>
                          <div className="tabular" style={{ fontSize: 14, fontWeight: 700, color: r.totalDoneToday > 0 ? 'var(--ck-ok)' : 'var(--ck-text-dim)', marginTop: 1 }}>
                            {r.totalDoneToday}
                          </div>
                          <div className="tabular" style={{ fontSize: 9.5, color: 'var(--ck-text-muted)' }}>
                            {r.pickupsTodayDone}p/{r.deliveriesTodayDone}d
                          </div>
                        </div>
                        <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '6px 7px' }}>
                          <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Open</div>
                          <div className="tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-accent-2)', marginTop: 1 }}>{r.totalOpen}</div>
                        </div>
                        <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '6px 7px' }}>
                          <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Delayed</div>
                          <div className="tabular" style={{ fontSize: 14, fontWeight: 700, color: hasDelayed ? 'var(--ck-danger)' : 'var(--ck-text-dim)', marginTop: 1 }}>
                            {r.totalDelayed}
                          </div>
                        </div>
                      </div>

                      {!isUnassigned && (
                        <div style={{ width: '100%', height: 5, borderRadius: 999, background: 'var(--ck-surface)', overflow: 'hidden' }}>
                          <div
                            style={{
                              height: '100%',
                              width: `${loadPct}%`,
                              background: hasDelayed ? 'var(--ck-warn)' : 'var(--ck-accent)',
                              borderRadius: 999,
                            }}
                          />
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="ck-table" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th>Rider</th>
                    <th style={{ textAlign: 'center' }}>Done ({dayShort})</th>
                    <th style={{ textAlign: 'center' }}>Total</th>
                    <th style={{ textAlign: 'center' }}>Pickups ({dayShort})</th>
                    <th style={{ textAlign: 'center' }}>Deliveries ({dayShort})</th>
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
                      <td colSpan={10} style={{ padding: 20, textAlign: 'center', color: 'var(--ck-text-dim)', fontWeight: 500 }}>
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
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                              <button
                                type="button"
                                onClick={() => openRiderDrawer(r.riderId)}
                                title={`Inspect ${r.riderName}'s orders & stats`}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  padding: 0,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  fontWeight: 600,
                                  fontSize: 12.5,
                                  fontFamily: 'var(--ck-font)',
                                  color: isUnassigned ? 'var(--ck-danger)' : 'var(--ck-text)',
                                }}
                              >
                                {!isUnassigned && (
                                  <span
                                    className={`ck-dot ${r.onDuty ? 'ck-dot-ok' : 'ck-dot-neutral'}`}
                                    title={r.onDuty ? 'On duty' : 'Off duty'}
                                  />
                                )}
                                <span style={{ textDecoration: 'underline', textDecorationColor: 'rgba(155,161,173,0.32)', textUnderlineOffset: 3 }}>
                                  {r.riderName}
                                </span>
                                {!isUnassigned && (
                                  <span style={{ fontSize: 9.5, fontWeight: 600, color: r.onDuty ? 'var(--ck-ok)' : 'var(--ck-text-muted)' }}>
                                    {r.onDuty ? 'ON' : 'OFF'}
                                  </span>
                                )}
                              </button>
                              {!isUnassigned && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRider(r.riderId);
                                  }}
                                  title={`Manage ${r.riderName} in Team & Live → Riders`}
                                  aria-label={`Manage ${r.riderName} in Team & Live`}
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    padding: 2,
                                    borderRadius: 4,
                                    color: 'var(--ck-text-muted)',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                  }}
                                >
                                  <ArrowUpRight size={13} />
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="tabular" style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => { openRiderDrawer(r.riderId); setRiderDrawerTab('completed'); }}
                              style={cellBtnStyle(r.totalDoneToday, 'var(--ck-ok)', 'var(--ck-ok-soft)', 'var(--ck-ok-border)')}
                              title="View completed orders for this rider"
                            >
                              <span>{r.totalDoneToday}</span>
                              {r.totalDoneToday > 0 && (
                                <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                                  {r.pickupsTodayDone}p / {r.deliveriesTodayDone}d
                                </span>
                              )}
                            </button>
                          </td>

                          <td className="tabular" style={{ textAlign: 'center', fontWeight: 700, color: 'var(--ck-text)' }}>
                            <button
                              type="button"
                              onClick={() => openRiderDrawer(r.riderId)}
                              style={cellBtnStyle(r.totalHandled, 'var(--ck-text)', 'var(--ck-surface-2)', 'var(--ck-border-strong)')}
                              title="View all orders handled by this rider"
                            >
                              {r.totalHandled}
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
                              <span>
                                {r.deliveriesTodayTotal}
                                {r.deliveriesTodayTotal === 0 && r.deliveriesTodayInStore > 0 ? (
                                  <span style={{ fontSize: 10, fontWeight: 600, marginLeft: 2 }}>+{r.deliveriesTodayInStore}s</span>
                                ) : null}
                              </span>
                              {(r.deliveriesTodayTotal > 0 || r.deliveriesTodayInStore > 0 || r.partialTripsToday > 0) && (
                                <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                                  {r.deliveriesTodayPending}p / {r.deliveriesTodayDone}d{r.deliveriesTodayInStore > 0 ? ` +${r.deliveriesTodayInStore}s` : ''}{r.partialTripsToday > 0 ? ` +${r.partialTripsToday}pt` : ''}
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
                              style={cellBtnStyle(r.deliveriesDelayed + r.processingDelayed, 'var(--ck-warn)', 'var(--ck-warn-soft)', 'var(--ck-warn-border)')}
                              title={r.processingDelayed > 0 ? `${r.deliveriesDelayed} delivery leg delayed, ${r.processingDelayed} in store delayed` : 'Filter to delayed deliveries'}
                            >
                              <span>{r.deliveriesDelayed}</span>
                              {r.processingDelayed > 0 && (
                                <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                                  +{r.processingDelayed}s
                                </span>
                              )}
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

                          <td className="tabular" style={{ textAlign: 'center', fontWeight: 600, color: 'var(--ck-text)', minWidth: 112 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: isUnassigned ? 0 : 4 }}>
                              <span style={{ fontSize: 12 }}>{r.totalOpen}</span>
                              {!isUnassigned && (
                                <span style={{ fontSize: 10, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
                                  {loadPct}%
                                </span>
                              )}
                            </div>
                            {!isUnassigned && (
                              <div
                                style={{
                                  height: 5,
                                  borderRadius: 999,
                                  background: 'var(--ck-surface-2)',
                                  overflow: 'hidden',
                                }}
                              >
                                <div
                                  style={{
                                    height: '100%',
                                    width: `${loadPct}%`,
                                    background: hasDelayed ? 'var(--ck-warn)' : 'var(--ck-accent)',
                                    borderRadius: 999,
                                    transition: 'width 260ms var(--ck-ease)',
                                  }}
                                />
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}

                  {(breakdown.inStoreSummary.dueToday > 0 || breakdown.inStoreSummary.future > 0 || breakdown.inStoreSummary.processingDelayed > 0) && (
                    <tr style={{ background: 'var(--ck-surface-2)' }}>
                      <td style={{ fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Store size={12} /> In Store (Not Ready)
                        </span>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-muted)' }}>—</td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-dim)' }}>
                        {breakdown.inStoreSummary.dueToday + breakdown.inStoreSummary.future + breakdown.inStoreSummary.processingDelayed}
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-muted)' }}>—</td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={breakdown.inStoreSummary.dueToday === 0}
                          onClick={() => selectBucket('delivery_today', 'in_store')}
                          style={cellBtnStyle(breakdown.inStoreSummary.dueToday, 'var(--ck-text-dim)', 'var(--ck-surface)', 'var(--ck-border-strong)')}
                        >
                          {breakdown.inStoreSummary.dueToday}
                        </button>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-muted)' }}>—</td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={breakdown.inStoreSummary.processingDelayed === 0}
                          onClick={() => selectBucket('delivery_delayed', 'in_store')}
                          style={cellBtnStyle(breakdown.inStoreSummary.processingDelayed, 'var(--ck-warn)', 'var(--ck-warn-soft)', 'var(--ck-warn-border)')}
                        >
                          {breakdown.inStoreSummary.processingDelayed}
                        </button>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-muted)' }}>—</td>
                      <td style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={breakdown.inStoreSummary.future === 0}
                          onClick={() => selectBucket('delivery_future', 'in_store')}
                          style={cellBtnStyle(breakdown.inStoreSummary.future, 'var(--ck-accent-2)', 'var(--ck-accent-soft)', 'var(--ck-accent-border)')}
                        >
                          {breakdown.inStoreSummary.future}
                        </button>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text-muted)' }}>—</td>
                    </tr>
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
                      <td style={{ textAlign: 'center', color: 'var(--ck-ok)' }}>
                        <div>{breakdown.totalRow.totalDoneToday}</div>
                        <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                          {breakdown.totalRow.pickupsTodayDone}p / {breakdown.totalRow.deliveriesTodayDone}d
                        </div>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text)' }}>{breakdown.totalRow.totalHandled}</td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                        <div>{breakdown.totalRow.pickupsTodayTotal}</div>
                        <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                          {breakdown.totalRow.pickupsTodayPending}p / {breakdown.totalRow.pickupsTodayDone}d
                        </div>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                        <div>{breakdown.totalRow.deliveriesTodayTotal}</div>
                        <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                          {breakdown.totalRow.deliveriesTodayPending}p / {breakdown.totalRow.deliveriesTodayDone}d{breakdown.totalRow.partialTripsToday > 0 ? ` +${breakdown.totalRow.partialTripsToday}pt` : ''}
                        </div>
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-danger)' }}>{breakdown.totalRow.pickupsDelayed}</td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-warn)' }}>
                        <div>{breakdown.totalRow.deliveriesDelayed}</div>
                        {breakdown.inStoreSummary.processingDelayed > 0 && (
                          <div style={{ fontSize: 10, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
                            +{breakdown.inStoreSummary.processingDelayed}s
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-violet)' }}>{breakdown.totalRow.pickupsFuture}</td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-accent-2)' }}>
                        {breakdown.totalRow.deliveriesFuture + breakdown.totalRow.deliveriesFutureInStore + breakdown.inStoreSummary.future}
                      </td>
                      <td style={{ textAlign: 'center', color: 'var(--ck-text)' }}>{breakdown.totalRow.totalOpen}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {(breakdown.inStoreSummary.dueToday > 0 || breakdown.inStoreSummary.future > 0 || breakdown.inStoreSummary.processingDelayed > 0) && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 14px',
                background: 'var(--ck-surface-2)',
                borderTop: '1px solid var(--ck-border)',
                fontSize: 11.5,
                color: 'var(--ck-text-dim)',
                fontWeight: 500,
              }}
            >
              <span>
                In Store (Not Ready for Delivery):{' '}
                <strong style={{ color: 'var(--ck-text)' }}>{breakdown.inStoreSummary.dueToday}</strong> due {formatShortIstDate(referenceDay)} ·{' '}
                <strong style={{ color: 'var(--ck-text)' }}>{breakdown.inStoreSummary.future}</strong> upcoming
                {breakdown.inStoreSummary.processingDelayed > 0 && (
                  <> · <strong style={{ color: 'var(--ck-warn)' }}>{breakdown.inStoreSummary.processingDelayed}</strong> processing delayed</>
                )}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {breakdown.inStoreSummary.dueToday > 0 && (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ fontSize: 11, padding: '3px 9px', borderRadius: 6 }}
                    onClick={() => selectBucket('delivery_today', 'in_store')}
                  >
                    Due {dayShort}
                  </button>
                )}
                {breakdown.inStoreSummary.future > 0 && (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ fontSize: 11, padding: '3px 9px', borderRadius: 6 }}
                    onClick={() => selectBucket('delivery_future', 'in_store')}
                  >
                    Upcoming In Store
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5. Filtered Order List with Anchored Table/Cards Switcher */}
      <div
        className="ck-surface"
        style={{
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          borderRadius: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Package size={14} style={{ color: 'var(--ck-accent-2)' }} />
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>
            Orders List ({visibleItems.length})
          </span>
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
            IST {fmtDay(referenceDay)} · click any row or card for full details
          </span>
        </div>
        <div
          role="group"
          aria-label="Dispatch orders view mode"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: 8,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
          }}
        >
          {[
            { id: 'table', label: 'Table', Icon: List },
            { id: 'cards', label: 'Cards', Icon: LayoutGrid },
          ].map((m) => {
            const active = viewMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={active}
                onClick={() => setUserViewMode(m.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                  background: active ? 'var(--ck-surface)' : 'transparent',
                  color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                  borderRadius: 6,
                  padding: '4px 10px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: 'var(--ck-font)',
                  boxShadow: active ? 'var(--ck-sheen)' : 'none',
                }}
              >
                <m.Icon size={12.5} /> {m.label}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            padding: '52px 16px',
            color: 'var(--ck-text-dim)',
            fontSize: 13,
          }}
        >
          <Loader2 size={18} className="spin" style={{ color: 'var(--ck-accent-2)' }} />
          <span>Loading live pickup &amp; delivery counts…</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="No orders in this bucket"
          sub={riderFilter !== 'all' ? `No matching orders for ${activeRiderLabel}. Try switching buckets or clearing filters.` : 'Try another date, bucket, or area filter.'}
        />
      ) : viewMode === 'table' ? (
        <div className="ck-table-wrap" style={{ borderRadius: 12 }}>
          <table className="ck-table" style={{ minWidth: 920 }}>
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer &amp; Area</th>
                <th>Schedule</th>
                <th>Riders</th>
                <th>Bags &amp; Services</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {(groupByRider ? groupedItems : [{ key: '__flat__', label: '', items: itemsWin.visible }]).map((grp) => (
                <React.Fragment key={grp.key}>
                  {groupByRider && (
                    <tr style={{ background: 'var(--ck-surface-2)' }}>
                      <td colSpan={6} style={{ padding: '7px 14px', fontWeight: 600, fontSize: 12, color: 'var(--ck-text)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <Bike size={13} style={{ color: 'var(--ck-text-muted)' }} />
                            {grp.key !== UNASSIGNED_RIDER_KEY && grp.key !== '__in_store__' ? (
                              <button
                                type="button"
                                className="ck-link-btn"
                                onClick={() => openRiderDrawer(grp.key)}
                                style={{ fontWeight: 600 }}
                              >
                                {grp.label}
                              </button>
                            ) : (
                              <span>{grp.label}</span>
                            )}
                          </span>
                          <span className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
                            {grp.items.length} order{grp.items.length === 1 ? '' : 's'}
                          </span>
                        </div>
                      </td>
                    </tr>
                  )}
                  {grp.items.map((item) => {
                    const meta = getBucketMeta(item, activeBucket, referenceDay, istToday);
                    const services = formatServicesInline(item.order, verifications?.[item.id]);
                    const priorityMeta = isActivePriorityOrder(item.order) ? getPriorityMeta(item.order) : null;
                    const pSlot = formatSlot24h(item.pickupSlot);
                    const dSlot = formatSlot24h(item.dropSlot);
                    const displayPhone = item.phone ? (showRawPhone ? item.phone : maskPhone(item.phone)) : '';

                    return (
                      <tr key={item.id} onClick={() => openOrderDetails(item.id)} style={{ cursor: 'pointer', boxShadow: priorityMeta ? 'inset 3px 0 0 var(--ck-warn)' : 'none' }}>
                        {/* Order */}
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className={`ck-dot ${meta.dotClass}`} title={meta.label} />
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              onClick={(e) => { e.stopPropagation(); handleEditOrder(item.id); }}
                              title="Open order editor"
                              style={{
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                fontSize: 12.5,
                                fontWeight: 700,
                                color: 'var(--ck-text)',
                              }}
                            >
                              {item.orderNumber}
                            </button>
                            {priorityMeta && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 2,
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  color: 'var(--ck-warn)',
                                  background: 'var(--ck-warn-soft)',
                                  border: '1px solid var(--ck-warn-border)',
                                  borderRadius: 4,
                                  padding: '1px 4px',
                                }}
                                title={priorityMeta.reason || 'Priority order'}
                              >
                                <Zap size={9} /> {priorityMeta.label || 'PRIORITY'}
                              </span>
                            )}
                            {item.isEmployeeOrder && (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 600,
                                  color: 'var(--ck-violet)',
                                  border: '1px solid var(--ck-violet-border)',
                                  borderRadius: 4,
                                  padding: '1px 4px',
                                }}
                                title={item.employeeName ? `Employee: ${item.employeeName}` : 'Employee order (low priority)'}
                              >
                                Employee
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 500, color: meta.fg, marginTop: 2, paddingLeft: 12 }}>
                            {item.partialMeta?.partReadyLabel || meta.label}
                          </div>
                          {(item.partialMeta?.restAssignBanner || item.partialMeta?.moneySplitLabel) && (
                            <div style={{ fontSize: 10.5, fontWeight: 600, color: item.partialMeta.amountDue > 0 ? 'var(--ck-warn)' : 'var(--ck-accent-2)', marginTop: 2, paddingLeft: 12 }}>
                              {item.partialMeta.restAssignBanner || item.partialMeta.moneySplitLabel}
                            </div>
                          )}
                        </td>

                        {/* Customer & Area */}
                        <td style={{ maxWidth: 230 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              onClick={(e) => { e.stopPropagation(); handleOpenCustomer(item); }}
                              style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--ck-text)' }}
                            >
                              {item.customerName}
                            </button>
                            {item.phone && (
                              <a
                                href={`tel:${item.phone}`}
                                onClick={(e) => e.stopPropagation()}
                                className="tabular"
                                style={{ fontSize: 11, color: 'var(--ck-text-dim)', textDecoration: 'none' }}
                              >
                                {displayPhone}
                              </a>
                            )}
                          </div>
                          {(item.area || item.address) && (
                            <div
                              style={{
                                fontSize: 11,
                                color: 'var(--ck-text-muted)',
                                marginTop: 2,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={[item.area, item.address].filter(Boolean).join(' · ')}
                            >
                              {item.area ? `${item.area}` : ''}
                              {item.area && item.address ? ' · ' : ''}
                              {item.address || ''}
                            </div>
                          )}
                        </td>

                        {/* Schedule */}
                        <td className="tabular" style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>
                          <div style={{ color: 'var(--ck-text-dim)' }}>
                            <span style={{ color: 'var(--ck-text-muted)' }}>P:</span>{' '}
                            <strong style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{formatDispatchSchedule(item.pickupDay, pSlot)}</strong>
                            <span style={{ color: 'var(--ck-border-strong)', margin: '0 5px' }}>·</span>
                            <span style={{ color: 'var(--ck-text-muted)' }}>D:</span>{' '}
                            <strong style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{formatDispatchSchedule(item.dropDay, dSlot)}</strong>
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                            Booked {formatShortIstDateTime(item.bookedMs)}
                            {item.actualPickedUpDay ? ` · Pickup ${formatShortIstDate(item.actualPickedUpDay)}` : ''}
                            {item.actualDeliveredDay ? ` · Delivery ${formatShortIstDate(item.actualDeliveredDay)}` : ''}
                          </div>
                        </td>

                        {/* Riders */}
                        <td style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}>
                          {item.isPureStoreWalkIn ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--ck-text-dim)' }}>
                              <Store size={12} /> Store Counter
                            </span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', width: 14 }}>P:</span>
                                {renderRiderLink(item.pickupRiderKey, item.pickupRiderName, item.pickupRiderAssigned, item, 'P')}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', width: 14 }}>D:</span>
                                {renderRiderLink(item.deliveryRiderKey, item.deliveryRiderName, item.deliveryRiderAssigned, item, 'D')}
                              </div>
                            </div>
                          )}
                        </td>

                        {/* Bags & Services */}
                        <td style={{ maxWidth: 210 }}>
                          {item.bagCodes.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: services.length > 0 ? 3 : 0 }}>
                              {item.bagCodes.map((code) => (
                                <button
                                  key={code}
                                  type="button"
                                  style={bagChipStyle}
                                  onClick={(e) => { e.stopPropagation(); openBag(code); }}
                                  title={`Open bag ${code} on Floor Map`}
                                >
                                  {code}
                                </button>
                              ))}
                            </div>
                          )}
                          {item.stillBoundBagCodes?.length > 0 && (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, fontWeight: 600, color: 'var(--ck-warn)', marginBottom: 2 }}>
                              <AlertTriangle size={11} /> Bound: {item.stillBoundBagCodes.join(', ')}
                            </div>
                          )}
                          {services.length > 0 ? (
                            <div
                              style={{
                                fontSize: 11,
                                color: 'var(--ck-text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={services.join(', ')}
                            >
                              {services.slice(0, 2).join(', ')}
                              {services.length > 2 ? ` +${services.length - 2}` : ''}
                            </div>
                          ) : item.bagCodes.length === 0 ? (
                            <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>—</span>
                          ) : null}
                        </td>

                        {/* Actions */}
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                            {renderPrimaryCta(item, true)}
                            <button
                              type="button"
                              className="ck-btn-ghost"
                              style={{ fontSize: 11, padding: '4px 7px', borderRadius: 6 }}
                              onClick={(e) => { e.stopPropagation(); handleEditOrder(item.id); }}
                            >
                              Edit
                            </button>
                            {onManageBags && (
                              <button
                                type="button"
                                className="ck-btn-ghost"
                                style={{ fontSize: 11, padding: '4px 7px', borderRadius: 6 }}
                                onClick={() => onManageBags({ id: item.id, order: item.order })}
                              >
                                Bags
                              </button>
                            )}
                            <button
                              type="button"
                              className="ck-btn-ghost"
                              style={{ fontSize: 11, padding: '4px 6px', borderRadius: 6 }}
                              onClick={() => handleOpenAllOrders(item.id)}
                              title="Open in All Orders"
                              aria-label={`Open ${item.orderNumber} in All Orders`}
                            >
                              <ArrowRight size={12.5} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* Structured 3-Zone Utilitarian Cards View */
        <div style={{ display: 'flex', flexDirection: 'column', gap: groupByRider ? 14 : 10 }}>
          {(groupByRider ? groupedItems : [{ key: '__flat__', label: '', items: itemsWin.visible }]).map((grp) => (
            <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {groupByRider && (
                <div
                  className="ck-bento"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: 10,
                    background: 'var(--ck-surface-2)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 12.5, color: 'var(--ck-text)' }}>
                    <Bike size={13.5} style={{ color: 'var(--ck-text-muted)' }} />
                    {grp.key !== UNASSIGNED_RIDER_KEY && grp.key !== '__in_store__' ? (
                      <button type="button" className="ck-link-btn" onClick={() => openRiderDrawer(grp.key)}>
                        {grp.label}
                      </button>
                    ) : (
                      <span>{grp.label}</span>
                    )}
                  </span>
                  <span className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
                    {grp.items.length} order{grp.items.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 330px), 1fr))',
                  gap: 10,
                  alignItems: 'start',
                }}
              >
                {grp.items.map((item) => {
                  const meta = getBucketMeta(item, activeBucket, referenceDay, istToday);
                  const services = formatServicesInline(item.order, verifications?.[item.id]);
                  const priorityMeta = isActivePriorityOrder(item.order) ? getPriorityMeta(item.order) : null;
                  const pSlot = formatSlot24h(item.pickupSlot);
                  const dSlot = formatSlot24h(item.dropSlot);
                  const displayPhone = item.phone ? (showRawPhone ? item.phone : maskPhone(item.phone)) : '';

                  return (
                    <div
                      key={item.id}
                      className="ck-bento ck-bento-interactive"
                      onClick={() => openOrderDetails(item.id)}
                      style={{
                        borderRadius: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        overflow: 'hidden',
                        minWidth: 0,
                        cursor: 'pointer',
                        borderColor: priorityMeta ? 'var(--ck-warn-border)' : undefined,
                      }}
                    >
                      {/* Zone 1: Header */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '10px 13px',
                          borderBottom: '1px solid var(--ck-border)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
                          <span className={`ck-dot ${meta.dotClass}`} />
                          <button
                            type="button"
                            className="ck-link-btn tabular"
                            onClick={(e) => { e.stopPropagation(); handleEditOrder(item.id); }}
                            style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontSize: 13.5,
                              fontWeight: 700,
                              color: 'var(--ck-text)',
                            }}
                          >
                            {item.orderNumber}
                          </button>
                          {priorityMeta && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                fontSize: 9.5,
                                fontWeight: 700,
                                color: 'var(--ck-warn)',
                                background: 'var(--ck-warn-soft)',
                                border: '1px solid var(--ck-warn-border)',
                                borderRadius: 4,
                                padding: '1px 4px',
                              }}
                              title={priorityMeta.reason || 'Priority order'}
                            >
                              <Zap size={9} /> {priorityMeta.label || 'PRIORITY'}
                            </span>
                          )}
                          {item.isEmployeeOrder && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 600,
                                color: 'var(--ck-violet)',
                                border: '1px solid var(--ck-violet-border)',
                                borderRadius: 4,
                                padding: '1px 4px',
                              }}
                            >
                              EMP
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: meta.fg,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.partialMeta?.partReadyLabel || meta.label}
                        </span>
                      </div>

                      {/* Zone 2: Body */}
                      <div style={{ padding: '11px 13px', display: 'flex', flexDirection: 'column', gap: 9 }}>
                        {(item.partialMeta?.restAssignBanner || item.partialMeta?.moneySplitLabel) && (
                          <div style={{ fontSize: 11, fontWeight: 600, padding: '4px 8px', borderRadius: 6, background: item.partialMeta.amountDue > 0 ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', color: item.partialMeta.amountDue > 0 ? 'var(--ck-warn)' : 'var(--ck-accent-2)', border: `1px solid ${item.partialMeta.amountDue > 0 ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}` }}>
                            {item.partialMeta.restAssignBanner || item.partialMeta.moneySplitLabel}
                          </div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            onClick={(e) => { e.stopPropagation(); handleOpenCustomer(item); }}
                            style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}
                          >
                            {item.customerName}
                          </button>
                          {item.phone && (
                            <a
                              href={`tel:${item.phone}`}
                              onClick={(e) => e.stopPropagation()}
                              className="tabular"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 11.5,
                                color: 'var(--ck-text-dim)',
                                textDecoration: 'none',
                              }}
                            >
                              <Phone size={11} /> {displayPhone}
                            </a>
                          )}
                        </div>

                        {(item.area || item.address) && (
                          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', lineHeight: 1.4, wordBreak: 'break-word' }}>
                            {item.area && (
                              <strong style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                                {item.area}
                              </strong>
                            )}
                            {item.area && item.address ? ' · ' : ''}
                            {item.address}
                          </div>
                        )}

                        {/* Tight 2-Col Schedule / Riders Grid (stacked on narrow phones) */}
                        <div
                          className="tabular"
                          style={{
                            display: 'grid',
                            gridTemplateColumns: isNarrowPhone ? 'minmax(0, 1fr)' : 'minmax(0, 1.15fr) minmax(0, 1fr)',
                            gap: isNarrowPhone ? 8 : 10,
                            padding: '8px 10px',
                            borderRadius: 8,
                            background: 'var(--ck-surface-2)',
                            border: '1px solid var(--ck-border)',
                            fontSize: 11,
                            color: 'var(--ck-text-dim)',
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                            <div>
                              <span style={{ color: 'var(--ck-text-muted)' }}>Pickup:</span>{' '}
                              <strong style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{formatDispatchSchedule(item.pickupDay, pSlot)}</strong>
                            </div>
                            <div>
                              <span style={{ color: 'var(--ck-text-muted)' }}>Drop:</span>{' '}
                              <strong style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{formatDispatchSchedule(item.dropDay, dSlot)}</strong>
                            </div>
                            <div style={{ color: 'var(--ck-text-muted)', fontSize: 10.5 }}>
                              Booked {formatShortIstDateTime(item.bookedMs)}
                            </div>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                              minWidth: 0,
                              borderLeft: isNarrowPhone ? 'none' : '1px solid var(--ck-border)',
                              paddingLeft: isNarrowPhone ? 0 : 10,
                              borderTop: isNarrowPhone ? '1px solid var(--ck-border)' : 'none',
                              paddingTop: isNarrowPhone ? 7 : 0,
                            }}
                          >
                            {item.isPureStoreWalkIn ? (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--ck-text-dim)' }}>
                                <Store size={11.5} /> Store Counter
                              </div>
                            ) : (
                              <>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                                  <span style={{ color: 'var(--ck-text-muted)' }}>P:</span>
                                  {renderRiderLink(item.pickupRiderKey, item.pickupRiderName, item.pickupRiderAssigned, item, 'P')}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                                  <span style={{ color: 'var(--ck-text-muted)' }}>D:</span>
                                  {renderRiderLink(item.deliveryRiderKey, item.deliveryRiderName, item.deliveryRiderAssigned, item, 'D')}
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {(item.bagCodes.length > 0 || services.length > 0 || item.stillBoundBagCodes?.length > 0) && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                            {item.bagCodes.map((code) => (
                              <button
                                key={code}
                                type="button"
                                style={bagChipStyle}
                                onClick={(e) => { e.stopPropagation(); openBag(code); }}
                                title={`Open bag ${code} on Floor Map`}
                              >
                                {code}
                              </button>
                            ))}
                            {item.stillBoundBagCodes?.length > 0 && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, fontWeight: 600, color: 'var(--ck-warn)' }}>
                                <AlertTriangle size={11} /> Bound: {item.stillBoundBagCodes.join(', ')}
                              </span>
                            )}
                            {services.length > 0 && (
                              <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }} title={services.join(', ')}>
                                {services.slice(0, 3).join(' · ')}
                                {services.length > 3 ? ` +${services.length - 3}` : ''}
                              </span>
                            )}
                          </div>
                        )}

                        {item.delayInfo?.isOperationalDelay && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 600, color: 'var(--ck-danger)' }}>
                            <AlertTriangle size={12} /> {item.delayInfo.delayText}
                          </div>
                        )}
                      </div>

                      {/* Zone 3: Footer Actions */}
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '8px 13px',
                          borderTop: '1px solid var(--ck-border)',
                          background: 'var(--ck-surface-2)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {renderPrimaryCta(item, false)}
                          <button
                            type="button"
                            className="ck-btn-ghost"
                            style={{ fontSize: 11.5, padding: '5px 8px', borderRadius: 6 }}
                            onClick={() => handleEditOrder(item.id)}
                          >
                            <FileEdit size={11.5} /> Edit
                          </button>
                          {onManageBags && (
                            <button
                              type="button"
                              className="ck-btn-ghost"
                              style={{ fontSize: 11.5, padding: '5px 8px', borderRadius: 6 }}
                              onClick={() => onManageBags({ id: item.id, order: item.order })}
                            >
                              <Package size={11.5} /> Bags
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="ck-btn-ghost"
                          style={{ fontSize: 11.5, padding: '5px 8px', borderRadius: 6 }}
                          onClick={() => handleOpenAllOrders(item.id)}
                        >
                          Orders <ArrowRight size={11.5} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {!groupByRider && itemsWin.hasMore && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '14px 0 4px' }}>
          <div ref={itemsWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
          <button
            type="button"
            className="ck-btn-secondary"
            onClick={itemsWin.showMore}
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            Show more ({itemsWin.visible.length} of {itemsWin.total})
          </button>
        </div>
      )}

      {/* In-Place Rider Dispatch Detail Drawer */}
      <SlideOverDrawer
        open={Boolean(inspectedRiderId && inspectedRiderRow)}
        onClose={() => setInspectedRiderId('')}
        title={inspectedRiderRow ? `${inspectedRiderRow.riderName} · Dispatch` : 'Rider Dispatch'}
        subtitle={inspectedRiderRow ? `IST ${fmtDay(referenceDay)} · ${inspectedRiderRow.riderId === UNASSIGNED_RIDER_KEY ? 'Unassigned active orders' : (inspectedRiderRow.onDuty ? 'On Duty' : 'Off Duty')}` : ''}
        widthClass="max-w-[600px]"
        zIndex={9350}
      >
        {inspectedRiderRow && (() => {
          const isUnassigned = inspectedRiderRow.riderId === UNASSIGNED_RIDER_KEY;
          const rPhone = inspectedRiderRow.phone || '';
          const rDisplayPhone = rPhone ? (showRawPhone ? rPhone : maskPhone(rPhone)) : '';
          const rTabs = [
            { id: 'all', label: `All (${inspectedRiderOrders.all.length})` },
            { id: 'open', label: `Open (${inspectedRiderOrders.open.length})` },
            { id: 'completed', label: `Completed (${inspectedRiderOrders.completed.length})` },
            { id: 'pickups', label: `Pickups (${inspectedRiderOrders.pendingPickups.length + inspectedRiderOrders.completedPickups.length})` },
            { id: 'deliveries', label: `Deliveries (${inspectedRiderOrders.pendingDeliveries.length + inspectedRiderOrders.completedDeliveries.length})` },
            { id: 'upcoming', label: `Upcoming (${inspectedRiderOrders.upcoming.length})` },
          ];
          const tabItems = (() => {
            if (riderDrawerTab === 'open') return inspectedRiderOrders.open.map((item) => ({ item, legs: [] }));
            if (riderDrawerTab === 'completed') return inspectedRiderOrders.completed.map((item) => ({ item, legs: [] }));
            if (riderDrawerTab === 'pickups') {
              return [
                ...inspectedRiderOrders.pendingPickups.map((item) => ({ item, legs: ['pickup'] })),
                ...inspectedRiderOrders.completedPickups.map((item) => ({ item, legs: ['pickup'] })),
              ];
            }
            if (riderDrawerTab === 'deliveries') {
              return [
                ...inspectedRiderOrders.pendingDeliveries.map((item) => ({ item, legs: ['delivery'] })),
                ...inspectedRiderOrders.completedDeliveries.map((item) => ({ item, legs: ['delivery'] })),
              ];
            }
            if (riderDrawerTab === 'upcoming') return inspectedRiderOrders.upcoming.map((item) => ({ item, legs: [] }));
            return inspectedRiderOrders.all;
          })();

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, color: 'var(--ck-text)' }}>
              {/* Contact + Duty + Actions */}
              <div className="ck-bento" style={{ padding: '12px 13px', borderRadius: 11, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    {!isUnassigned && (
                      <span className={`ck-pill ck-pill-xs ${inspectedRiderRow.onDuty ? 'ck-pill-ok' : 'ck-pill-neutral'}`}>
                        {inspectedRiderRow.onDuty ? 'On Duty' : 'Off Duty'}
                      </span>
                    )}
                    {rPhone && (
                      <a
                        href={`tel:${rPhone}`}
                        className="tabular"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--ck-accent-2)', textDecoration: 'none', fontWeight: 600 }}
                      >
                        <Phone size={12} /> {rDisplayPhone}
                      </a>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        setRiderFilter(inspectedRiderRow.riderId);
                        setActiveBucket('all');
                        setInspectedRiderId('');
                      }}
                    >
                      Filter Dispatch Board
                    </button>
                    {!isUnassigned && (
                      <button
                        type="button"
                        className="ck-btn-primary"
                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                        onClick={() => {
                          const target = inspectedRiderRow.riderId;
                          setInspectedRiderId('');
                          openRider(target);
                        }}
                      >
                        Manage Profile <ArrowUpRight size={12} />
                      </button>
                    )}
                  </div>
                </div>
                {!isUnassigned && inspectedRiderRow.assignedAreas?.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {inspectedRiderRow.assignedAreas.map((a) => (
                      <span key={a} className="ck-pill ck-pill-xs ck-pill-blue">{a}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* 5-Stat Scorecard */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))', gap: 8 }}>
                {[
                  { label: 'Total Handled', val: inspectedRiderRow.totalHandled, color: 'var(--ck-text)' },
                  { label: `Done (${dayShort})`, val: inspectedRiderRow.totalDoneToday, sub: `${inspectedRiderRow.pickupsTodayDone}P · ${inspectedRiderRow.deliveriesTodayDone}D`, color: 'var(--ck-ok)' },
                  { label: 'Active Open', val: inspectedRiderRow.totalOpen, sub: 'Active legs', color: 'var(--ck-accent-2)' },
                  { label: 'Delayed', val: inspectedRiderRow.totalDelayed, color: inspectedRiderRow.totalDelayed > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)' },
                  { label: 'Upcoming', val: inspectedRiderRow.totalUpcoming, color: 'var(--ck-violet)' },
                ].map((c) => (
                  <div key={c.label} className="ck-bento" style={{ padding: '9px 10px', borderRadius: 10 }}>
                    <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>
                      {c.label}
                    </div>
                    <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: c.color, lineHeight: 1.2, marginTop: 2 }}>
                      {c.val}
                    </div>
                    {c.sub && (
                      <div className="tabular" style={{ fontSize: 10, color: 'var(--ck-text-dim)', marginTop: 1 }}>{c.sub}</div>
                    )}
                  </div>
                ))}
              </div>

              {/* Completion Progress Bar */}
              <div className="ck-bento" style={{ padding: '10px 12px', borderRadius: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, marginBottom: 6 }}>
                  <span style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                    Completion ({dayShort})
                  </span>
                  <span className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                    {inspectedRiderRow.totalDoneToday} / {inspectedRiderRow.totalTodayScheduled} ({inspectedRiderRow.completionPct}%)
                  </span>
                </div>
                <div style={{ height: 6, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      width: `${inspectedRiderRow.completionPct}%`,
                      background: 'var(--ck-ok)',
                      borderRadius: 999,
                      transition: 'width 240ms var(--ck-ease)',
                    }}
                  />
                </div>
              </div>

              {/* Segmented Tabs */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {rTabs.map((t) => {
                  const active = riderDrawerTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRiderDrawerTab(t.id)}
                      style={{
                        minHeight: 34,
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                        background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                        color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'var(--ck-font)',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* Order Cards List */}
              {tabItems.length === 0 ? (
                <div className="ck-bento" style={{ padding: 24, borderStyle: 'dashed', textAlign: 'center', fontSize: 12.5, color: 'var(--ck-text-muted)' }}>
                  No orders in this section for {inspectedRiderRow.riderName}.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {tabItems.map(({ item, legs }) => {
                    const meta = getBucketMeta(item, riderDrawerTab === 'pickups' ? 'pickup_today' : riderDrawerTab === 'deliveries' ? 'delivery_today' : 'all', referenceDay, istToday);
                    const priorityMeta = isActivePriorityOrder(item.order) ? getPriorityMeta(item.order) : null;
                    const pSlot = formatSlot24h(item.pickupSlot);
                    const dSlot = formatSlot24h(item.dropSlot);
                    const legText = legs?.length === 2 ? 'P+D' : legs?.[0] === 'pickup' ? 'P' : legs?.[0] === 'delivery' ? 'D' : '';
                    return (
                      <div
                        key={`${riderDrawerTab}-${item.id}`}
                        className="ck-bento ck-bento-interactive"
                        onClick={() => openOrderDetails(item.id)}
                        style={{ padding: '11px 12px', borderRadius: 11, cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6, borderColor: priorityMeta ? 'var(--ck-warn-border)' : undefined }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className={`ck-dot ${meta.dotClass}`} />
                            <span className="tabular" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 700, fontSize: 13 }}>
                              {item.orderNumber}
                            </span>
                            {priorityMeta && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 2,
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  color: 'var(--ck-warn)',
                                  background: 'var(--ck-warn-soft)',
                                  border: '1px solid var(--ck-warn-border)',
                                  borderRadius: 4,
                                  padding: '1px 4px',
                                }}
                              >
                                <Zap size={9} /> {priorityMeta.label || 'PRIORITY'}
                              </span>
                            )}
                            {legText && (
                              <span className="ck-pill ck-pill-xs ck-pill-neutral">{legText}</span>
                            )}
                          </div>
                          <span style={{ fontSize: 11, fontWeight: 600, color: meta.fg }}>{meta.label}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontSize: 12.5, fontWeight: 600 }}
                            onClick={(e) => { e.stopPropagation(); handleOpenCustomer(item); }}
                          >
                            {item.customerName}
                          </button>
                          {item.area && <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{item.area}</span>}
                        </div>
                        <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                          P: {formatDispatchSchedule(item.pickupDay, pSlot)} · D: {formatDispatchSchedule(item.dropDay, dSlot)}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {item.bagCodes.map((code) => (
                              <button key={code} type="button" style={bagChipStyle} onClick={() => openBag(code)}>
                                {code}
                              </button>
                            ))}
                          </div>
                          {!isViewer && !item.isDelivered && !item.isPureStoreWalkIn && (
                            <button
                              type="button"
                              className="ck-btn-secondary"
                              style={{ padding: '4px 9px', fontSize: 11 }}
                              onClick={() => setAssigningItem(item)}
                            >
                              <Bike size={11} /> Reassign
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </SlideOverDrawer>

      {/* Styled In-App Confirmation Modal (portaled Sheet) */}
      {confirmAction?.kind === 'walkin_collect' && getManualDeliveryDueState(confirmAction.item?.order || {}).requiresPaymentPrompt ? (
        <ManualDeliveryPaymentModal
          open={true}
          orderLabel={confirmAction.item.orderNumber || ''}
          customerName={confirmAction.item.customerName || ''}
          dueState={getManualDeliveryDueState(confirmAction.item.order || {})}
          defaultOutcome="upi"
          submitting={Boolean(busyActionId)}
          title="Confirm walk-in payment before marking collected"
          confirmLabel="Confirm & Mark Collected"
          onClose={() => setConfirmAction(null)}
          onConfirm={(choice) => executeMarkWalkInCollected(confirmAction.item, choice)}
        />
      ) : null}

      {confirmAction && !(confirmAction.kind === 'walkin_collect' && getManualDeliveryDueState(confirmAction.item?.order || {}).requiresPaymentPrompt) && (
        <Sheet
          title={confirmAction.kind === 'walkin_collect' ? 'Confirm Walk-In Collection' : 'Free Still-Bound Bags'}
          onClose={() => !busyActionId && setConfirmAction(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                background: confirmAction.kind === 'walkin_collect' ? 'var(--ck-accent-soft)' : 'var(--ck-warn-soft)',
                border: `1px solid ${confirmAction.kind === 'walkin_collect' ? 'var(--ck-accent-border)' : 'var(--ck-warn-border)'}`,
                borderRadius: 10,
                padding: '12px 14px',
                fontSize: 13,
                color: 'var(--ck-text)',
                lineHeight: 1.5,
              }}
            >
              {confirmAction.kind === 'walkin_collect' ? (() => {
                const pm = getOrderPartialMeta(confirmAction.item.order);
                return (
                  <>
                    Mark Store Walk-In <strong>{confirmAction.item.orderNumber}</strong> ({confirmAction.item.customerName}) as{' '}
                    <strong>Collected</strong> and free any linked jute bags back to the crate return queue?
                    <div style={{ marginTop: 8, fontSize: 12, fontWeight: 700, color: pm.amountDue > 0 ? 'var(--ck-warn)' : 'var(--ck-ok)' }}>
                      {pm.amountDue > 0
                        ? `Collect ₹${fmtInrPlain(pm.amountDue)} remaining${pm.amountPaid > 0 ? ` (Paid ₹${fmtInrPlain(pm.amountPaid)} already)` : ''}.`
                        : 'Paid in full.'}
                    </div>
                  </>
                );
              })() : (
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
                style={{ boxShadow: 'none' }}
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

      {assigningItem && !isViewer && (
        <AssignRiderSheet
          row={{
            id: assigningItem.id,
            order: assigningItem.order,
            globalOrderNumber: assigningItem.globalOrderNumber,
            customer: assigningItem.customerName,
            address: assigningItem.address,
            orderStatus: assigningItem.order?.orderStatus || assigningItem.order?.status || assigningItem.statusLabel || '',
            pickupRider: assigningItem.pickupRiderName || '',
            riderName: assigningItem.deliveryRiderName || assigningItem.pickupRiderName || '',
          }}
          onClose={() => setAssigningItem(null)}
        />
      )}
    </div>
  );
}
