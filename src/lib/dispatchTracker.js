import {
  classifyOrderDelay,
  compareDelayedOrders,
  resolveDropDay,
  resolveOrderPhase,
  resolvePickupDay,
  todayIstDay,
  tsValueToMs,
} from './delayClassification.js';
import {
  hasBeenPickedUp,
  humanizeOrderStatus,
  isCancelledOrder,
  isManualBackdatedCleanupOrder,
  isOrderDelivered,
  safeString,
} from './orders.js';
import { formatShortIstDate } from './timeFormat.js';
import {
  extractOrderCoordinates,
  normalizeAreaKey,
  resolveActivatedArea,
} from './puneAreas.js';
import { isActiveDispatchRider, isPureStoreWalkIn, isTestOrderLike, isTestRiderLike, isWalkInOrder } from './walkIn.js';
import { bagDisplayCode } from './darkStore.js';
import { collectRiderPartialTrips, getOrderPartialMeta } from './partialDelivery.js';

export const UNASSIGNED_RIDER_KEY = '__unassigned__';

const RAW_SPEED_TOKEN_LABELS = {
  standard: 'Standard (48h)',
  regular: 'Standard (48h)',
  express: 'Express',
  ultra_fast: 'Ultra Fast',
  ultrafast: 'Ultra Fast',
  instant: 'Ultra Fast',
};

/**
 * Deduplicates day prefixes and normalizes raw ISO dates / speed tokens inside dispatch schedule strings:
 * - "2026-12-29", "29 Dec · 18:00 - 22:00" -> "29 Dec · 18:00 - 22:00"
 * - "Wed, 30 Dec", "Tomorrow, 30 Dec" -> "Wed, 30 Dec"
 * - "", "standard" -> "Standard (48h)"
 */
export function formatDispatchSchedule(dayStr, slotStr = '') {
  const rawDay = String(dayStr || '').trim();
  const cleanDay = /^\d{4}-\d{2}-\d{2}/.test(rawDay)
    ? formatShortIstDate(rawDay.slice(0, 10))
    : rawDay;
  const rawSlot = String(slotStr || '').trim();
  const speedKey = rawSlot.toLowerCase().replace(/\s+/g, '_');
  const cleanSlot = RAW_SPEED_TOKEN_LABELS[speedKey] || rawSlot;
  if (!cleanDay && !cleanSlot) return '—';
  if (!cleanSlot) return cleanDay;
  if (!cleanDay) return cleanSlot;
  const escaped = cleanDay.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const dayNoWeekday = cleanDay.replace(/^(?:Today|Tomorrow|Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s*/i, '').trim();
  const dayNoYear = dayNoWeekday.replace(/,?\s*\b20\d{2}\b$/, '').trim();
  const escShort = dayNoWeekday.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escNoYear = dayNoYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = cleanSlot
    .replace(/^\d{4}-\d{2}-\d{2}\s*[·•,-]?\s*/i, '')
    .replace(/^(?:Today|Tomorrow|Yesterday),?\s+\d{1,2}\s+[A-Za-z]{3}(?:,?\s*20\d{2})?\s*[·•,-]?\s*/i, '')
    .replace(new RegExp(`^(?:(?:Today|Tomorrow|Yesterday|[A-Za-z]{3,9}),?\\s*)?${escaped}\\s*[·•,-]?\\s*`, 'i'), '')
    .replace(new RegExp(`^(?:(?:Today|Tomorrow|Yesterday|[A-Za-z]{3,9}),?\\s*)?${escShort}\\s*[·•,-]?\\s*`, 'i'), '')
    .replace(new RegExp(`^(?:(?:Today|Tomorrow|Yesterday|[A-Za-z]{3,9}),?\\s*)?${escNoYear}\\s*[·•,-]?\\s*`, 'i'), '')
    .replace(/^(?:Today|Tomorrow|Yesterday)\s*$/i, '')
    .trim();
  if (!stripped) return cleanDay;
  const hasDatePrefix = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+)?\d{1,2}\s+[A-Za-z]{3}\b/i.test(stripped);
  return hasDatePrefix ? stripped : `${cleanDay} · ${stripped}`;
}

/**
 * Canonical unassigned active-leg order count shared across Overview, Orders, Dispatch, and Riders.
 */
export function countCanonicalUnassigned(classifiedOrders = []) {
  const ids = new Set();
  for (const item of classifiedOrders || []) {
    if (!item || item.isPureStoreWalkIn || item.walkInBucket || item.isDelivered) continue;
    const isActivePickupUnassigned =
      (item.pickupBucket === 'pickup_today_pending' || item.pickupBucket === 'pickup_delayed' || item.pickupBucket === 'pickup_future')
      && !item.pickupRiderAssigned;
    const isActiveDeliveryUnassigned =
      (item.deliveryBucket === 'delivery_today_pending' || item.deliveryBucket === 'delivery_delayed' || item.deliveryBucket === 'delivery_future')
      && !item.deliveryRiderAssigned;
    if (isActivePickupUnassigned || isActiveDeliveryUnassigned) {
      ids.add(item.id);
    }
  }
  return ids.size;
}

const TERMINAL_STATUS_VALUES = new Set(['delivered', 'delivered_at_next_door', 'completed']);

const PURE_STORE_ADDRESS_RE = /^(store\s*walk[-\s]*in|walk[-\s]*in|andes(\s+laundry(\s+store)?)?|dark\s*store|self\s*pickup|store\s*pickup|counter|shop|unknown|n\/a|-)$/i;

export function isWalkInDropOff(order) {
  return isWalkInOrder(order);
}
export { isPureStoreWalkIn };

function lifecycleRank(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (!s) return 0;
  if (s.includes('partial')) return 46;
  if (TERMINAL_STATUS_VALUES.has(s) || s.includes('delivered')) return 60;
  if (s.includes('out for delivery') || s.includes('delivery partner')) return 50;
  if (s.includes('ready for delivery') || s.includes('ready for dispatch') || s === 'ready') return 45;
  if (
    s.includes('washing')
    || s.includes('drying')
    || s.includes('ironing')
    || s.includes('folding')
    || s.includes('processing')
    || s.includes('reached laundry')
    || s.includes('reached store')
    || s.includes('at_store')
    || s.includes('in_store')
  ) {
    return 35;
  }
  if (s.includes('picked up') || s.includes('picked_up') || s.includes('order picked')) return 25;
  if (s.includes('pickup partner') || s.includes('out for pickup')) return 15;
  if (s.includes('confirm')) return 10;
  return 5;
}

function dayDiffIst(fromDay, toDay) {
  if (!fromDay || !toDay) return 0;
  const a = Date.parse(`${String(fromDay).slice(0, 10)}T12:00:00+05:30`);
  const b = Date.parse(`${String(toDay).slice(0, 10)}T12:00:00+05:30`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400e3);
}

export const DISPATCH_BUCKETS = [
  { id: 'pickup_today', label: 'Pickups Today' },
  { id: 'delivery_today', label: 'Deliveries Today' },
  { id: 'pickup_delayed', label: 'Pickups Delayed' },
  { id: 'delivery_delayed', label: 'Deliveries Delayed' },
  { id: 'pickup_future', label: 'Upcoming Pickups' },
  { id: 'delivery_future', label: 'Upcoming Deliveries' },
  { id: 'store_walkins', label: 'Store Walk-Ins' },
  { id: 'all', label: 'All Matching' },
];

