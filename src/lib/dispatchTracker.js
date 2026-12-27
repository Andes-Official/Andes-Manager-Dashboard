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
  isCancelledOrder,
  isOrderDelivered,
  safeString,
} from './orders.js';
import {
  extractOrderCoordinates,
  normalizeAreaKey,
  resolveActivatedArea,
} from './puneAreas.js';

export const UNASSIGNED_RIDER_KEY = '__unassigned__';

export const DISPATCH_BUCKETS = [
  { id: 'pickup_today', label: 'Pickups Today' },
  { id: 'delivery_today', label: 'Deliveries Today' },
  { id: 'pickup_delayed', label: 'Pickups Delayed' },
  { id: 'delivery_delayed', label: 'Deliveries Delayed' },
  { id: 'pickup_future', label: 'Upcoming Pickups' },
  { id: 'delivery_future', label: 'Upcoming Deliveries' },
  { id: 'all', label: 'All Matching' },
];

export const DISPATCH_SUB_FILTERS = {
  pickup_today: [
    { id: 'all', label: 'All Today' },
    { id: 'pending', label: 'Pending' },
    { id: 'done', label: 'Picked Up Today' },
  ],
  delivery_today: [
    { id: 'all', label: 'All Today' },
    { id: 'active', label: 'Ready & Out' },
    { id: 'done', label: 'Delivered Today' },
    { id: 'in_store', label: 'In Store (Due Today)' },
  ],
  delivery_delayed: [
    { id: 'all', label: 'All Delayed' },
    { id: 'delivery_leg', label: 'Delivery Leg Delayed' },
    { id: 'processing', label: 'In-Store Processing Delayed' },
  ],
  delivery_future: [
    { id: 'all', label: 'All Upcoming' },
    { id: 'ready', label: 'Ready / Assigned' },
    { id: 'in_store', label: 'In Store (Processing)' },
  ],
};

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
  const byName = new Map();
  const list = [];

  for (const r of riders || []) {
    if (!r) continue;
    const role = String(r.role || '').toLowerCase();
    if (role === 'ridermanager' || role === 'admin') continue;
    if (r.removedAt || r.isActive === false) continue;

    const id = String(r.id || r.riderId || r.uid || '').trim();
    if (!id) continue;

    const emailPrefix = String(r.email || '').includes('@') ? String(r.email).split('@')[0] : '';
    const phoneFallback = r.phone || r.mobile ? `Rider ${String(r.phone || r.mobile).trim()}` : '';
    const name =
      cleanHumanRiderName(r.name || r.fullName || r.displayName || r.riderName)
      || cleanHumanRiderName(emailPrefix)
      || cleanHumanRiderName(phoneFallback)
      || 'Rider';

    const entry = {
      id,
      name,
      phone: String(r.phone || r.mobile || '').trim(),
      onDuty: r.onDuty === true,
      assignedAreas: Array.isArray(r.assignedAreas) ? r.assignedAreas : [],
    };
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

  return { byKey, byName, list };
}

