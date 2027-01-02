/**
 * Shared delay classification, priority sorting, and 24-hour stale rack helpers
 * for Andes Manager Dashboard.
 */

import { isPureStoreWalkIn, isTestOrderLike, isWalkInOrder } from './walkIn.js';

export const TERMINAL_ORDER_STATUSES = new Set([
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

export const PROCESSING_ORDER_STATUSES = new Set([
  'order picked up',
  'picked up',
  'picked_up',
  'reached store',
  'reached_store',
  'reached laundry facility',
  'reached_laundry',
  'at_store',
  'in_store',
  'processing',
  'in progress',
  'in_progress',
  'washing',
  'drying',
  'ironing',
  'folding',
]);

export const DELIVERY_ORDER_STATUSES = new Set([
  'ready for delivery',
  'ready_for_delivery',
  'delivery partner on the way',
  'delivery_partner_on_the_way',
  'out for delivery',
  'out_for_delivery',
  'rescheduled_return',
]);

const HOLD_SUB_REASONS = {
  rescheduled: 'Customer Rescheduled',
  not_at_location: 'Customer Not Available',
  no_contact: 'Customer Unreachable',
  customer_denied: 'Customer Denied Delivery',
  rider_denied: 'Rider Denied / Delivery Issue',
  rewash: 'Rewash Hold',
};

const MONTHS = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

export function todayIstDay(nowMs = Date.now()) {
  return new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
}

export function tsValueToMs(val) {
  if (!val) return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val < 1e12 ? val * 1000 : val;
  }
  if (typeof val?.toMillis === 'function') {
    try {
      const m = val.toMillis();
      return Number.isFinite(m) ? m : null;
    } catch {
      return null;
    }
  }
  if (typeof val?.toDate === 'function') {
    try {
      const d = val.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null;
    } catch {
      return null;
    }
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.getTime();
  }
  if (typeof val === 'object' && typeof val.seconds === 'number' && Number.isFinite(val.seconds)) {
    return val.seconds * 1000 + Math.floor((Number(val.nanoseconds) || 0) / 1e6);
  }
  if (typeof val === 'object' && typeof val._seconds === 'number' && Number.isFinite(val._seconds)) {
    return val._seconds * 1000 + Math.floor((Number(val._nanoseconds) || 0) / 1e6);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d{10,}$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : null;
    }
    if (/^\d{1,9}$/.test(trimmed)) return null;
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function msToIstDay(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
}

function parseDateStringToDay(raw, refMs = null) {
  if (!raw) return '';
  const ms = tsValueToMs(raw);
  if (typeof raw !== 'string' && ms) return msToIstDay(ms);
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && ms) return msToIstDay(ms);
  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmy) {
    const dNum = Number(dmy[1]);
    const mNum = Number(dmy[2]);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${dmy[3]}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
    }
    return '';
  }
  const m = trimmed.match(/\b(\d{1,2})\s+([A-Za-z]{3})/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const refDate = new Date((refMs || Date.now()) + 5.5 * 3600e3);
    let year = refDate.getUTCFullYear();
    const month = MONTHS[m[2].toLowerCase()];
    if (refMs && month < refDate.getUTCMonth() - 6) year += 1;
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  if (ms) return msToIstDay(ms);
  return '';
}

export function resolveBookedMs(order) {
  if (!order) return null;
  return (
    tsValueToMs(order.createdAt) ||
    tsValueToMs(order.orderTimestamp) ||
    tsValueToMs(order.orderDate) ||
    tsValueToMs(order.createdAtRaw) ||
    null
  );
}

const FMT_SHORT_DATE = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
});
const FMT_SHORT_DATETIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const SHORT_DAY_CACHE = new Map();
const SHORT_DAY_CACHE_MAX = 512;

export function resolvePickupDay(order, bookedMsOverride = undefined) {
  if (!order) return '';
  const bookedMs = bookedMsOverride === undefined ? resolveBookedMs(order) : bookedMsOverride;
  const fromSched = parseDateStringToDay(order.scheduledPickupDate, bookedMs);
  if (fromSched) return fromSched;
  const fromPickup = parseDateStringToDay(order.pickupDate, bookedMs);
  if (fromPickup) return fromPickup;
  const fromPt = parseDateStringToDay(order.pickupTime, bookedMs);
  if (fromPt) return fromPt;
  const fromDate = parseDateStringToDay(order.date || order.orderDate, bookedMs);
  if (fromDate) return fromDate;
  return bookedMs ? msToIstDay(bookedMs) : '';
}