export function getDispatchSubFilters(dayShort = 'Today') {
  const labelDay = String(dayShort || 'Today').trim() || 'Today';
  return {
    pickup_today: [
      { id: 'all', label: `All (${labelDay})` },
      { id: 'pending', label: 'Pending' },
      { id: 'done', label: 'Picked Up' },
    ],
    delivery_today: [
      { id: 'rider', label: 'Rider Deliveries (Active + Done)' },
      { id: 'pending', label: 'Out / Ready' },
      { id: 'done', label: 'Delivered' },
      { id: 'in_store', label: `In Store (Due ${labelDay})` },
      { id: 'holds', label: 'Customer Delayed' },
      { id: 'cleanup', label: 'Manual Cleanups' },
    ],
    delivery_delayed: [
      { id: 'delivery_only', label: 'Delivery Leg Delayed' },
      { id: 'in_store', label: 'In-Store Processing Delayed' },
      { id: 'all', label: 'All Overdue (Delivery + Store)' },
    ],
    delivery_future: [
      { id: 'all', label: 'All Upcoming' },
      { id: 'ready', label: 'Ready / Assigned' },
      { id: 'in_store', label: 'In Store (Processing)' },
    ],
    store_walkins: [
      { id: 'active', label: 'Active Walk-Ins' },
      { id: 'ready', label: 'Ready for Pickup' },
      { id: 'in_store', label: 'In Store' },
      { id: 'collected', label: 'Collected' },
    ],
  };
}

export const DISPATCH_SUB_FILTERS = getDispatchSubFilters('Today');

function looksLikeRawUid(s) {
  const t = String(s || '').trim();
  if (!t) return true;
  return !t.includes(' ') && t.length >= 20 && /^[A-Za-z0-9_-]+$/.test(t);
}

function cleanHumanRiderName(raw, fallback = '') {
  const candidates = [raw, fallback];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s && !looksLikeRawUid(s) && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined') {
      return s;
    }
  }
  return '';
}

function msToIstDay(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function firstValidMs(values) {
  for (const v of values) {
    const ms = tsValueToMs(v);
    if (ms && ms > 0) return ms;
  }
  return 0;
}

function zoneTimeMs(order, keys) {
  const zt = order?.zoneTimes;
  if (!zt || typeof zt !== 'object') return 0;
  const lowered = {};
  for (const [k, v] of Object.entries(zt)) {
    lowered[String(k || '').toLowerCase().trim()] = v;
  }
  for (const key of keys) {
    const ms = tsValueToMs(lowered[key]);
    if (ms && ms > 0) return ms;
  }
  return 0;
}

export function buildCanonicalRiderIndex(riders = []) {
  const byKey = new Map();
  const allByKey = new Map();
  const byName = new Map();
  const list = [];

  for (const r of riders || []) {
    if (!r) continue;
    const id = String(r.id || r.riderId || r.uid || '').trim();
    if (!id) continue;

    const emailPrefix = String(r.email || '').includes('@') ? String(r.email).split('@')[0] : '';
    const phoneFallback = r.phone || r.mobile ? `Rider ${String(r.phone || r.mobile).trim()}` : '';
    const name =
      cleanHumanRiderName(r.name || r.fullName || r.displayName || r.riderName)
      || cleanHumanRiderName(emailPrefix)
      || cleanHumanRiderName(phoneFallback)
      || 'Rider';

    const active = isActiveDispatchRider(r);
    const isTest = isTestRiderLike(r);
    const entry = {
      id,
      name,
      phone: String(r.phone || r.mobile || '').trim(),
      onDuty: r.onDuty === true,
      assignedAreas: Array.isArray(r.assignedAreas) ? r.assignedAreas : [],
      partialHistory: r.partialHistory && typeof r.partialHistory === 'object' ? r.partialHistory : null,
      isActiveFleet: active,
      isTestRider: isTest,
      historicalLabel: active ? name : `${name} (Inactive)`,
    };

    for (const k of [r.id, r.uid, r.riderId, r.authUid, r.userId]) {
      const clean = String(k || '').trim();
      if (clean && !allByKey.has(clean)) allByKey.set(clean, entry);
    }

    if (!active) continue;

    list.push(entry);
    for (const k of [r.id, r.uid, r.riderId]) {
      const clean = String(k || '').trim();
      if (clean) byKey.set(clean, entry);
    }
    const nameKey = name.toLowerCase().trim();
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, entry);
    }
  }

  return { byKey, allByKey, byName, list };
}

function resolveCanonicalRider(rawId, rawName, index) {
  const id = String(rawId || '').trim();
  const name = cleanHumanRiderName(rawName);
  if (id && index?.byKey?.has(id)) {
    const hit = index.byKey.get(id);
    return { key: hit.id, name: hit.name, isAssigned: true };
  }
  if (id && index?.allByKey?.has(id)) {
    const hit = index.allByKey.get(id);
    return { key: hit.id, name: hit.historicalLabel || hit.name, isAssigned: true };
  }
  if (name && index?.byName?.has(name.toLowerCase().trim())) {
    const hit = index.byName.get(name.toLowerCase().trim());
    return { key: hit.id, name: hit.name, isAssigned: true };
  }
  if (id) {
    return {
      key: id,
      name: name || (looksLikeRawUid(id) ? `Former Rider (…${id.slice(-4).toUpperCase()})` : id),
      isAssigned: true,
    };
  }
  if (name) {
    return {
      key: `name:${name.toLowerCase().trim()}`,
      name,
      isAssigned: true,
    };
  }
  return { key: UNASSIGNED_RIDER_KEY, name: 'Unassigned', isAssigned: false };
}

function isExcludedNoiseOrder(order) {
  if (!order) return true;
  if (order.deleted === true || order.isDeleted === true || order.archived === true) return true;
  if (isTestOrderLike(order)) return true;
  if (isCancelledOrder(order)) return true;
  const st = String(order.rawStatus || order.status || order.zoneStatus || '').toLowerCase().trim();
  if (
    st.includes('cancel')
    || st === 'rejected'
    || st === 'refunded'
    || st === 'abandoned'
    || st === 'archived'
  ) {
    return true;
  }
  return false;
}

function extractAddress(order) {
  return String(
    order?.location?.userEnteredAddress
    || order?.location?.address
    || (typeof order?.deliveryAddress === 'string'
      ? order.deliveryAddress
      : order?.deliveryAddress?.address || order?.deliveryAddress?.addressLine)
    || order?.address
    || order?.formattedAddress
    || order?.pickupAddress
    || order?.customerAddress
    || '',
  ).trim();
}

function extractBagCodes(order) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const s = String(v || '').trim().toUpperCase();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  if (Array.isArray(order?.bags)) {
    order.bags.forEach((b) => push(b?.bagCode || b?.short_code || b?.bagId || b?.bag_id || (typeof b === 'string' ? b : '')));
  }
  if (Array.isArray(order?.juteBagIds)) order.juteBagIds.forEach(push);
  if (Array.isArray(order?.receivedJuteBagIds)) order.receivedJuteBagIds.forEach(push);
  return out;
}

function resolveDispatchPhase(order) {
  const raw = String(order?.rawStatus || order?.status || order?.zoneStatus || '')
    .toLowerCase()
    .trim();
  if (!raw.includes('partial') && (isOrderDelivered(order?.status) || isOrderDelivered(order?.zoneStatus) || raw === 'delivered_at_next_door')) {
    return 'terminal';
  }
  const meta = getOrderPartialMeta(order);
  if (meta.isPartReady || order?.partialDeliveryReady === true) {
    return 'delivery';
  }
  if (raw.includes('partial')) {
    return meta.isRestReady || order?.readyOnRack === true ? 'delivery' : 'processing';
  }
  return resolveOrderPhase(order);
}

export function extractActualPickedUpMs(order) {
  if (!order) return 0;
  const fromFields = firstValidMs([
    order.pickedUpAt,
    order.pickupCompletedAt,
    order.picked_up_at,
    order.reachedStoreAt,
    order.reachedLaundryAt,
  ]);
  if (fromFields) return fromFields;
  return zoneTimeMs(order, [
    'order picked up',
    'picked up',
    'picked_up',
    'reached laundry facility',
    'reached store',
    'reached_store',
    'reached_laundry',
  ]);
}