function resolveCanonicalRider(rawId, rawName, index) {
  const id = String(rawId || '').trim();
  const name = cleanHumanRiderName(rawName);
  if (id && index?.byKey?.has(id)) {
    const hit = index.byKey.get(id);
    return { key: hit.id, name: hit.name, isAssigned: true };
  }
  if (name && index?.byName?.has(name.toLowerCase().trim())) {
    const hit = index.byName.get(name.toLowerCase().trim());
    return { key: hit.id, name: hit.name, isAssigned: true };
  }
  if (id) {
    return {
      key: id,
      name: name || (looksLikeRawUid(id) ? 'Assigned Rider' : id),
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
  if (isOrderDelivered(order?.status) || isOrderDelivered(order?.zoneStatus) || raw === 'delivered_at_next_door') {
    return 'terminal';
  }
  if (raw.includes('partial')) {
    return 'delivery';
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

export function extractActualDeliveredMs(order) {
  if (!order) return 0;
  const fromFields = firstValidMs([
    order.deliveredAt,
    order.deliveryCompletedAt,
    order.juteBagsDeliveredAt,
  ]);
  if (fromFields) return fromFields;
  const fromZones = zoneTimeMs(order, [
    'delivered',
    'delivered_at_next_door',
    'completed',
  ]);
  if (fromZones) return fromZones;
  return firstValidMs([order.updatedAt]);
}

export function classifyOrderForDispatch(
  order,
  {
    referenceDay = todayIstDay(),
    nowMs = Date.now(),
    riderIndex = null,
    riders = null,
    bags = [],
  } = {},
) {
  if (isExcludedNoiseOrder(order)) return null;

  const idx = riderIndex || buildCanonicalRiderIndex(riders || []);
  const phase = resolveDispatchPhase(order);
  const rawStatus = String(order.status || order.zoneStatus || '').toLowerCase().trim();
  const isDelivered = phase === 'terminal';
  const pickedUp = hasBeenPickedUp(order.zoneStatus || order.status) || isDelivered || phase === 'processing' || phase === 'delivery';

  const delayInfo = classifyOrderDelay(order, { bags, referenceDay, nowMs });
  const pickupDay = resolvePickupDay(order) || delayInfo.pickupDay || '';
  const dropDay = resolveDropDay(order) || delayInfo.dropDay || '';

  const actualPickedUpMs = pickedUp ? extractActualPickedUpMs(order) : 0;
  const actualPickedUpDay = actualPickedUpMs ? msToIstDay(actualPickedUpMs) : '';

  const actualDeliveredMs = isDelivered ? extractActualDeliveredMs(order) : 0;
  const actualDeliveredDay = actualDeliveredMs ? msToIstDay(actualDeliveredMs) : '';

  // Pickup rider attribution
  let pickupRider;
  if (phase === 'pickup') {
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
  if (phase === 'delivery' || isDelivered) {
    const rid = order.deliveryRiderId || order.riderId || '';
    const rname = order.deliveryRiderName || (order.deliveryRiderId ? '' : order.riderName) || order.riderName || '';
    deliveryRider = resolveCanonicalRider(rid, rname, idx);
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

  // Compute Pickup Bucket
  let pickupBucket = null;
  if (phase === 'pickup') {
    if (delayInfo.category === 'pickup_delay') {
      pickupBucket = 'pickup_delayed';
    } else if (pickupDay && pickupDay > referenceDay) {
      pickupBucket = 'pickup_future';
    } else if (!delayInfo.isCustomerHold) {
      pickupBucket = 'pickup_today_pending';
    } else if (!pickupDay || pickupDay === referenceDay) {
      pickupBucket = 'pickup_today_pending';
    }
  } else if (pickedUp) {
    if (actualPickedUpDay === referenceDay || (!actualPickedUpDay && pickupDay === referenceDay)) {
      pickupBucket = 'pickup_today_done';
    }
  }

  // Compute Delivery Bucket
  let deliveryBucket = null;
  if (isDelivered) {
    if (actualDeliveredDay === referenceDay || (!actualDeliveredDay && dropDay === referenceDay)) {
      deliveryBucket = 'delivery_today_done';
    }
  } else if (phase === 'delivery' || rawStatus.includes('partial')) {
    if (delayInfo.category === 'delivery_delay') {
      deliveryBucket = 'delivery_delayed';
    } else if (dropDay && dropDay > referenceDay) {
      deliveryBucket = 'delivery_future';
    } else if (!delayInfo.isCustomerHold) {
      deliveryBucket = 'delivery_today_pending';
    } else if (!dropDay || dropDay === referenceDay) {
      deliveryBucket = 'delivery_today_pending';
    }
  } else if (phase === 'processing') {
    if (delayInfo.category === 'processing_delay') {
      deliveryBucket = 'delivery_in_store_delayed';
    } else if (dropDay === referenceDay) {
      deliveryBucket = 'delivery_today_in_store';
    } else if (dropDay && dropDay > referenceDay) {
      deliveryBucket = 'delivery_future_in_store';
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

  const bagCodes = extractBagCodes(order);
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
    address,
    area,
    bagCodes,
    statusLabel: String(order.zoneStatus || order.status || 'pending').trim(),
    phase,
    isDelivered,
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
    hasRelevantBucket: Boolean(pickupBucket || deliveryBucket || delayInfo.isCustomerHold),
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

function emptyRiderRow(id, name, onDuty = false) {
  return {
    riderId: id,
    riderName: name,
    onDuty,
    pickupsTodayPending: 0,
    pickupsTodayDone: 0,
    pickupsTodayTotal: 0,
    deliveriesTodayPending: 0,
    deliveriesTodayDone: 0,
    deliveriesTodayInStore: 0,
    deliveriesTodayTotal: 0,
    pickupsDelayed: 0,
    deliveriesDelayed: 0,
    processingDelayed: 0,
    pickupsFuture: 0,
    deliveriesFuture: 0,
    deliveriesFutureInStore: 0,
    totalOpen: 0,
  };
}

export function buildRiderBreakdownRows(classifiedOrders = [], riders = []) {
  const index = buildCanonicalRiderIndex(riders);
  const rowsById = new Map();

  for (const r of index.list) {
    rowsById.set(r.id, emptyRiderRow(r.id, r.name, r.onDuty));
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

  for (const item of classifiedOrders) {
    if (!item) continue;

    // Pickup bucket attribution -> ALWAYS pickupRiderKey
    if (item.pickupBucket) {
      const pRow = ensureRow(item.pickupRiderKey, item.pickupRiderName);
      if (item.pickupBucket === 'pickup_today_pending') pRow.pickupsTodayPending += 1;
      else if (item.pickupBucket === 'pickup_today_done') pRow.pickupsTodayDone += 1;
      else if (item.pickupBucket === 'pickup_delayed') pRow.pickupsDelayed += 1;
      else if (item.pickupBucket === 'pickup_future') pRow.pickupsFuture += 1;
    }

    // Delivery bucket attribution -> ALWAYS deliveryRiderKey, except unassigned in-store goes to inStoreSummary
    if (item.deliveryBucket) {
      if (item.isInStoreUnassignedDelivery) {
        if (item.deliveryBucket === 'delivery_today_in_store') inStoreSummary.dueToday += 1;
        else if (item.deliveryBucket === 'delivery_future_in_store') inStoreSummary.future += 1;
        else if (item.deliveryBucket === 'delivery_in_store_delayed') inStoreSummary.processingDelayed += 1;
      } else {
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
    totalRow.deliveriesTodayInStore += row.deliveriesTodayInStore;
    totalRow.deliveriesTodayTotal += row.deliveriesTodayTotal;
    totalRow.pickupsDelayed += row.pickupsDelayed;
    totalRow.deliveriesDelayed += row.deliveriesDelayed;
    totalRow.processingDelayed += row.processingDelayed;
    totalRow.pickupsFuture += row.pickupsFuture;
    totalRow.deliveriesFuture += row.deliveriesFuture;
    totalRow.deliveriesFutureInStore += row.deliveriesFutureInStore;
    totalRow.totalOpen += row.totalOpen;
  }

  allRows.sort((a, b) => {
    if (a.riderId === UNASSIGNED_RIDER_KEY) return -1;
    if (b.riderId === UNASSIGNED_RIDER_KEY) return 1;
    if (a.totalOpen !== b.totalOpen) return b.totalOpen - a.totalOpen;
    if (a.onDuty !== b.onDuty) return a.onDuty ? -1 : 1;
    return a.riderName.localeCompare(b.riderName);
  });

  return { rows: allRows, totalRow, inStoreSummary };
}

export function summarizeDispatch(
  classifiedOrders = [],
  {
    riders = [],
    riderFilter = 'all',
    areaFilter = 'all',
    search = '',
    includeDoneToday = true,
  } = {},
) {
  const qLower = String(search || '').trim().toLowerCase();
  const hasRiderFilter = riderFilter && riderFilter !== 'all';

  const baseFiltered = classifiedOrders.filter((item) => {
    if (!item) return false;
    if (areaFilter === 'no_area' && item.area) return false;
    if (areaFilter && areaFilter !== 'all' && areaFilter !== 'no_area') {
      if (normalizeAreaKey(item.area) !== normalizeAreaKey(areaFilter)) return false;
    }
    if (!matchesSearch(item, qLower)) return false;
    return true;
  });

  const breakdown = buildRiderBreakdownRows(baseFiltered, riders);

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
  let deliveryTodayDone = 0;
  let deliveryTodayInStore = 0;
  let deliveryDelayed = 0;
  let processingDelayed = 0;
  let deliveryFuture = 0;
  let deliveryFutureInStore = 0;

  let customerHoldCount = 0;

  for (const item of baseFiltered) {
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
      if (item.deliveryBucket === 'delivery_today_pending') deliveryTodayPending += 1;
      else if (item.deliveryBucket === 'delivery_today_done') deliveryTodayDone += 1;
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

  return {
    counts: {
      pickupTodayPending,
      pickupTodayDone,
      pickupTodayTotal,
      pickupDelayed,
      pickupFuture,
      deliveryTodayPending,
      deliveryTodayDone,
      deliveryTodayInStore,
      deliveryTodayRiderTotal,
      deliveryTodayScheduledTotal,
      deliveryDelayed,
      processingDelayed,
      deliveryFuture,
      deliveryFutureInStore,
      deliveryFutureTotal,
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
    if (bucket === 'pickup_today') {
      if (!pOk(item)) return false;
      if (subFilter === 'pending') return item.pickupBucket === 'pickup_today_pending';
      if (subFilter === 'done') return item.pickupBucket === 'pickup_today_done';
      return (
        item.pickupBucket === 'pickup_today_pending'
        || (includeDoneToday && item.pickupBucket === 'pickup_today_done')
      );
    }
    if (bucket === 'delivery_today') {
      if (!dOk(item)) return false;
      if (subFilter === 'active') return item.deliveryBucket === 'delivery_today_pending';
      if (subFilter === 'done') return item.deliveryBucket === 'delivery_today_done';
      if (subFilter === 'in_store') return item.deliveryBucket === 'delivery_today_in_store';
      return (
        item.deliveryBucket === 'delivery_today_pending'
        || (includeDoneToday && item.deliveryBucket === 'delivery_today_done')
        || item.deliveryBucket === 'delivery_today_in_store'
      );
    }
    if (bucket === 'pickup_delayed') {
      return pOk(item) && item.pickupBucket === 'pickup_delayed';
    }
    if (bucket === 'delivery_delayed') {
      if (!dOk(item)) return false;
      if (subFilter === 'delivery_leg') return item.deliveryBucket === 'delivery_delayed';
      if (subFilter === 'processing') return item.deliveryBucket === 'delivery_in_store_delayed';
      return item.deliveryBucket === 'delivery_delayed' || item.deliveryBucket === 'delivery_in_store_delayed';
    }
    if (bucket === 'pickup_future') {
      return pOk(item) && item.pickupBucket === 'pickup_future';
    }
    if (bucket === 'delivery_future') {
      if (!dOk(item)) return false;
      if (subFilter === 'ready') return item.deliveryBucket === 'delivery_future';
      if (subFilter === 'in_store') return item.deliveryBucket === 'delivery_future_in_store';
      return item.deliveryBucket === 'delivery_future' || item.deliveryBucket === 'delivery_future_in_store';
    }
    // 'all'
    if (hasRiderFilter) {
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

    // Completed items after pending on Today views
    const aDone =
      (bucket === 'pickup_today' && a.pickupBucket === 'pickup_today_done')
      || (bucket === 'delivery_today' && a.deliveryBucket === 'delivery_today_done');
    const bDone =
      (bucket === 'pickup_today' && b.pickupBucket === 'pickup_today_done')
      || (bucket === 'delivery_today' && b.deliveryBucket === 'delivery_today_done');
    if (aDone !== bDone) return aDone ? 1 : -1;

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