export function resolveDropDay(order, bookedMsOverride = undefined) {
  if (!order) return '';
  const bookedMs = bookedMsOverride === undefined ? resolveBookedMs(order) : bookedMsOverride;
  const fromDrop = parseDateStringToDay(order.dropDate, bookedMs);
  if (fromDrop) return fromDrop;
  if (order.deliveryBy && typeof order.deliveryBy === 'object') {
    const rawBy = order.deliveryBy.combined || order.deliveryBy.others || order.deliveryBy.shoes;
    const fromBy = parseDateStringToDay(rawBy, bookedMs);
    if (fromBy) return fromBy;
  }
  const fromDt = parseDateStringToDay(order.dropTime || order.deliveryTime || order.dropSlot, bookedMs);
  if (fromDt) return fromDt;
  return '';
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function diffIstDays(olderDay, newerDay) {
  if (!olderDay || !newerDay) return 0;
  const mo = ISO_DAY_RE.exec(olderDay);
  const mn = ISO_DAY_RE.exec(newerDay);
  if (mo && mn) {
    const a = Date.UTC(+mo[1], +mo[2] - 1, +mo[3]);
    const b = Date.UTC(+mn[1], +mn[2] - 1, +mn[3]);
    return Math.max(0, Math.round((b - a) / 86400e3));
  }
  const a = Date.parse(`${olderDay}T12:00:00+05:30`);
  const b = Date.parse(`${newerDay}T12:00:00+05:30`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400e3));
}

function normalizeHoldReason(order, bags = [], { isWalkIn = false } = {}) {
  if (!order) return '';
  const raw = String(
    order.holdReason ||
      order.deliveryHoldReason ||
      order.deliveryFailureReason ||
      order.delayReason ||
      '',
  )
    .trim()
    .toLowerCase();

  if (HOLD_SUB_REASONS[raw]) return raw;
  if (raw.includes('rider') && (raw.includes('den') || raw.includes('fail') || raw.includes('unavail'))) {
    return 'rider_denied';
  }
  if (raw.includes('not at') || raw.includes('not avail') || raw.includes('unavailable')) {
    return 'not_at_location';
  }
  if (raw.includes('no contact') || raw.includes('unreachable') || raw.includes('not pick')) {
    return 'no_contact';
  }
  if (/\bresched/i.test(raw) && !/\b(not|no|never|un)\s*resched/i.test(raw)) return 'rescheduled';
  if (raw.includes('rewash')) return 'rewash';
  if (raw.includes('denied') || raw.includes('refus')) return 'customer_denied';

  if (order.riderDenied === true) return 'rider_denied';
  if (order.isRewash === true || order.rewash === true) return 'rewash';

  const zs = String(order.zoneStatus || '').trim().toLowerCase();
  if (zs === 'rescheduled_return') return 'rescheduled';

  if (order.deliveryDenied === true || order.customerDenied === true) {
    return 'customer_denied';
  }

  if (order.deliverySkip?.at || (!isWalkIn && order.pickupSkip?.at)) {
    const skipReason = String(
      order.deliverySkip?.reason || (!isWalkIn ? order.pickupSkip?.reason : '') || '',
    ).toLowerCase();
    if (skipReason.includes('no contact') || skipReason.includes('unreachable')) return 'no_contact';
    if (skipReason.includes('resched')) return 'rescheduled';
    return 'not_at_location';
  }

  for (const b of bags || []) {
    if (String(b?.bag_stage || '').trim().toLowerCase() === 'rescheduled_return') {
      return 'rescheduled';
    }
  }

  return '';
}