function isDeliveredOrderTruth(order, phase) {
  if (!order) return false;
  if (phase === 'terminal') return true;
  const st = String(order.status || '').toLowerCase().trim();
  const zs = String(order.zoneStatus || '').toLowerCase().trim();
  if (TERMINAL_STATUS_VALUES.has(st) || TERMINAL_STATUS_VALUES.has(zs)) return true;
  if (Boolean(order.deliveredAt || order.deliveryCompletedAt) && Boolean(order.deliveredMarkedBy)) {
    return true;
  }
  return false;
}

function resolveCleanStatusLabel(order, isDelivered, isCustomerHold = false) {
  if (isDelivered) return 'Delivered';
  if (isCustomerHold) return 'Customer Delayed';
  const rawSt = String(order?.status || '').trim();
  const rawZs = String(order?.zoneStatus || '').trim();
  const stLow = rawSt.toLowerCase();
  const zsLow = rawZs.toLowerCase();
  const hasPickupRider = Boolean(String(order?.pickupRiderId || order?.riderId || '').trim());
  const hasExplicitDeliveryRider = Boolean(
    String(order?.deliveryRiderId || order?.deliveryRiderName || '').trim() ||
    (String(order?.riderId || '').trim() && String(order?.riderId || '').trim() !== String(order?.pickupRiderId || '').trim()),
  );
  // Prevent stale zoneStatus from claiming "Pickup · On way" on unassigned pending orders.
  if (
    (stLow === 'pending' || order?.needsManualAssignment === true || order?.unassignedAt) &&
    !hasPickupRider &&
    /pickup partner|out for pickup/i.test(zsLow)
  ) {
    return humanizeOrderStatus(rawSt || 'pending');
  }
  if (
    stLow === 'ready for delivery' &&
    !hasExplicitDeliveryRider &&
    /delivery partner|out for delivery/i.test(zsLow)
  ) {
    return humanizeOrderStatus(rawSt || 'ready for delivery');
  }
  const chosen = rawSt && rawZs
    ? (lifecycleRank(rawSt) > lifecycleRank(rawZs) ? rawSt : rawZs)
    : (rawZs || rawSt || 'pending');
  return humanizeOrderStatus(chosen);
}

export function extractActualDeliveredMs(order) {
  if (!order) return 0;
  const fromFields = firstValidMs([
    order.deliveredAt,
    order.deliveryCompletedAt,
    order.deliveredMarkedAt,
    order.completedAt,
    order.juteBagsDeliveredAt,
  ]);
  if (fromFields) return fromFields;
  return zoneTimeMs(order, [
    'delivered',
    'delivered_at_next_door',
    'completed',
  ]);
}

function detectManualBackdatedCleanup(order, isDelivered, actualDeliveredDay, dropDay, bookedDay) {
  return isManualBackdatedCleanupOrder(order, isDelivered, actualDeliveredDay, dropDay, bookedDay);
}

const EMPTY_RIDER_INDEX = buildCanonicalRiderIndex([]);

