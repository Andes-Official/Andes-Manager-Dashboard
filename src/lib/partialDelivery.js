// Canonical pure part-delivery & split-payment helpers shared between
// Manager Dashboard and Admin Portal (kept identical across both repos).
// No Firestore writes, no UI imports, safe in Node tests and browsers.

const FINISHED_BAG_STAGES = new Set([
  'ready_for_dispatch',
  'rescheduled_return',
  'out_for_delivery',
]);

const TERMINAL_STATUSES = new Set([
  'delivered',
  'delivered_at_next_door',
  'delivered at next door',
  'completed',
  'archived',
  'cancelled',
  'canceled',
  'rejected',
  'refunded',
  'abandoned',
]);

const PAID_STATUS_VALUES = new Set(['paid', 'completed', 'success', 'captured']);

const money = (v) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

export const round2 = (n) => Math.round(money(n) * 100) / 100;

export function fmtInrPlain(v) {
  const n = round2(v);
  if (Math.abs(n - Math.round(n)) < 0.005) {
    return Math.round(n).toLocaleString('en-IN');
  }
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function tsToMsSafe(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? val * 1000 : val;
  }
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isFinite(t) && t > 0 ? t : 0;
  }
  if (typeof val === 'object') {
    if (typeof val.toMillis === 'function') {
      try {
        const m = val.toMillis();
        return Number.isFinite(m) && m > 0 ? m : 0;
      } catch {
        return 0;
      }
    }
    if (typeof val.toDate === 'function') {
      try {
        const d = val.toDate();
        const t = d?.getTime?.();
        return Number.isFinite(t) && t > 0 ? t : 0;
      } catch {
        return 0;
      }
    }
    const sec = typeof val.seconds === 'number' ? val.seconds : (typeof val._seconds === 'number' ? val._seconds : NaN);
    if (Number.isFinite(sec) && sec > 0) {
      const ns = typeof val.nanoseconds === 'number' ? val.nanoseconds : (typeof val._nanoseconds === 'number' ? val._nanoseconds : 0);
      return sec * 1000 + Math.floor(ns / 1e6);
    }
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const p = Date.parse(`${s}T00:00:00+05:30`);
      return Number.isFinite(p) ? p : 0;
    }
    const p = Date.parse(s);
    return Number.isFinite(p) && p > 0 ? p : 0;
  }
  return 0;
}