function isTerminalStatusText(raw, norm) {
  if (!raw && !norm) return false;
  if (norm.includes('partial') || raw.includes('partial')) return false;
  if (TERMINAL_ORDER_STATUSES.has(raw) || TERMINAL_ORDER_STATUSES.has(norm)) return true;
  if (raw === 'delivered_at_next_door' || norm === 'delivered at next door') return true;
  if (
    norm.includes('ready for delivery') ||
    norm.includes('delivery partner') ||
    norm.includes('out for delivery') ||
    norm.includes('ready for dispatch') ||
    norm.includes('ready for pickup')
  ) {
    return false;
  }
  if (/\b(not|never|unable\s+to|failed\s+to|yet\s+to)\s+(deliver|delivered|cancel|cancelled|canceled|complete|completed)\b/.test(norm)) {
    return false;
  }
  if (/\b(uncancell?ed|undelivered)\b/.test(norm)) return false;
  return /\b(cancel|cancelled|canceled|deliver|delivered|complet|completed|archiv|archived|abandoned|rejected|refunded)\b/.test(norm);
}

function singleStatusPhase(rawInput) {
  const raw = String(rawInput || '').toLowerCase().trim();
  if (!raw) return null;
  const norm = raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (isTerminalStatusText(raw, norm)) return 'terminal';
  if (norm.includes('partial')) {
    return 'processing';
  }
  if (
    DELIVERY_ORDER_STATUSES.has(raw) ||
    norm.includes('ready for delivery') ||
    norm.includes('ready for dispatch') ||
    norm.includes('ready for pickup') ||
    norm.includes('order ready') ||
    norm === 'ready' ||
    norm.includes('delivery partner') ||
    norm.includes('out for delivery') ||
    norm.includes('rescheduled return')
  ) {
    return 'delivery';
  }
  if (
    PROCESSING_ORDER_STATUSES.has(raw) ||
    norm.includes('picked up') ||
    norm.includes('reached store') ||
    norm.includes('reached laundry') ||
    norm.includes('at store') ||
    norm.includes('in store') ||
    norm.includes('processing') ||
    norm.includes('washing') ||
    norm.includes('drying') ||
    norm.includes('ironing') ||
    norm.includes('folding') ||
    norm.includes('tagging') ||
    norm.includes('sorting') ||
    norm.includes('packing')
  ) {
    return 'processing';
  }
  return 'pickup';
}

export function resolveOrderPhase(order) {
  if (!order) return 'pickup';
  if (order.isDelivered === true) return 'terminal';
    const rawSt = String(order.status || '').toLowerCase().trim();
  const rawZs = String(order.zoneStatus || '').toLowerCase().trim();
  const isPart = rawSt.includes('partial') || rawZs.includes('partial');
  if (
    !TERMINAL_ORDER_STATUSES.has(rawSt) &&
    !TERMINAL_ORDER_STATUSES.has(rawZs) &&
    !rawSt.includes('cancel') &&
    !rawZs.includes('cancel') &&
    (
      order.partialDeliveryReady === true ||
      order.readyOnRack === true ||
      (Array.isArray(order.readyBagIds) && order.readyBagIds.length > 0 && isPart)
    )
  ) {
    return 'delivery';
  }
  const phases = [
    singleStatusPhase(order.status),
    singleStatusPhase(order.rawStatus),
    singleStatusPhase(order.zoneStatus),
  ].filter(Boolean);
  if (phases.includes('terminal')) return 'terminal';
  if (phases.includes('delivery')) return 'delivery';
  if (phases.includes('processing')) return 'processing';
  return 'pickup';
}