export function classifyOrderForDispatch(
  order,
  {
    referenceDay = todayIstDay(),
    nowMs = Date.now(),
    riderIndex = null,
    riders = null,
    bags = [],
    liveBagsByOrderId = null,
  } = {},
) {
  if (isExcludedNoiseOrder(order)) return null;

  const idx = riderIndex || (riders && riders.length > 0 ? buildCanonicalRiderIndex(riders) : EMPTY_RIDER_INDEX);
  const todayRef = todayIstDay(nowMs);
  const rawPhase = resolveDispatchPhase(order);
  const rawStatus = String(order.status || order.zoneStatus || '').toLowerCase().trim();
  const isDelivered = isDeliveredOrderTruth(order, rawPhase);
  const phase = isDelivered ? 'terminal' : rawPhase;
  const walkInDropOff = isWalkInDropOff(order);
  const pureStoreWalkIn = isPureStoreWalkIn(order);
  const pickedUp =
    walkInDropOff
    || hasBeenPickedUp(order.zoneStatus || order.status)
    || isDelivered
    || phase === 'processing'
    || phase === 'delivery';

  const delayInfo = classifyOrderDelay(order, { bags, referenceDay, nowMs, todayRef });
  const isFutureView = referenceDay > todayRef;
  const isPastView = referenceDay < todayRef;
  const pickupDay = delayInfo.pickupDay || resolvePickupDay(order) || '';
  const dropDay = delayInfo.dropDay || resolveDropDay(order) || '';
  const bookedDay = delayInfo.bookedMs ? msToIstDay(delayInfo.bookedMs) : '';

  const actualPickedUpMs = pickedUp && !walkInDropOff ? extractActualPickedUpMs(order) : 0;
  const actualPickedUpDay = actualPickedUpMs ? msToIstDay(actualPickedUpMs) : '';

  const actualDeliveredMs = isDelivered ? extractActualDeliveredMs(order) : 0;
  const actualDeliveredDay = actualDeliveredMs ? msToIstDay(actualDeliveredMs) : '';
  const isManualBackdatedCleanup = detectManualBackdatedCleanup(
    order,
    isDelivered,
    actualDeliveredDay,
    dropDay,
    bookedDay,
  );

  // Pickup rider attribution
  let pickupRider;
  if (pureStoreWalkIn) {
    pickupRider = { key: UNASSIGNED_RIDER_KEY, name: 'Store Counter', isAssigned: false };
  } else if (phase === 'pickup') {
    const rid = order.riderId || order.pickupRiderId || '';
    const rname = order.pickupRiderName || order.riderName || '';
    pickupRider = resolveCanonicalRider(rid, rname, idx);
  } else {
    const hasExplicitDelivery = Boolean(String(order.deliveryRiderId || '').trim());
    const rid = order.pickupRiderId || (!hasExplicitDelivery ? (order.riderId || '') : '');
    const rname = order.pickupRiderName || (!hasExplicitDelivery ? (order.riderName || '') : '');
    pickupRider = resolveCanonicalRider(rid, rname, idx);
  }

  // Delivery rider attribution
  let deliveryRider;
  if (pureStoreWalkIn) {
    deliveryRider = { key: UNASSIGNED_RIDER_KEY, name: 'Store Pickup', isAssigned: false };
  } else if (phase === 'delivery' || isDelivered) {
    const explicitDelivId = String(order.deliveryRiderId || '').trim();
    const explicitDelivName = String(order.deliveryRiderName || '').trim();
    const rawGenericId = String(order.riderId || '').trim();
    const pickupId = String(order.pickupRiderId || '').trim();
    const rawBaseSt = String(order.status || '').toLowerCase().trim();
    const isStaleReadyOrPartial =
      rawBaseSt.includes('ready for delivery') ||
      rawStatus.includes('ready for delivery') ||
      rawStatus.includes('partial');
    const isActiveOutForDeliv =
      !rawBaseSt.includes('ready for delivery') &&
      (rawStatus.includes('out for delivery') || rawStatus.includes('delivery partner'));
    if (
      !isDelivered &&
      isStaleReadyOrPartial &&
      !isActiveOutForDeliv &&
      !explicitDelivId &&
      !explicitDelivName &&
      !order.deliveryRiderAssignedAt &&
      pickupId &&
      rawGenericId === pickupId
    ) {
      deliveryRider = { key: UNASSIGNED_RIDER_KEY, name: 'Unassigned', isAssigned: false };
    } else {
      const rid = explicitDelivId || rawGenericId;
      const rname = explicitDelivName || (explicitDelivId ? '' : order.riderName) || '';
      deliveryRider = resolveCanonicalRider(rid, rname, idx);
    }
  } else if (phase === 'processing') {
    // Strictly ONLY deliveryRiderId while sitting in store so old pickup rider isn't blamed/counted for delivery.
    const rid = order.deliveryRiderId || '';
    const rname = order.deliveryRiderName || '';
    deliveryRider = resolveCanonicalRider(rid, rname, idx);
  } else {
    const rid = order.deliveryRiderId || '';
    const rname = order.deliveryRiderName || '';
    deliveryRider = resolveCanonicalRider(rid, rname, idx);
  }

  // Compute Pickup, Delivery, or Pure Store Walk-In Bucket
  let pickupBucket = null;
  let deliveryBucket = null;
  let walkInBucket = null;

  if (pureStoreWalkIn || (walkInDropOff && !isDelivered && !deliveryRider.isAssigned)) {
    if (isDelivered) {
      if (actualDeliveredDay === referenceDay && !isManualBackdatedCleanup) {
        walkInBucket = 'walkin_collected_today';
      }
    } else if (isPastView && bookedDay && bookedDay > referenceDay) {
      // Never project walk-ins created after referenceDay onto past dates.
      walkInBucket = null;
    } else if (phase === 'delivery' || rawStatus.includes('ready')) {
      walkInBucket = 'walkin_ready';
    } else {
      walkInBucket = 'walkin_in_store';
    }
  } else {
    // Pickup bucket (future-date views never project live operational delays onto tomorrow;
    // past-date views never project pickups booked after referenceDay into upcoming.)
    if (phase === 'pickup') {
      if (!isFutureView && delayInfo.category === 'pickup_delay' && !walkInDropOff) {
        pickupBucket = 'pickup_delayed';
      } else if (pickupDay && pickupDay > referenceDay) {
        pickupBucket = (!isPastView || (bookedDay && bookedDay <= referenceDay)) ? 'pickup_future' : null;
      } else if (isFutureView && pickupDay && pickupDay < referenceDay) {
        pickupBucket = null;
      } else if (!delayInfo.isCustomerHold) {
        pickupBucket = 'pickup_today_pending';
      } else if (!pickupDay || pickupDay === referenceDay) {
        pickupBucket = 'pickup_today_pending';
      }
    } else if (pickedUp && !walkInDropOff) {
      if (actualPickedUpDay === referenceDay || (!actualPickedUpDay && pickupDay === referenceDay)) {
        pickupBucket = 'pickup_today_done';
      }
    }

    // Delivery bucket
    if (isDelivered) {
      if (actualDeliveredDay === referenceDay || (!actualDeliveredDay && dropDay === referenceDay)) {
        deliveryBucket = isManualBackdatedCleanup ? 'delivery_today_cleanup' : 'delivery_today_done';
      }
    } else if (phase === 'delivery' || rawStatus.includes('partial')) {
      if (!isFutureView && (delayInfo.category === 'delivery_delay' || (dropDay && dropDay < referenceDay && !delayInfo.isCustomerHold))) {
        deliveryBucket = 'delivery_delayed';
      } else if (dropDay && dropDay > referenceDay) {
        deliveryBucket = 'delivery_future';
      } else if (isFutureView && dropDay && dropDay < referenceDay) {
        deliveryBucket = null;
      } else if (!delayInfo.isCustomerHold) {
        deliveryBucket = 'delivery_today_pending';
      } else if (!dropDay || dropDay === referenceDay) {
        deliveryBucket = 'delivery_today_pending';
      }
    } else if (phase === 'processing') {
      if (!isFutureView && delayInfo.category === 'processing_delay') {
        deliveryBucket = 'delivery_in_store_delayed';
      } else if (dropDay === referenceDay) {
        deliveryBucket = 'delivery_today_in_store';
      } else if (dropDay && dropDay > referenceDay) {
        deliveryBucket = 'delivery_future_in_store';
      }
    }
  }

  const address = extractAddress(order);
  const coords = extractOrderCoordinates(order, null);
  const area =
    resolveActivatedArea({
      areaKey: order.areaKey || order.areaZone || order.area || '',
      text: address,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    }) || String(order.areaZone || order.area || order.society || '').trim();

  // Cross-check live jute_bags so delivered orders never show already-freed/reused bag pills.
  const boundBags = liveBagsByOrderId instanceof Map ? (liveBagsByOrderId.get(order.id) || []) : [];
  const partialMeta = getOrderPartialMeta(order, { liveBags: boundBags });
  const boundBagCodes = boundBags.map((b) => String(bagDisplayCode(b) || b.id || '').trim().toUpperCase()).filter(Boolean);
  const bagCodes = isDelivered
    ? []
    : (boundBagCodes.length > 0 ? boundBagCodes : (liveBagsByOrderId instanceof Map ? [] : extractBagCodes(order)));
  const stillBoundBags = isDelivered ? boundBags : [];
  const stillBoundBagCodes = isDelivered ? boundBagCodes : [];

  const customerName = String(order.customerName || order.userName || order.name || 'Customer').trim();
  const phone = String(order.userMobile || order.customerNumber || order.phoneNumber || order.phone || '').trim();
  const orderNumber = order.globalOrderNumber && Number(order.globalOrderNumber) > 0
    ? `#${order.globalOrderNumber}`
    : `#${String(order.id || '').slice(-6).toUpperCase()}`;

  const pickupSlot = safeString(order.pickupSlot) || (typeof order.pickupTime === 'string' ? order.pickupTime.trim() : '') || '';
  const dropSlot = safeString(order.dropSlot) || (typeof order.dropTime === 'string' ? order.dropTime.trim() : (typeof order.deliveryTime === 'string' ? order.deliveryTime.trim() : '')) || '';

  return {
    id: order.id,
    order,
    orderNumber,
    globalOrderNumber: order.globalOrderNumber || null,
    customerName,
    phone,
    address: pureStoreWalkIn && (!address || PURE_STORE_ADDRESS_RE.test(address)) ? 'Andes Dark Store' : address,
    area,
    bagCodes,
    stillBoundBags,
    stillBoundBagCodes,
    statusLabel: resolveCleanStatusLabel(order, isDelivered, delayInfo.isCustomerHold),
    phase,
    isDelivered,
    isWalkInDropOff: walkInDropOff,
    isPureStoreWalkIn: pureStoreWalkIn,
    isEmployeeOrder: Boolean(order.isEmployeeOrder),
    employeeName: String(order.employeeName || '').trim(),
    isManualBackdatedCleanup,
    isCustomerHold: delayInfo.isCustomerHold,
    holdSubReasonLabel: delayInfo.subReasonLabel || '',
    delayInfo,
    pickupDay,
    dropDay,
    pickupSlot,
    dropSlot,
    actualPickedUpDay,
    actualDeliveredDay,
    actualPickedUpMs,
    actualDeliveredMs,
    bookedMs: delayInfo.bookedMs || 0,
    pickupRiderKey: pickupRider.key,
    pickupRiderName: pickupRider.name,
    pickupRiderAssigned: pickupRider.isAssigned,
    deliveryRiderKey: deliveryRider.key,
    deliveryRiderName: deliveryRider.name,
    deliveryRiderAssigned: deliveryRider.isAssigned,
    pickupBucket,
    deliveryBucket,
    walkInBucket,
    hasRelevantBucket: Boolean(pickupBucket || deliveryBucket || walkInBucket || (!pureStoreWalkIn && delayInfo.isCustomerHold)),
    partialMeta,
    isPartReady: partialMeta.isPartReady,
    isPartDelivered: partialMeta.isPartDelivered,
    hadPartialDeliveries: partialMeta.hadPartialDeliveries,
    readyBagCount: partialMeta.readyCount,
    totalBagCount: partialMeta.totalActiveBagCount,
    amountPaid: partialMeta.amountPaid,
    amountDue: partialMeta.amountDue,
    isInStoreUnassignedDelivery:
      (deliveryBucket === 'delivery_today_in_store' || deliveryBucket === 'delivery_future_in_store' || deliveryBucket === 'delivery_in_store_delayed')
      && !deliveryRider.isAssigned,
  };
}