export function msToIstDaySafe(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

const cleanBagId = (v) => String(v ?? '').trim().toUpperCase();

function pushUniqueIds(targetSet, rawList) {
  if (!Array.isArray(rawList)) return;
  for (const item of rawList) {
    const id = typeof item === 'object' && item
      ? cleanBagId(item.bagId ?? item.bag_id ?? item.short_code ?? item.id)
      : cleanBagId(item);
    if (id) targetSet.add(id);
  }
}

export function isPartialStatusText(raw) {
  const s = String(raw || '').toLowerCase().trim();
  return Boolean(s && s.includes('partial'));
}

export function isTerminalOrderStatus(order) {
  if (!order) return false;
  const st = String(order.status || order.rawStatus || '').toLowerCase().trim();
  const zs = String(order.zoneStatus || '').toLowerCase().trim();
  if (isPartialStatusText(st) && (!zs || isPartialStatusText(zs))) return false;
  if (order.isCancelled === true || order.cancelled === true) return true;
  if (st && !isPartialStatusText(st) && TERMINAL_STATUSES.has(st)) return true;
  if (zs && !isPartialStatusText(zs) && TERMINAL_STATUSES.has(zs)) return true;
  if (st && !isPartialStatusText(st) && st.includes('cancel')) return true;
  if (zs && !isPartialStatusText(zs) && zs.includes('cancel')) return true;
  return false;
}

export function isOutForDeliveryStatus(order) {
  if (!order) return false;
  const st = String(order.status || order.rawStatus || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  const zs = String(order.zoneStatus || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  return (
    st.includes('out for delivery') ||
    st.includes('delivery partner on the way') ||
    zs.includes('out for delivery') ||
    zs.includes('delivery partner on the way')
  );
}

export function canonicalOrderTotal(order, verification = null) {
  if (!order) return 0;
  const vAmt = verification?.payment?.amount;
  if (vAmt !== undefined && vAmt !== null && vAmt !== '' && Number.isFinite(Number(vAmt)) && Number(vAmt) >= 0) {
    if (Number(vAmt) === 0 && (
      order.manualAmountOverride === true ||
      order.totalCost === 0 ||
      order.total === 0 ||
      order.amount === 0 ||
      Boolean(order.paymentUpdatedAt)
    )) {
      return 0;
    }
    if (Number(vAmt) > 0) {
      return round2(Number(vAmt));
    }
  }
  const hasExplicitZeroOverride =
    (order.manualAmountOverride === true && (
      order.totalCost === 0 || order.totalCost === '0' ||
      order.total === 0 || order.total === '0' ||
      order.amount === 0 || order.amount === '0'
    )) ||
    ((order.totalCost === 0 || order.totalCost === '0') && Boolean(order.paymentUpdatedAt));
  if (hasExplicitZeroOverride) {
    return 0;
  }
  const candidates = [
    order.totalCost,
    order.totalAmount,
    order.finalAmount,
    order.payableAmount,
    order.breakdown?.total,
    order.breakdown?.totalCost,
    order.total,
    order.amount,
  ];
  for (const c of candidates) {
    const n = money(c);
    if (n > 0) return round2(n);
  }
  return 0;
}

export function normalizePartialTrips(order) {
  const raw = Array.isArray(order?.partialDeliveries) ? order.partialDeliveries : [];
  return raw.map((t, idx) => {
    const atMs = tsToMsSafe(t?.at ?? t?.timestamp ?? t?.deliveredAt);
    const bagsRaw = Array.isArray(t?.bags) ? t.bags : [];
    const bags = bagsRaw.map((b) => {
      if (typeof b === 'string') return { bagId: cleanBagId(b), service: '' };
      return {
        bagId: cleanBagId(b?.bagId ?? b?.bag_id ?? b?.short_code ?? b?.id),
        service: String(b?.service ?? b?.current_service ?? '').trim(),
      };
    }).filter((b) => b.bagId);
    const bagIds = bags.map((b) => b.bagId);
    return {
      index: idx,
      atMs,
      dayIst: msToIstDaySafe(atMs),
      riderId: String(t?.riderId ?? t?.rider_id ?? '').trim(),
      reason: String(t?.reason ?? '').trim(),
      reasonText: String(t?.reasonText ?? t?.reason_text ?? t?.reason ?? '').trim(),
      note: String(t?.note ?? '').trim(),
      bags,
      bagIds,
      remaining: Math.max(0, Math.round(money(t?.remaining))),
      handedTo: String(t?.handedTo ?? 'customer').trim(),
      amountPaid: round2(Math.max(0, money(t?.amountPaid ?? t?.paid))),
      amountLeft: round2(Math.max(0, money(t?.amountLeft ?? t?.due))),
    };
  });
}

export function getOrderPartialMeta(order, { liveBags = [], totalOverride = null, verification = null } = {}) {
  const o = order || {};
  const trips = normalizePartialTrips(o);
  const statusLow = String(o.status || o.rawStatus || '').toLowerCase().trim();
  const zoneLow = String(o.zoneStatus || '').toLowerCase().trim();
  const isTerminal = isTerminalOrderStatus(o);
  const isCancelled = o.isCancelled === true || o.cancelled === true || statusLow.includes('cancel') || zoneLow.includes('cancel');
  const isDelivered = !isCancelled && isTerminal;
  const isOfd = !isTerminal && isOutForDeliveryStatus(o);

  const deliveredSet = new Set();
  pushUniqueIds(deliveredSet, o.deliveredJuteBagIds);
  for (const t of trips) {
    for (const id of t.bagIds) deliveredSet.add(id);
  }

  // Build alias map from liveBags so JB-000123 and short code AB1 collapse to one ID.
  const aliasMap = new Map();
  for (const b of liveBags || []) {
    if (!b || typeof b !== 'object') continue;
    const docId = cleanBagId(b.id ?? b.bag_id);
    const shortCode = cleanBagId(b.short_code ?? b.bag_code ?? b.code);
    const canonical = shortCode || docId;
    if (!canonical) continue;
    if (docId) aliasMap.set(docId, canonical);
    if (shortCode) aliasMap.set(shortCode, canonical);
  }
  const canon = (id) => aliasMap.get(cleanBagId(id)) || cleanBagId(id);

  const deliveredCanon = new Set([...deliveredSet].map(canon).filter(Boolean));

  const readySet = new Set();
  const rawReady = Array.isArray(o.readyBagIds) ? o.readyBagIds : [];
  for (const id of rawReady) {
    const c = canon(id);
    if (c && !deliveredCanon.has(c)) readySet.add(c);
  }
  for (const b of liveBags || []) {
    if (!b || typeof b !== 'object') continue;
    const st = String(b.status ?? '').toLowerCase().trim();
    if (st === 'unassigned' || st === 'free' || st === 'retired' || b.retired_legacy_bag === true) continue;
    const stage = String(b.bag_stage ?? '').toLowerCase().trim();
    if (FINISHED_BAG_STAGES.has(stage)) {
      const c = canon(b.short_code ?? b.id ?? b.bag_id);
      if (c && !deliveredCanon.has(c)) readySet.add(c);
    }
  }

  const pendingSet = new Set();
  const explicitPending = Array.isArray(o.pendingJuteBagIds) ? o.pendingJuteBagIds : [];
  if (explicitPending.length > 0) {
    for (const id of explicitPending) {
      const c = canon(id);
      if (c && !deliveredCanon.has(c)) pendingSet.add(c);
    }
  } else {
    const unionRaw = new Set();
    pushUniqueIds(unionRaw, o.bags);
    pushUniqueIds(unionRaw, o.juteBagIds);
    pushUniqueIds(unionRaw, o.deliveryJuteBagIds);
    pushUniqueIds(unionRaw, o.receivedJuteBagIds);
    for (const id of unionRaw) {
      const c = canon(id);
      if (c && !deliveredCanon.has(c)) pendingSet.add(c);
    }
    for (const b of liveBags || []) {
      if (!b || typeof b !== 'object') continue;
      const st = String(b.status ?? '').toLowerCase().trim();
      if (st === 'unassigned' || st === 'free' || st === 'retired' || b.retired_legacy_bag === true) continue;
      const c = canon(b.short_code ?? b.id ?? b.bag_id);
      if (c && !deliveredCanon.has(c)) pendingSet.add(c);
    }
  }
  for (const c of readySet) pendingSet.add(c);

  const deliveredBagIds = [...deliveredCanon].sort();
  const pendingBagIds = [...pendingSet].sort();
  const readyBagIds = [...readySet].sort();
  const deliveredCount = deliveredBagIds.length;
  const pendingCount = pendingBagIds.length;
  const readyCount = readyBagIds.length;
  const totalActiveBagCount = pendingCount;
  const totalOrderBagCount = new Set([...deliveredBagIds, ...pendingBagIds]).size;

  const hadPartialDeliveries =
    trips.length > 0 ||
    (!isTerminal && deliveredCount > 0) ||
    o.partialDelivery === true ||
    o.partiallyDelivered === true ||
    o.isPartiallyDelivered === true ||
    isPartialStatusText(statusLow) ||
    isPartialStatusText(zoneLow);

  const isPartDelivered = !isTerminal && hadPartialDeliveries;
  const isPartReady =
    !isTerminal &&
    !isOfd &&
    readyCount > 0 &&
    (
      o.partialDeliveryReady === true ||
      (totalActiveBagCount > 0 && readyCount < totalActiveBagCount)
    );
  const isRestReady =
    !isTerminal &&
    hadPartialDeliveries &&
    (
      statusLow === 'ready for delivery' ||
      zoneLow === 'ready for delivery' ||
      o.readyOnRack === true ||
      (pendingCount > 0 && readyCount >= pendingCount)
    );

  // Payment split (strict amountDue > 0 rule: NEVER treat part-paid as fully paid!)
  const partialBill = o.partialBill && typeof o.partialBill === 'object' ? o.partialBill : null;
  const prepaid = partialBill?.prepaid === true;
  const hasExplicitDueField = o.amountDue !== undefined && o.amountDue !== null && o.amountDue !== '';
  const rawAmountDue = hasExplicitDueField ? round2(Math.max(0, money(o.amountDue))) : 0;
  const manualPaid = money(o.manualPaidAmount);
  const rawAmountPaid = round2(Math.max(0, manualPaid > 0 ? manualPaid : money(o.amountPaid)));
  const tripsPaidSum = round2(trips.reduce((s, t) => s + t.amountPaid, 0));
  const total = round2(
    totalOverride !== null && totalOverride !== undefined && Number.isFinite(Number(totalOverride))
      ? Math.max(0, Number(totalOverride))
      : canonicalOrderTotal(o, verification),
  );

  const payStatusRaw = String(
    verification?.payment?.status ||
    o.paymentStatus ||
    o.payment_status ||
    '',
  ).toLowerCase().trim();
  const explicitPaidFlag =
    o.isPaid === true ||
    o.paymentDoneOnDelivery === true ||
    o.payment_done_on_delivery === true ||
    PAID_STATUS_VALUES.has(payStatusRaw);

  let isFullyPaid = false;
  let amountPaid = 0;
  let amountDue = 0;
  let isPartPaid = false;
  let hasExplicitSplitDue = false;

  if (prepaid && rawAmountDue <= 0) {
    isFullyPaid = true;
    amountPaid = total;
    amountDue = 0;
  } else if (
    rawAmountDue > 0 &&
    (hadPartialDeliveries || rawAmountPaid > 0 || tripsPaidSum > 0 || payStatusRaw === 'partial')
  ) {
    // Explicit remaining due from server wins only on genuine split/partial payments!
    isFullyPaid = false;
    amountPaid = round2(Math.max(rawAmountPaid, tripsPaidSum));
    amountDue = rawAmountDue;
    isPartPaid = true;
    hasExplicitSplitDue = true;
  } else if (explicitPaidFlag) {
    isFullyPaid = true;
    amountPaid = total;
    amountDue = 0;
  } else if (rawAmountDue > 0) {
    // Normal unpaid order carrying amountDue > 0 without any partial payment yet.
    isFullyPaid = false;
    amountPaid = 0;
    amountDue = rawAmountDue;
    isPartPaid = false;
    hasExplicitSplitDue = false;
  } else if (hadPartialDeliveries && (rawAmountPaid > 0 || tripsPaidSum > 0)) {
    const paidSoFar = round2(Math.max(rawAmountPaid, tripsPaidSum));
    const rem = round2(Math.max(0, total - paidSoFar));
    if (rem > 0) {
      isFullyPaid = false;
      amountPaid = paidSoFar;
      amountDue = rem;
      isPartPaid = true;
      hasExplicitSplitDue = true;
    } else {
      isFullyPaid = true;
      amountPaid = total > 0 ? total : paidSoFar;
      amountDue = 0;
    }
  } else if (rawAmountPaid > 0 && total > rawAmountPaid) {
    isFullyPaid = false;
    amountPaid = rawAmountPaid;
    amountDue = round2(total - rawAmountPaid);
    isPartPaid = true;
    hasExplicitSplitDue = true;
  } else if (payStatusRaw === 'partial' && total > 0) {
    isFullyPaid = false;
    amountPaid = round2(Math.max(rawAmountPaid, tripsPaidSum));
    amountDue = round2(Math.max(0, total - amountPaid));
    isPartPaid = amountDue > 0;
    hasExplicitSplitDue = amountDue > 0;
  } else {
    isFullyPaid = false;
    amountPaid = 0;
    amountDue = total;
  }

  const partReadyLabel = isPartReady
    ? `Ready for delivery · ${readyCount} of ${totalActiveBagCount || readyCount} bags`
    : '';
  const moneySplitLabel = hasExplicitSplitDue
    ? `Paid ₹${fmtInrPlain(amountPaid)} · Due ₹${fmtInrPlain(amountDue)}`
    : '';
  const restAssignBanner = hadPartialDeliveries && !isTerminal
    ? (amountDue > 0
      ? `Rest of a part delivery · ₹${fmtInrPlain(amountDue)} to collect`
      : 'Rest of a part delivery · Paid in full')
    : '';

  return {
    trips,
    tripsPaidSum,
    partialBill,
    prepaid,
    deliveredBagIds,
    pendingBagIds,
    readyBagIds,
    deliveredCount,
    pendingCount,
    readyCount,
    totalActiveBagCount,
    totalOrderBagCount,
    hadPartialDeliveries,
    isPartDelivered,
    isPartReady,
    isRestReady,
    isTerminal,
    isCancelled,
    isDelivered,
    isOfd,
    total,
    amountPaid,
    amountDue,
    isFullyPaid,
    isPartPaid,
    hasExplicitSplitDue,
    partReadyLabel,
    moneySplitLabel,
    restAssignBanner,
  };
}

/**
 * Payment collection events broken out by exact IST collection day.
 * Normal and prepaid orders emit one event on defaultPaidDay (unchanged).
 * Non-prepaid part-delivered orders emit each trip's collected amount on its
 * trip day, plus the final remainder on laterPaidAt/delivery day once settled.
 */
export function getOrderPaymentEvents(
  order,
  {
    total = null,
    isPaid = null,
    defaultPaidDay = '',
    method = '',
    isCash = false,
    verification = null,
  } = {},
) {
  if (!order) return [];
  const meta = getOrderPartialMeta(order, { totalOverride: total, verification });
  if (meta.isCancelled) return [];
  const effTotal = meta.total;
  const paidFlag = isPaid === null ? meta.isFullyPaid : Boolean(isPaid && meta.amountDue <= 0);

  if (meta.prepaid || meta.trips.length === 0) {
    if (!paidFlag || effTotal <= 0) return [];
    return [
      {
        day: defaultPaidDay || msToIstDaySafe(tsToMsSafe(order.paidAt || order.paymentUpdatedAt || order.paymentRecordedAt || order.deliveredAt)),
        amount: effTotal,
        kind: 'full',
        riderId: String(order.deliveryRiderId || order.riderId || '').trim(),
        tripIndex: null,
        method,
        isCash,
      },
    ];
  }

  const events = [];
  for (const t of meta.trips) {
    if (t.amountPaid > 0) {
      events.push({
        day: t.dayIst || defaultPaidDay,
        amount: t.amountPaid,
        kind: 'partial',
        riderId: t.riderId,
        tripIndex: t.index,
        method,
        isCash,
      });
    }
  }
  if (paidFlag && meta.amountDue <= 0) {
    const finalAmt = round2(Math.max(0, effTotal - meta.tripsPaidSum));
    if (finalAmt > 0) {
      const laterDay = msToIstDaySafe(
        tsToMsSafe(
          meta.partialBill?.laterPaidAt ||
          order.paidAt ||
          order.paymentUpdatedAt ||
          order.paymentRecordedAt ||
          order.deliveredAt ||
          order.completedAt,
        ),
      ) || defaultPaidDay;
      events.push({
        day: laterDay,
        amount: finalAmt,
        kind: 'final',
        riderId: String(order.deliveryRiderId || order.riderId || '').trim(),
        tripIndex: null,
        method,
        isCash,
      });
    }
  }
  return events;
}

/**
 * Revenue recognition events broken out by delivery trip day.
 * Normal and prepaid orders emit one event on defaultRevDay when eligible.
 * Non-prepaid part-delivered orders recognize each delivered trip's collected
 * portion on its trip day, and the remaining balance only once the rest is
 * ready/out-for-delivery/delivered/fully paid.
 */
export function getOrderRevenueEvents(
  order,
  {
    total = null,
    isEligible = false,
    defaultRevDay = '',
    isDelivered = false,
    isFinalReadyOrOfd = false,
    isFullyPaid = false,
    verification = null,
  } = {},
) {
  if (!order) return [];
  const meta = getOrderPartialMeta(order, { totalOverride: total, verification });
  if (meta.isCancelled) return [];
  const effTotal = meta.total;

  if (meta.prepaid || meta.trips.length === 0) {
    if (!isEligible || effTotal <= 0) return [];
    return [{ day: defaultRevDay, amount: effTotal, kind: 'full' }];
  }

  const events = [];
  for (const t of meta.trips) {
    if (t.amountPaid > 0) {
      events.push({
        day: t.dayIst || defaultRevDay,
        amount: t.amountPaid,
        kind: 'partial',
      });
    }
  }
  const rem = round2(Math.max(0, effTotal - meta.tripsPaidSum));
  if (rem > 0 && (isDelivered || isFinalReadyOrOfd || isFullyPaid)) {
    events.push({
      day: defaultRevDay,
      amount: rem,
      kind: 'final',
    });
  }
  return events;
}

export function canCancelOrDeleteOrder(order) {
  if (!order) return { allowed: true, reason: '' };
  const meta = getOrderPartialMeta(order);
  if (meta.isDelivered || meta.isTerminal) {
    if (meta.trips.length > 0) {
      const paidPart = meta.amountPaid > 0 ? ` and ₹${fmtInrPlain(meta.amountPaid)} was already paid` : '';
      return {
        allowed: false,
        reason: `Completed order with prior part delivery (${meta.trips.length} trip${meta.trips.length === 1 ? '' : 's'}${paidPart}).`,
        amountPaid: meta.amountPaid,
        deliveredCount: meta.deliveredCount,
        isFullyDelivered: true,
      };
    }
    return {
      allowed: false,
      reason: 'Delivered orders cannot be cancelled.',
      amountPaid: meta.amountPaid,
      deliveredCount: meta.deliveredCount,
      isFullyDelivered: true,
    };
  }
  const hasDeliveredBags = meta.trips.length > 0 || meta.deliveredCount > 0;
  const hasPartPayment = meta.hadPartialDeliveries && meta.amountPaid > 0;
  if (hasDeliveredBags || hasPartPayment) {
    const paidPart = meta.amountPaid > 0 ? ` and ₹${fmtInrPlain(meta.amountPaid)} was already paid` : '';
    const bagPart = meta.deliveredCount > 0 ? `${meta.deliveredCount} bag${meta.deliveredCount === 1 ? '' : 's'} already delivered` : 'a part delivery was already completed';
    return {
      allowed: false,
      reason: `Cannot cancel or delete after a part delivery (${bagPart}${paidPart}). Refund rules must be agreed by the team first; edit or settle the remaining bags instead.`,
      amountPaid: meta.amountPaid,
      deliveredCount: meta.deliveredCount,
    };
  }
  return { allowed: true, reason: '' };
}

export function previewEditedTotalDue(order, newTotal, verification = null) {
  const meta = getOrderPartialMeta(order, { verification });
  const alreadyPaid = meta.hadPartialDeliveries
    ? round2(Math.max(meta.amountPaid, meta.tripsPaidSum))
    : round2(meta.amountPaid > 0 && !meta.isFullyPaid ? meta.amountPaid : 0);
  const cleanNew = round2(Math.max(0, money(newTotal)));
  const newDue = round2(Math.max(0, cleanNew - alreadyPaid));
  const overpaidBy = round2(Math.max(0, alreadyPaid - cleanNew));
  return {
    alreadyPaid,
    newTotal: cleanNew,
    newDue,
    overpaidBy,
    needsRefund: alreadyPaid > cleanNew,
    hasPartialPayment: alreadyPaid > 0 || meta.hadPartialDeliveries,
  };
}

/**
 * Merges a rider's `partialHistory` map (written by riderPartialDelivery on
 * `riders/{uid}`) with any matching `partialDeliveries[]` entries on loaded
 * orders, deduplicated so no trip is double-counted.
 */
export function collectRiderPartialTrips(riderDoc, orders = [], { dateFrom = null, dateTo = null } = {}) {
  const riderId = String(riderDoc?.id || riderDoc?.uid || riderDoc?.riderId || '').trim();
  const seen = new Set();
  const trips = [];
  const inRange = (day) => (!dateFrom || (day && day >= dateFrom)) && (!dateTo || (day && day <= dateTo));

  const addTrip = (entry) => {
    const dayIst = entry.dayIst || msToIstDaySafe(entry.atMs);
    if (!inRange(dayIst)) return;
    const bagSig = [...(entry.bagIds || [])].map(cleanBagId).filter(Boolean).sort().join(',');
    const dedupeKey = entry.tripIndex !== null && entry.tripIndex !== undefined
      ? `${entry.orderId}__idx_${entry.tripIndex}`
      : `${entry.orderId}__${dayIst}__${bagSig}`;
    const altKey = `${entry.orderId}__${dayIst}__${bagSig}`;
    if (seen.has(dedupeKey) || (bagSig && seen.has(altKey))) return;
    seen.add(dedupeKey);
    if (bagSig) seen.add(altKey);
    trips.push({ ...entry, dayIst });
  };

  // 1. Authoritative order.partialDeliveries[] matching this rider
  for (const o of orders || []) {
    if (!o) continue;
    const oid = String(o.id || o.orderId || '').trim();
    if (!oid) continue;
    const orderTrips = normalizePartialTrips(o);
    for (const t of orderTrips) {
      if (riderId && t.riderId && t.riderId !== riderId) continue;
      if (!riderId || !t.riderId) continue;
      addTrip({
        orderId: oid,
        globalOrderNumber: o.globalOrderNumber ?? null,
        userName: String(o.userName || o.customerName || o.customer || '').trim(),
        address: String(o.location?.userEnteredAddress || o.location?.address || o.address || '').trim(),
        area: String(o.area || '').trim(),
        atMs: t.atMs,
        dayIst: t.dayIst,
        bagIds: t.bagIds,
        remaining: t.remaining,
        reasonText: t.reasonText,
        amountPaid: t.amountPaid,
        amountLeft: t.amountLeft,
        totalCost: canonicalOrderTotal(o),
        tripIndex: t.index,
        source: 'order',
      });
    }
  }

  // 2. Rider's own 30-day partialHistory snapshot (covers orders since reassigned to another rider)
  const hist = riderDoc?.partialHistory;
  if (hist && typeof hist === 'object') {
    for (const [key, val] of Object.entries(hist)) {
      if (!val || typeof val !== 'object') continue;
      const oid = String(val.orderId || String(key).split('__')[0] || '').trim();
      if (!oid) continue;
      const idxMatch = String(key).match(/__(\d+)$/);
      const tripIndex = idxMatch ? Number(idxMatch[1]) : null;
      const atMs = tsToMsSafe(val.at);
      const bagIds = Array.isArray(val.bags)
        ? val.bags.map((b) => (typeof b === 'object' && b ? cleanBagId(b.bagId ?? b.id) : cleanBagId(b))).filter(Boolean)
        : [];
      addTrip({
        orderId: oid,
        globalOrderNumber: val.globalOrderNumber ?? null,
        userName: String(val.userName || '').trim(),
        address: String(val.address || '').trim(),
        area: String(val.area || '').trim(),
        atMs,
        dayIst: msToIstDaySafe(atMs),
        bagIds,
        remaining: Math.max(0, Math.round(money(val.remaining))),
        reasonText: String(val.reasonText || '').trim(),
        amountPaid: round2(Math.max(0, money(val.amountPaid))),
        amountLeft: round2(Math.max(0, money(val.amountLeft))),
        totalCost: round2(Math.max(0, money(val.totalCost))),
        tripIndex,
        source: 'partialHistory',
      });
    }
  }

  trips.sort((a, b) => (b.atMs || 0) - (a.atMs || 0));
  const totalCollected = round2(trips.reduce((s, t) => s + money(t.amountPaid), 0));
  return {
    trips,
    totalTrips: trips.length,
    totalCollected,
  };
}