export function classifyOrderDelay(order, optsOrBags = {}, maybeOpts = null) {
  const isBagArray = Array.isArray(optsOrBags);
  const bags = isBagArray ? optsOrBags : (Array.isArray(optsOrBags?.bags) ? optsOrBags.bags : []);
  const opts = isBagArray ? (maybeOpts || {}) : (optsOrBags || {});
  const nowMs = opts.nowMs ?? Date.now();
  const todayRef = opts.todayRef || todayIstDay(nowMs);
  const referenceDay = opts.referenceDay || todayRef;

  const bookedMs = opts.bookedMs !== undefined ? opts.bookedMs : resolveBookedMs(order);
  const pickupDay = resolvePickupDay(order, bookedMs);
  const dropDay = resolveDropDay(order, bookedMs);
  const phase = opts.phase || resolveOrderPhase(order);
  const walkIn = isWalkInOrder(order);

  const base = {
    isDelayed: false,
    isOperationalDelay: false,
    isCustomerHold: false,
    isCustomerDelayed: false,
    isStuck: false,
    isWalkIn: walkIn,
    isPureWalkIn: isPureStoreWalkIn(order),
    phase,
    category: 'on_time',
    categoryLabel: 'On Time',
    subReason: '',
    subReasonLabel: '',
    delayDays: 0,
    delayHours: 0,
    delayText: '',
    priorityRank: 5,
    priorityTier: 'NORMAL',
    priorityLabel: 'Normal',
    bookedMs,
    pickupDay,
    dropDay,
    isFutureStop: false,
  };

  if (!order || order.deleted === true || order.isDeleted === true || order.archived === true || phase === 'terminal') {
    return base;
  }

  const slaMs = tsValueToMs(order.slaDeadline);
  const effectiveNowMs =
    referenceDay === todayRef ? nowMs : Date.parse(`${referenceDay}T12:00:00+05:30`);
  const slaHours = order.ultraFastDelivery ? 24 : 48;
  const bookedDueMs = bookedMs ? bookedMs + slaHours * 3600e3 : null;
  const holdReason = normalizeHoldReason(order, bags, { isWalkIn: walkIn });

  // Future stop check (never mark tomorrow/future pickups or non-overdue future deliveries as delayed)
  const isFuturePickup = phase === 'pickup' && Boolean(pickupDay && pickupDay > referenceDay);
  const isFutureDelivery =
    (phase === 'delivery' || phase === 'processing') &&
    Boolean(dropDay && dropDay > referenceDay);

  if (holdReason) {
    const targetDay = phase === 'pickup' ? pickupDay : dropDay || pickupDay;
    const delayDays = targetDay && targetDay < referenceDay ? diffIstDays(targetDay, referenceDay) : 0;
    const subReasonLabel = HOLD_SUB_REASONS[holdReason] || 'Customer Delayed';
    return {
      ...base,
      isDelayed: false,
      isOperationalDelay: false,
      isCustomerHold: true,
      isCustomerDelayed: true,
      isWalkIn: walkIn,
      category: 'customer_delay',
      categoryLabel: 'Customer Delayed',
      subReason: holdReason,
      subReasonLabel,
      delayDays,
      delayHours: delayDays * 24,
      delayText: `Customer Delayed · ${subReasonLabel}${delayDays >= 1 ? ` (${delayDays}d)` : ''}`,
      priorityRank: 4,
      priorityTier: 'HOLD',
      priorityLabel: `Customer Delayed · ${subReasonLabel}`,
      isFutureStop: isFuturePickup || isFutureDelivery,
    };
  }

  // Walk-in orders NEVER enter operational delays (pickup_delay / processing_delay / delivery_delay).
  if (walkIn) {
    const overdueDays = dropDay && dropDay < referenceDay ? diffIstDays(dropDay, referenceDay) : 0;
    return {
      ...base,
      isWalkIn: true,
      isDelayed: false,
      isOperationalDelay: false,
      isCustomerHold: false,
      isCustomerDelayed: false,
      category: 'walk_in',
      categoryLabel: 'Walk-In',
      delayDays: overdueDays,
      delayHours: overdueDays * 24,
      delayText: overdueDays >= 1 ? `Walk-In · Due ${overdueDays}d ago` : 'Walk-In Order',
      priorityRank: 5,
      priorityTier: 'WALK-IN',
      priorityLabel: 'Walk-In',
      isFutureStop: isFuturePickup || isFutureDelivery,
    };
  }

  if (isFuturePickup || isFutureDelivery) {
    return {
      ...base,
      isFutureStop: true,
    };
  }

  // 1. Pickup Delay (HIGHEST PRIORITY — always sorted first)
  if (phase === 'pickup') {
    const pastPickupDay = Boolean(pickupDay && pickupDay < referenceDay);
    const pastSlaNow = Boolean(slaMs && effectiveNowMs > slaMs && (!pickupDay || pickupDay === referenceDay));
    if (pastPickupDay || pastSlaNow) {
      const rawDelayDays = pastPickupDay ? Math.max(1, diffIstDays(pickupDay, referenceDay)) : 0;
      const delayHours = slaMs && effectiveNowMs > slaMs
        ? Math.max(1, Math.floor((effectiveNowMs - slaMs) / 3600e3))
        : rawDelayDays * 24;
      const delayDays = delayHours >= 24 ? Math.floor(delayHours / 24) : 0;
      const dayWord = delayDays === 1 ? 'day' : 'days';
      const isStuck = delayDays >= 3 || delayHours >= 72;
      const tier = (isStuck || delayHours >= 48) ? 'P0' : delayHours >= 24 ? 'P1' : 'P2';
      const tierLabel = tier === 'P0'
        ? (isStuck ? 'P0 · Stuck Pickup' : 'P0 · Urgent Pickup')
        : tier === 'P1'
          ? 'P1 · Pickup Delayed'
          : 'P2 · Early Pickup Delay';
      return {
        ...base,
        isDelayed: true,
        isOperationalDelay: true,
        isStuck,
        category: 'pickup_delay',
        categoryLabel: 'Pickup Delay',
        delayDays,
        delayHours,
        delayText: delayDays >= 1 ? `Pickup delayed by ${delayDays} ${dayWord}` : `Pickup delayed by ${delayHours}h`,
        priorityRank: 1,
        priorityTier: tier,
        priorityLabel: tierLabel,
      };
    }
    return base;
  }

  // 2. Processing Delay
  if (phase === 'processing') {
    const pastDropDay = Boolean(dropDay && dropDay < referenceDay);
    const pastSla = Boolean(slaMs && effectiveNowMs > slaMs && (!dropDay || dropDay === referenceDay));
    const pastBookedSla = Boolean(!dropDay && !slaMs && bookedDueMs && effectiveNowMs > bookedDueMs);
    if (pastDropDay || pastSla || pastBookedSla) {
      let delayDays = 0;
      let delayHours = 0;
      if (pastDropDay) {
        delayDays = Math.max(1, diffIstDays(dropDay, referenceDay));
        delayHours = delayDays * 24;
      } else {
        const dueMs = pastSla ? slaMs : bookedDueMs;
        delayHours = Math.max(1, Math.floor((effectiveNowMs - dueMs) / 3600e3));
        delayDays = delayHours >= 24 ? Math.floor(delayHours / 24) : 0;
      }
      const dayWord = delayDays === 1 ? 'day' : 'days';
      const isStuck = delayDays >= 3 || delayHours >= 72;
      const tier = isStuck ? 'P0' : delayHours >= 24 ? 'P1' : 'P2';
      const tierLabel = tier === 'P0'
        ? 'P0 · Stuck Processing'
        : tier === 'P1'
          ? 'P1 · High Processing'
          : 'P2 · Early Processing Delay';
      return {
        ...base,
        isDelayed: true,
        isOperationalDelay: true,
        isStuck,
        category: 'processing_delay',
        categoryLabel: 'Processing Delay',
        delayDays,
        delayHours,
        delayText: delayDays >= 1 ? `Processing delayed by ${delayDays} ${dayWord}` : `Processing delayed by ${delayHours}h`,
        priorityRank: 2,
        priorityTier: tier,
        priorityLabel: tierLabel,
      };
    }
    return base;
  }

  // 3. Delivery Delay
  if (phase === 'delivery') {
    const pastDropDay = Boolean(dropDay && dropDay < referenceDay);
    const pastSla = Boolean(slaMs && effectiveNowMs > slaMs && (!dropDay || dropDay === referenceDay));
    const pastBookedSla = Boolean(!dropDay && !slaMs && bookedDueMs && effectiveNowMs > bookedDueMs);
    if (pastDropDay || pastSla || pastBookedSla) {
      let delayDays = 0;
      let delayHours = 0;
      if (pastDropDay) {
        delayDays = Math.max(1, diffIstDays(dropDay, referenceDay));
        delayHours = delayDays * 24;
      } else {
        const dueMs = pastSla ? slaMs : bookedDueMs;
        delayHours = Math.max(1, Math.floor((effectiveNowMs - dueMs) / 3600e3));
        delayDays = delayHours >= 24 ? Math.floor(delayHours / 24) : 0;
      }
      const dayWord = delayDays === 1 ? 'day' : 'days';
      const isStuck = delayDays >= 3 || delayHours >= 72;
      const tier = (isStuck || delayDays >= 2) ? 'P0' : 'P1';
      const tierLabel = tier === 'P0'
        ? (isStuck ? 'P0 · Stuck Delivery' : 'P0 · Critical Delivery')
        : 'P1 · High Delivery';
      return {
        ...base,
        isDelayed: true,
        isOperationalDelay: true,
        isStuck,
        category: 'delivery_delay',
        categoryLabel: 'Delivery Delay',
        delayDays,
        delayHours,
        delayText: delayDays >= 1 ? `Delivery delayed by ${delayDays} ${dayWord}` : `Delivery delayed by ${delayHours}h`,
        priorityRank: 3,
        priorityTier: tier,
        priorityLabel: tierLabel,
      };
    }
  }

  return base;
}