function matchesSearch(item, queryLower) {
  if (!queryLower) return true;
  const hay = [
    item.orderNumber,
    item.id,
    item.customerName,
    item.phone,
    item.area,
    item.address,
    item.pickupRiderName,
    item.deliveryRiderName,
    item.statusLabel,
    ...item.bagCodes,
  ]
    .join(' ')
    .toLowerCase();
  const cleanQ = queryLower.replace(/^#/, '');
  return hay.includes(queryLower) || hay.includes(cleanQ);
}

function emptyRiderRow(id, name, onDuty = false, meta = {}) {
  return {
    riderId: id,
    riderName: name,
    onDuty,
    phone: String(meta.phone || '').trim(),
    assignedAreas: Array.isArray(meta.assignedAreas) ? meta.assignedAreas : [],
    pickupsTodayPending: 0,
    pickupsTodayDone: 0,
    pickupsTodayTotal: 0,
    deliveriesTodayPending: 0,
    deliveriesTodayDone: 0,
    deliveriesTodayInStore: 0,
    deliveriesTodayTotal: 0,
    partialTripsToday: 0,
    partialCollectedToday: 0,
    pickupsDelayed: 0,
    deliveriesDelayed: 0,
    processingDelayed: 0,
    pickupsFuture: 0,
    deliveriesFuture: 0,
    deliveriesFutureInStore: 0,
    totalDoneToday: 0,
    totalTodayScheduled: 0,
    totalDelayed: 0,
    totalUpcoming: 0,
    totalHandled: 0,
    completionPct: 0,
    totalOpen: 0,
  };
}

export function buildRiderBreakdownRows(classifiedOrders = [], riders = [], { referenceDay = null } = {}) {
  const index = buildCanonicalRiderIndex(riders);
  const rowsById = new Map();

  for (const r of index.list) {
    rowsById.set(r.id, emptyRiderRow(r.id, r.name, r.onDuty, { phone: r.phone, assignedAreas: r.assignedAreas }));
  }

  const ensureRow = (key, name) => {
    if (!rowsById.has(key)) {
      rowsById.set(key, emptyRiderRow(key, name || (key === UNASSIGNED_RIDER_KEY ? 'Unassigned' : 'Rider'), false));
    }
    return rowsById.get(key);
  };

  const inStoreSummary = {
    dueToday: 0,
    future: 0,
    processingDelayed: 0,
  };

  const isExcludedTestRiderKey = (key) => {
    if (!key || key === UNASSIGNED_RIDER_KEY) return false;
    const hit = index.allByKey.get(key);
    return Boolean(hit?.isTestRider);
  };

  for (const item of classifiedOrders) {
    if (!item || item.isPureStoreWalkIn || item.walkInBucket) continue;

    // Pickup bucket attribution -> ALWAYS pickupRiderKey (skip test riders like Andes Test)
    if (item.pickupBucket && !isExcludedTestRiderKey(item.pickupRiderKey)) {
      const pRow = ensureRow(item.pickupRiderKey, item.pickupRiderName);
      if (item.pickupBucket === 'pickup_today_pending') pRow.pickupsTodayPending += 1;
      else if (item.pickupBucket === 'pickup_today_done') pRow.pickupsTodayDone += 1;
      else if (item.pickupBucket === 'pickup_delayed') pRow.pickupsDelayed += 1;
      else if (item.pickupBucket === 'pickup_future') pRow.pickupsFuture += 1;
    }

    // Delivery bucket attribution -> ALWAYS deliveryRiderKey, excluding manual cleanups, test riders & unassigned in-store
    if (item.deliveryBucket && item.deliveryBucket !== 'delivery_today_cleanup') {
      if (item.isInStoreUnassignedDelivery) {
        if (item.deliveryBucket === 'delivery_today_in_store') inStoreSummary.dueToday += 1;
        else if (item.deliveryBucket === 'delivery_future_in_store') inStoreSummary.future += 1;
        else if (item.deliveryBucket === 'delivery_in_store_delayed') inStoreSummary.processingDelayed += 1;
      } else if (!isExcludedTestRiderKey(item.deliveryRiderKey)) {
        const dRow = ensureRow(item.deliveryRiderKey, item.deliveryRiderName);
        if (item.deliveryBucket === 'delivery_today_pending') dRow.deliveriesTodayPending += 1;
        else if (item.deliveryBucket === 'delivery_today_done') dRow.deliveriesTodayDone += 1;
        else if (item.deliveryBucket === 'delivery_today_in_store') dRow.deliveriesTodayInStore += 1;
        else if (item.deliveryBucket === 'delivery_delayed') dRow.deliveriesDelayed += 1;
        else if (item.deliveryBucket === 'delivery_in_store_delayed') dRow.processingDelayed += 1;
        else if (item.deliveryBucket === 'delivery_future') dRow.deliveriesFuture += 1;
        else if (item.deliveryBucket === 'delivery_future_in_store') dRow.deliveriesFutureInStore += 1;
      }
    }
  }

  const refDay = referenceDay || todayIstDay();
  const partialOrdersByRiderKey = new Map();
  const pushPartialOrder = (rawId, order) => {
    const key = String(rawId || '').trim();
    if (!key) return;
    let bucket = partialOrdersByRiderKey.get(key);
    if (!bucket) {
      bucket = [];
      partialOrdersByRiderKey.set(key, bucket);
    }
    bucket.push(order);
  };
  for (let i = 0; i < classifiedOrders.length; i += 1) {
    const ord = classifiedOrders[i]?.order;
    if (!ord) continue;
    const pTrips = ord.partialDeliveries;
    if (!Array.isArray(pTrips) || pTrips.length === 0) continue;
    const seenKeys = new Set();
    for (let j = 0; j < pTrips.length; j += 1) {
      const t = pTrips[j];
      const rid = String(t?.riderId || t?.deliveryRiderId || '').trim();
      if (rid && !seenKeys.has(rid)) {
        seenKeys.add(rid);
        pushPartialOrder(rid, ord);
      }
    }
    for (const fallbackId of [ord.deliveryRiderId, ord.riderId]) {
      const fk = String(fallbackId || '').trim();
      if (fk && !seenKeys.has(fk)) {
        seenKeys.add(fk);
        pushPartialOrder(fk, ord);
      }
    }
  }
  const EMPTY_PARTIAL_ORDERS = [];
  for (const r of index.list) {
    const bucketForRider = partialOrdersByRiderKey.get(r.id) || EMPTY_PARTIAL_ORDERS;
    if (bucketForRider.length === 0 && !r.partialHistory) continue;
    const partialRes = collectRiderPartialTrips(r, bucketForRider, { dateFrom: refDay, dateTo: refDay });
    if (partialRes.totalTrips > 0) {
      const row = ensureRow(r.id, r.name);
      // Track partial trips separately so deliveriesTodayDone matches KPI cards 1-to-1.
      row.partialTripsToday += partialRes.totalTrips;
      row.partialCollectedToday += partialRes.totalCollected;
    }
  }

  const totalRow = emptyRiderRow('__total__', 'Total', false);
  const allRows = [];

  for (const row of rowsById.values()) {
    row.pickupsTodayTotal = row.pickupsTodayPending + row.pickupsTodayDone;
    row.deliveriesTodayTotal = row.deliveriesTodayPending + row.deliveriesTodayDone;
    row.totalOpen =
      row.pickupsTodayPending
      + row.deliveriesTodayPending
      + row.pickupsDelayed
      + row.deliveriesDelayed
      + row.pickupsFuture
      + row.deliveriesFuture;
    row.totalDoneToday = row.pickupsTodayDone + row.deliveriesTodayDone;
    row.totalTodayScheduled = row.pickupsTodayTotal + row.deliveriesTodayTotal;
    row.totalDelayed = row.pickupsDelayed + row.deliveriesDelayed;
    row.totalUpcoming = row.pickupsFuture + row.deliveriesFuture;
    row.totalHandled = row.totalOpen + row.totalDoneToday;
    row.completionPct = row.totalTodayScheduled > 0
      ? Math.round((row.totalDoneToday / row.totalTodayScheduled) * 100)
      : 0;

    const hasAnyActivity =
      row.pickupsTodayTotal > 0
      || row.deliveriesTodayTotal > 0
      || row.deliveriesTodayInStore > 0
      || row.pickupsDelayed > 0
      || row.deliveriesDelayed > 0
      || row.processingDelayed > 0
      || row.pickupsFuture > 0
      || row.deliveriesFuture > 0
      || row.deliveriesFutureInStore > 0;

    if (row.riderId === UNASSIGNED_RIDER_KEY && !hasAnyActivity) {
      continue;
    }

    allRows.push(row);

    totalRow.pickupsTodayPending += row.pickupsTodayPending;
    totalRow.pickupsTodayDone += row.pickupsTodayDone;
    totalRow.pickupsTodayTotal += row.pickupsTodayTotal;
    totalRow.deliveriesTodayPending += row.deliveriesTodayPending;
    totalRow.deliveriesTodayDone += row.deliveriesTodayDone;
    totalRow.partialTripsToday += row.partialTripsToday;
    totalRow.partialCollectedToday += row.partialCollectedToday;
    totalRow.deliveriesTodayInStore += row.deliveriesTodayInStore;
    totalRow.deliveriesTodayTotal += row.deliveriesTodayTotal;
    totalRow.pickupsDelayed += row.pickupsDelayed;
    totalRow.deliveriesDelayed += row.deliveriesDelayed;
    totalRow.processingDelayed += row.processingDelayed;
    totalRow.pickupsFuture += row.pickupsFuture;
    totalRow.deliveriesFuture += row.deliveriesFuture;
    totalRow.deliveriesFutureInStore += row.deliveriesFutureInStore;
    totalRow.totalDoneToday += row.totalDoneToday;
    totalRow.totalTodayScheduled += row.totalTodayScheduled;
    totalRow.totalDelayed += row.totalDelayed;
    totalRow.totalUpcoming += row.totalUpcoming;
    totalRow.totalHandled += row.totalHandled;
    totalRow.totalOpen += row.totalOpen;
  }

  totalRow.completionPct = totalRow.totalTodayScheduled > 0
    ? Math.round((totalRow.totalDoneToday / totalRow.totalTodayScheduled) * 100)
    : 0;

  allRows.sort((a, b) => {
    if (a.riderId === UNASSIGNED_RIDER_KEY) return -1;
    if (b.riderId === UNASSIGNED_RIDER_KEY) return 1;
    if (a.totalOpen !== b.totalOpen) return b.totalOpen - a.totalOpen;
    if (a.totalDoneToday !== b.totalDoneToday) return b.totalDoneToday - a.totalDoneToday;
    if (a.onDuty !== b.onDuty) return a.onDuty ? -1 : 1;
    return a.riderName.localeCompare(b.riderName);
  });

  const realRows = allRows.filter((r) => r.riderId !== UNASSIGNED_RIDER_KEY);
  const unassignedRow = allRows.find((r) => r.riderId === UNASSIGNED_RIDER_KEY) || null;
  const onDutyRiders = realRows.filter((r) => r.onDuty === true).length;
  const fleetSummary = {
    totalRiders: index.list.length,
    onDutyRiders: index.list.filter((r) => r.onDuty === true).length,
    offDutyRiders: Math.max(0, index.list.length - index.list.filter((r) => r.onDuty === true).length),
    activeRidersCount: realRows.filter((r) => r.totalHandled > 0 || r.deliveriesTodayInStore > 0).length,
    assignedOpen: realRows.reduce((s, r) => s + r.totalOpen, 0),
    unassignedOpen: unassignedRow ? unassignedRow.totalOpen : 0,
    totalDoneToday: totalRow.totalDoneToday,
    pickupsDoneToday: totalRow.pickupsTodayDone,
    deliveriesDoneToday: totalRow.deliveriesTodayDone,
    assignedHandled: realRows.reduce((s, r) => s + r.totalHandled, 0),
    totalHandledAll: totalRow.totalHandled,
  };

  return { rows: allRows, totalRow, inStoreSummary, fleetSummary };
}

/**
 * Splits a rider's non-walk-in dispatch orders cleanly by leg attribution so
 * clicking a rider in Dispatch shows every open, completed, assigned-in-store,
 * and upcoming order without inflating active-leg load or mixing legs.
 */
export function getRiderDispatchOrders(classifiedOrders = [], riderId) {
  const empty = {
    pendingPickups: [],
    completedPickups: [],
    pendingDeliveries: [],
    completedDeliveries: [],
    inStoreAssigned: [],
    upcoming: [],
    open: [],
    completed: [],
    all: [],
  };
  if (!riderId) return empty;
  const isUnassigned = riderId === UNASSIGNED_RIDER_KEY;

  const sortOpen = (a, b) => {
    const aDelay = a.pickupBucket === 'pickup_delayed' || a.deliveryBucket === 'delivery_delayed' || a.deliveryBucket === 'delivery_in_store_delayed';
    const bDelay = b.pickupBucket === 'pickup_delayed' || b.deliveryBucket === 'delivery_delayed' || b.deliveryBucket === 'delivery_in_store_delayed';
    if (aDelay !== bDelay) return aDelay ? -1 : 1;
    if (aDelay && bDelay) {
      const cmp = compareDelayedOrders(a, b);
      if (cmp !== 0) return cmp;
    }
    return (b.bookedMs || 0) - (a.bookedMs || 0);
  };

  const sortFuture = (a, b) => {
    const da = a.pickupBucket === 'pickup_future' ? (a.pickupDay || '9999') : (a.dropDay || '9999');
    const db = b.pickupBucket === 'pickup_future' ? (b.pickupDay || '9999') : (b.dropDay || '9999');
    return String(da).localeCompare(String(db)) || ((b.bookedMs || 0) - (a.bookedMs || 0));
  };

  const pendingPickups = [];
  const completedPickups = [];
  const pendingDeliveries = [];
  const completedDeliveries = [];
  const inStoreAssigned = [];
  const upcomingMap = new Map();
  const entryMap = new Map();

  const registerEntry = (item, leg, isDoneForLeg) => {
    if (!item?.id) return;
    if (!entryMap.has(item.id)) {
      entryMap.set(item.id, { item, legs: new Set(), doneLegs: new Set(), openLegs: new Set() });
    }
    const rec = entryMap.get(item.id);
    rec.legs.add(leg);
    if (isDoneForLeg) rec.doneLegs.add(leg);
    else rec.openLegs.add(leg);
  };

  for (const item of classifiedOrders || []) {
    if (!item || item.isPureStoreWalkIn || item.walkInBucket) continue;

    if (item.pickupBucket && item.pickupRiderKey === riderId) {
      if (item.pickupBucket === 'pickup_delayed' || item.pickupBucket === 'pickup_today_pending') {
        pendingPickups.push(item);
        registerEntry(item, 'pickup', false);
      } else if (item.pickupBucket === 'pickup_today_done') {
        completedPickups.push(item);
        registerEntry(item, 'pickup', true);
      } else if (item.pickupBucket === 'pickup_future') {
        upcomingMap.set(item.id, item);
        registerEntry(item, 'pickup', false);
      }
    }

    if (item.deliveryBucket && item.deliveryBucket !== 'delivery_today_cleanup') {
      const skipUnassignedStore = isUnassigned && item.isInStoreUnassignedDelivery;
      if (!skipUnassignedStore && !item.isInStoreUnassignedDelivery && item.deliveryRiderKey === riderId) {
        if (item.deliveryBucket === 'delivery_delayed' || item.deliveryBucket === 'delivery_today_pending') {
          pendingDeliveries.push(item);
          registerEntry(item, 'delivery', false);
        } else if (item.deliveryBucket === 'delivery_today_done') {
          completedDeliveries.push(item);
          registerEntry(item, 'delivery', true);
        } else if (
          item.deliveryBucket === 'delivery_today_in_store'
          || item.deliveryBucket === 'delivery_in_store_delayed'
          || item.deliveryBucket === 'delivery_future_in_store'
        ) {
          inStoreAssigned.push(item);
          registerEntry(item, 'delivery', false);
        } else if (item.deliveryBucket === 'delivery_future') {
          upcomingMap.set(item.id, item);
          registerEntry(item, 'delivery', false);
        }
      } else if (!skipUnassignedStore && isUnassigned && item.deliveryRiderKey === riderId) {
        if (item.deliveryBucket === 'delivery_delayed' || item.deliveryBucket === 'delivery_today_pending') {
          pendingDeliveries.push(item);
          registerEntry(item, 'delivery', false);
        } else if (item.deliveryBucket === 'delivery_today_done') {
          completedDeliveries.push(item);
          registerEntry(item, 'delivery', true);
        } else if (item.deliveryBucket === 'delivery_future') {
          upcomingMap.set(item.id, item);
          registerEntry(item, 'delivery', false);
        }
      }
    }
  }

  pendingPickups.sort(sortOpen);
  pendingDeliveries.sort(sortOpen);
  inStoreAssigned.sort(sortOpen);
  completedPickups.sort((a, b) => (b.actualPickedUpMs || b.bookedMs || 0) - (a.actualPickedUpMs || a.bookedMs || 0));
  completedDeliveries.sort((a, b) => (b.actualDeliveredMs || b.bookedMs || 0) - (a.actualDeliveredMs || a.bookedMs || 0));
  const upcoming = [...upcomingMap.values()].sort(sortFuture);

  const dedupe = (list) => {
    const m = new Map();
    for (const x of list) if (x?.id && !m.has(x.id)) m.set(x.id, x);
    return [...m.values()];
  };

  const open = dedupe([...pendingPickups, ...pendingDeliveries]).sort(sortOpen);
  const completed = dedupe([...completedPickups, ...completedDeliveries]);
  const all = [...entryMap.values()]
    .map((rec) => ({
      item: rec.item,
      legs: [...rec.legs],
      isCompletedForRider: rec.doneLegs.size > 0 && rec.openLegs.size === 0,
      hasOpenLegForRider: rec.openLegs.size > 0,
    }))
    .sort((a, b) => {
      if (a.isCompletedForRider !== b.isCompletedForRider) return a.isCompletedForRider ? 1 : -1;
      return sortOpen(a.item, b.item);
    });

  return {
    pendingPickups,
    completedPickups,
    pendingDeliveries,
    completedDeliveries,
    inStoreAssigned,
    upcoming,
    open,
    completed,
    all,
  };
}

export function summarizeDispatch(
  classifiedOrders = [],
  {
    riders = [],
    riderFilter = 'all',
    areaFilter = 'all',
    search = '',
    includeDoneToday = true,
    referenceDay = null,
  } = {},
) {
  const qLower = String(search || '').trim().toLowerCase();
  const hasRiderFilter = riderFilter && riderFilter !== 'all';
  const normalizedAreaFilter = (areaFilter && areaFilter !== 'all' && areaFilter !== 'no_area')
    ? normalizeAreaKey(areaFilter)
    : '';

  const baseFiltered = classifiedOrders.filter((item) => {
    if (!item) return false;
    if (areaFilter === 'no_area' && item.area) return false;
    if (normalizedAreaFilter) {
      if (normalizeAreaKey(item.area) !== normalizedAreaFilter) return false;
    }
    if (!matchesSearch(item, qLower)) return false;
    return true;
  });

  const breakdown = buildRiderBreakdownRows(baseFiltered, riders, { referenceDay });

  const pickupMatchesRider = (item) => !hasRiderFilter || item.pickupRiderKey === riderFilter;
  const deliveryMatchesRider = (item) => {
    if (!hasRiderFilter) return true;
    if (riderFilter === UNASSIGNED_RIDER_KEY && item.isInStoreUnassignedDelivery) return false;
    return item.deliveryRiderKey === riderFilter;
  };

  let pickupTodayPending = 0;
  let pickupTodayDone = 0;
  let pickupDelayed = 0;
  let pickupFuture = 0;

  let deliveryTodayPending = 0;
  let deliveryTodayActiveNonHold = 0;
  let deliveryTodayHolds = 0;
  let deliveryTodayDone = 0;
  let deliveryTodayCleanup = 0;
  let deliveryTodayInStore = 0;
  let deliveryDelayed = 0;
  let processingDelayed = 0;
  let deliveryFuture = 0;
  let deliveryFutureInStore = 0;

  let walkInReady = 0;
  let walkInInStore = 0;
  let walkInCollectedToday = 0;

  let customerHoldCount = 0;

  for (const item of baseFiltered) {
    if (item.isPureStoreWalkIn || item.walkInBucket) {
      if (item.walkInBucket === 'walkin_ready') walkInReady += 1;
      else if (item.walkInBucket === 'walkin_in_store') walkInInStore += 1;
      else if (item.walkInBucket === 'walkin_collected_today') walkInCollectedToday += 1;
      continue;
    }

    const pMatch = pickupMatchesRider(item);
    const dMatch = deliveryMatchesRider(item);

    if (item.isCustomerHold && (pMatch || dMatch)) {
      if (
        !hasRiderFilter
        || (item.phase === 'pickup' && pMatch)
        || (item.phase !== 'pickup' && dMatch)
      ) {
        customerHoldCount += 1;
      }
    }

    if (pMatch && item.pickupBucket) {
      if (item.pickupBucket === 'pickup_today_pending') pickupTodayPending += 1;
      else if (item.pickupBucket === 'pickup_today_done') pickupTodayDone += 1;
      else if (item.pickupBucket === 'pickup_delayed') pickupDelayed += 1;
      else if (item.pickupBucket === 'pickup_future') pickupFuture += 1;
    }

    if (dMatch && item.deliveryBucket) {
      if (item.deliveryBucket === 'delivery_today_pending') {
        deliveryTodayPending += 1;
        if (item.isCustomerHold) deliveryTodayHolds += 1;
        else deliveryTodayActiveNonHold += 1;
      } else if (item.deliveryBucket === 'delivery_today_done') deliveryTodayDone += 1;
      else if (item.deliveryBucket === 'delivery_today_cleanup') deliveryTodayCleanup += 1;
      else if (item.deliveryBucket === 'delivery_today_in_store') deliveryTodayInStore += 1;
      else if (item.deliveryBucket === 'delivery_delayed') deliveryDelayed += 1;
      else if (item.deliveryBucket === 'delivery_in_store_delayed') processingDelayed += 1;
      else if (item.deliveryBucket === 'delivery_future') deliveryFuture += 1;
      else if (item.deliveryBucket === 'delivery_future_in_store') deliveryFutureInStore += 1;
    }
  }

  const pickupTodayTotal = pickupTodayPending + (includeDoneToday ? pickupTodayDone : 0);
  const deliveryTodayRiderTotal = deliveryTodayPending + (includeDoneToday ? deliveryTodayDone : 0);
  const deliveryTodayScheduledTotal = deliveryTodayRiderTotal + deliveryTodayInStore;
  const deliveryFutureTotal = deliveryFuture + deliveryFutureInStore;
  const walkInActiveTotal = walkInReady + walkInInStore;

  return {
    counts: {
      pickupTodayPending,
      pickupTodayDone,
      pickupTodayTotal,
      pickupDelayed,
      pickupFuture,
      deliveryTodayPending,
      deliveryTodayActiveNonHold,
      deliveryTodayHolds,
      deliveryTodayDone,
      deliveryTodayCleanup,
      deliveryTodayInStore,
      deliveryTodayRiderTotal,
      deliveryTodayScheduledTotal,
      deliveryDelayed,
      processingDelayed,
      deliveryFuture,
      deliveryFutureInStore,
      deliveryFutureTotal,
      walkInReady,
      walkInInStore,
      walkInActiveTotal,
      walkInCollectedToday,
      customerHoldCount,
    },
    breakdown,
    baseFiltered,
  };
}

export function filterDispatchItems(
  baseFiltered = [],
  {
    bucket = 'pickup_today',
    subFilter = 'all',
    riderFilter = 'all',
    includeDoneToday = true,
  } = {},
) {
  const hasRiderFilter = riderFilter && riderFilter !== 'all';
  const pOk = (item) => !hasRiderFilter || item.pickupRiderKey === riderFilter;
  const dOk = (item) => {
    if (!hasRiderFilter) return true;
    if (riderFilter === UNASSIGNED_RIDER_KEY && item.isInStoreUnassignedDelivery) return false;
    return item.deliveryRiderKey === riderFilter;
  };

  const out = baseFiltered.filter((item) => {
    if (bucket === 'store_walkins') {
      if (hasRiderFilter) return false;
      if (!item.isPureStoreWalkIn && !item.walkInBucket) return false;
      if (subFilter === 'ready') return item.walkInBucket === 'walkin_ready';
      if (subFilter === 'in_store') return item.walkInBucket === 'walkin_in_store';
      if (subFilter === 'collected') return item.walkInBucket === 'walkin_collected_today';
      return item.walkInBucket === 'walkin_ready' || item.walkInBucket === 'walkin_in_store';
    }
    if (bucket === 'pickup_today') {
      if (item.isPureStoreWalkIn || item.walkInBucket || !pOk(item)) return false;
      if (subFilter === 'pending') return item.pickupBucket === 'pickup_today_pending';
      if (subFilter === 'done') return item.pickupBucket === 'pickup_today_done';
      return (
        item.pickupBucket === 'pickup_today_pending'
        || (includeDoneToday && item.pickupBucket === 'pickup_today_done')
      );
    }
    if (bucket === 'delivery_today') {
      if (item.isPureStoreWalkIn || item.walkInBucket || !dOk(item)) return false;
      if (subFilter === 'pending' || subFilter === 'active') {
        return item.deliveryBucket === 'delivery_today_pending' && !item.isCustomerHold;
      }
      if (subFilter === 'holds') {
        return item.deliveryBucket === 'delivery_today_pending' && item.isCustomerHold;
      }
      if (subFilter === 'done') return item.deliveryBucket === 'delivery_today_done';
      if (subFilter === 'in_store') return item.deliveryBucket === 'delivery_today_in_store';
      if (subFilter === 'cleanup') return item.deliveryBucket === 'delivery_today_cleanup';
      if (subFilter === 'rider') {
        return (
          item.deliveryBucket === 'delivery_today_pending'
          || (includeDoneToday && item.deliveryBucket === 'delivery_today_done')
        );
      }
      return (
        item.deliveryBucket === 'delivery_today_pending'
        || (includeDoneToday && item.deliveryBucket === 'delivery_today_done')
        || item.deliveryBucket === 'delivery_today_in_store'
      );
    }
    if (bucket === 'pickup_delayed') {
      return !item.isPureStoreWalkIn && !item.walkInBucket && pOk(item) && item.pickupBucket === 'pickup_delayed';
    }
    if (bucket === 'delivery_delayed') {
      if (item.isPureStoreWalkIn || item.walkInBucket || !dOk(item)) return false;
      if (subFilter === 'delivery_only' || subFilter === 'delivery_leg') {
        return item.deliveryBucket === 'delivery_delayed';
      }
      if (subFilter === 'in_store' || subFilter === 'processing') {
        return item.deliveryBucket === 'delivery_in_store_delayed';
      }
      return item.deliveryBucket === 'delivery_delayed' || item.deliveryBucket === 'delivery_in_store_delayed';
    }
    if (bucket === 'pickup_future') {
      return !item.isPureStoreWalkIn && !item.walkInBucket && pOk(item) && item.pickupBucket === 'pickup_future';
    }
    if (bucket === 'delivery_future') {
      if (item.isPureStoreWalkIn || item.walkInBucket || !dOk(item)) return false;
      if (subFilter === 'ready') return item.deliveryBucket === 'delivery_future';
      if (subFilter === 'in_store') return item.deliveryBucket === 'delivery_future_in_store';
      return item.deliveryBucket === 'delivery_future' || item.deliveryBucket === 'delivery_future_in_store';
    }
    // 'all'
    if (hasRiderFilter) {
      if (item.isPureStoreWalkIn || item.walkInBucket) return false;
      return (Boolean(item.pickupBucket) && pOk(item)) || (Boolean(item.deliveryBucket) && dOk(item));
    }
    return item.hasRelevantBucket;
  });

  return out.sort((a, b) => {
    // Delayed items sorted by operational priority first
    const aDelay = a.pickupBucket === 'pickup_delayed' || a.deliveryBucket === 'delivery_delayed' || a.deliveryBucket === 'delivery_in_store_delayed';
    const bDelay = b.pickupBucket === 'pickup_delayed' || b.deliveryBucket === 'delivery_delayed' || b.deliveryBucket === 'delivery_in_store_delayed';
    if (aDelay !== bDelay) return aDelay ? -1 : 1;
    if (aDelay && bDelay) {
      const cmp = compareDelayedOrders(a, b);
      if (cmp !== 0) return cmp;
    }

    // Completed / collected items after pending on Today / Walk-In views
    const aDone =
      (bucket === 'pickup_today' && a.pickupBucket === 'pickup_today_done')
      || (bucket === 'delivery_today' && (a.deliveryBucket === 'delivery_today_done' || a.deliveryBucket === 'delivery_today_cleanup'))
      || (bucket === 'store_walkins' && a.walkInBucket === 'walkin_collected_today');
    const bDone =
      (bucket === 'pickup_today' && b.pickupBucket === 'pickup_today_done')
      || (bucket === 'delivery_today' && (b.deliveryBucket === 'delivery_today_done' || b.deliveryBucket === 'delivery_today_cleanup'))
      || (bucket === 'store_walkins' && b.walkInBucket === 'walkin_collected_today');
    if (aDone !== bDone) return aDone ? 1 : -1;

    // Ready walk-ins before in-store walk-ins
    if (bucket === 'store_walkins') {
      const aReady = a.walkInBucket === 'walkin_ready';
      const bReady = b.walkInBucket === 'walkin_ready';
      if (aReady !== bReady) return aReady ? -1 : 1;
    }

    // Future views sort ascending by target day (soonest first)
    if (bucket === 'pickup_future') {
      const c = String(a.pickupDay || '9999').localeCompare(String(b.pickupDay || '9999'));
      if (c !== 0) return c;
    }
    if (bucket === 'delivery_future') {
      const c = String(a.dropDay || '9999').localeCompare(String(b.dropDay || '9999'));
      if (c !== 0) return c;
    }

    return (b.bookedMs || 0) - (a.bookedMs || 0);
  });
}