export function compareDelayedOrders(a, b) {
  const da = a?.delayInfo || a;
  const db = b?.delayInfo || b;
  const rankDiff = (da?.priorityRank ?? 5) - (db?.priorityRank ?? 5);
  if (rankDiff !== 0) return rankDiff;
  const dayDiff = (db?.delayDays ?? 0) - (da?.delayDays ?? 0);
  if (dayDiff !== 0) return dayDiff;
  const hrDiff = (db?.delayHours ?? 0) - (da?.delayHours ?? 0);
  if (hrDiff !== 0) return hrDiff;
  return (da?.bookedMs ?? Number.MAX_SAFE_INTEGER) - (db?.bookedMs ?? Number.MAX_SAFE_INTEGER);
}

export function formatShortIstDate(dayStr) {
  if (!dayStr) return '—';
  const hit = SHORT_DAY_CACHE.get(dayStr);
  if (hit !== undefined) return hit;
  const d = new Date(`${dayStr}T12:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return String(dayStr);
  const res = FMT_SHORT_DATE.format(d);
  if (SHORT_DAY_CACHE.size >= SHORT_DAY_CACHE_MAX) {
    SHORT_DAY_CACHE.delete(SHORT_DAY_CACHE.keys().next().value);
  }
  SHORT_DAY_CACHE.set(dayStr, res);
  return res;
}

export function formatShortIstDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return FMT_SHORT_DATETIME.format(d);
}

export function evaluateStaleRackBag(bag, linkedOrder = null, { referenceDay = todayIstDay(), nowMs = Date.now() } = {}) {
  const empty = {
    isStale: false,
    dwellHours: 0,
    dwellLabel: '',
    isDeliveryRack: false,
    exemptReason: '',
    warningText: '',
  };
  if (!bag || bag.retired_legacy_bag) return empty;
  const slotId = String(bag.slot_id || bag.slotId || '').trim().toUpperCase();
  if (!slotId || slotId === 'CR1' || slotId === 'CR2') return empty;
  const status = String(bag.status || '').toLowerCase().trim();
  if (status === 'unassigned' || status === 'free' || status === 'empty') {
    if (!bag.current_order_id) return empty;
  }

  const placedMs =
    tsValueToMs(bag.slot_placed_at) ||
    tsValueToMs(bag.stage_updated_at) ||
    tsValueToMs(bag.last_scanned_at) ||
    tsValueToMs(bag.updated_at) ||
    tsValueToMs(bag.assigned_at);

  if (!placedMs) return empty;
  const elapsedMs = Math.max(0, nowMs - placedMs);
  const dwellHours = elapsedMs / 3600e3;
  const wholeH = Math.floor(dwellHours);
  const remM = Math.floor((elapsedMs % 3600e3) / 60000);
  const dwellLabel = wholeH >= 48
    ? `${Math.floor(wholeH / 24)}d ${wholeH % 24}h`
    : wholeH >= 1
      ? `${wholeH}h ${remM}m`
      : `${remM}m`;

  const rackCode = slotId[0] || '';
  const bagStage = String(bag.bag_stage || '').toLowerCase().trim();
  const isDeliveryRack = ['G', 'H', 'I', 'J'].includes(rackCode) || bagStage === 'ready_for_dispatch';

  if (!isDeliveryRack) {
    if (dwellHours >= 24) {
      return {
        isStale: true,
        dwellHours,
        dwellLabel,
        isDeliveryRack: false,
        exemptReason: '',
        warningText: `Sitting on ${slotId} for ${dwellLabel}`,
      };
    }
    return { ...empty, dwellHours, dwellLabel, isDeliveryRack: false };
  }

  // Delivery rack (G-J / ready_for_dispatch): exempt if intentionally rescheduled, on customer hold, or future drop date
  const holdReason = normalizeHoldReason(linkedOrder, [bag], { isWalkIn: isWalkInOrder(linkedOrder) });
  const dropDay = linkedOrder ? resolveDropDay(linkedOrder) : '';
  const isRescheduledOrHold =
    Boolean(holdReason) ||
    bagStage === 'rescheduled_return' ||
    linkedOrder?.deliveryDenied === true ||
    linkedOrder?.customerDenied === true ||
    String(linkedOrder?.zoneStatus || '').toLowerCase().trim() === 'rescheduled_return';
  const isFutureDrop = Boolean(dropDay && dropDay > referenceDay);

  if (isRescheduledOrHold || isFutureDrop) {
    return {
      ...empty,
      isStale: false,
      dwellHours,
      dwellLabel,
      isDeliveryRack: true,
      exemptReason: isRescheduledOrHold ? 'Rescheduled / Customer Delayed' : 'Future Delivery Date',
      warningText: '',
    };
  }

  if (dwellHours >= 24) {
    return {
      isStale: true,
      dwellHours,
      dwellLabel,
      isDeliveryRack: true,
      exemptReason: '',
      warningText: `On delivery rack ${slotId} >24h (${dwellLabel})`,
    };
  }

  return { ...empty, dwellHours, dwellLabel, isDeliveryRack: true };
}

/**
 * Single source of truth for live delays, Customer Delayed, and Walk-In lists/counts.
 * Shared across App.jsx sidebar badge, OverviewTab red alert banner, and DelayedOnHoldTab.
 */
export function summarizeLiveDelays(
  orders = [],
  { bagsByOrder = {}, referenceDay = todayIstDay(), nowMs = Date.now(), excludeTestOrders = true } = {},
) {
  const todayRef = todayIstDay(nowMs);
  const classifiedOrders = [];
  for (const o of orders || []) {
    if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) continue;
    const phase = resolveOrderPhase(o);
    if (phase === 'terminal') continue;
    if (excludeTestOrders && isTestOrderLike(o)) continue;
    const bags = bagsByOrder[o.id] || [];
    const delayInfo = classifyOrderDelay(o, { bags, referenceDay, nowMs, phase, todayRef });
    classifiedOrders.push({ order: o, bags, delayInfo });
  }

  const opsDelayedList = classifiedOrders
    .filter((x) => x.delayInfo.isOperationalDelay)
    .sort(compareDelayedOrders);
  const customerDelayedList = classifiedOrders
    .filter((x) => x.delayInfo.isCustomerHold)
    .sort(compareDelayedOrders);
  const walkInList = classifiedOrders
    .filter((x) => x.delayInfo.isWalkIn && !x.delayInfo.isCustomerHold)
    .sort((a, b) => (
      (b.delayInfo.delayDays - a.delayInfo.delayDays) ||
      ((b.delayInfo.phase === 'delivery' ? 1 : 0) - (a.delayInfo.phase === 'delivery' ? 1 : 0)) ||
      ((a.delayInfo.bookedMs || 0) - (b.delayInfo.bookedMs || 0))
    ));

  const stuckList = opsDelayedList.filter((x) => x.delayInfo.isStuck);

  let pickup = 0;
  let processing = 0;
  let delivery = 0;
  for (const item of opsDelayedList) {
    if (item.delayInfo.category === 'pickup_delay') pickup += 1;
    else if (item.delayInfo.category === 'processing_delay') processing += 1;
    else if (item.delayInfo.category === 'delivery_delay') delivery += 1;
  }

  return {
    classifiedOrders,
    opsDelayedList,
    stuckList,
    customerDelayedList,
    walkInList,
    counts: {
      pickup,
      processing,
      delivery,
      stuck: stuckList.length,
      customer: customerDelayedList.length,
      walkIn: walkInList.length,
      opsTotal: pickup + processing + delivery,
    },
  };
}
