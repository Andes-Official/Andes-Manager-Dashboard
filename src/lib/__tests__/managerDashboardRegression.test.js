import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOrderDelay,
  evaluateStaleRackBag,
  resolveOrderPhase,
  summarizeLiveDelays,
} from '../delayClassification.js';
import {
  classifyOrderForDispatch,
  filterDispatchItems,
  formatDispatchSchedule,
  summarizeDispatch,
} from '../dispatchTracker.js';
import {
  b2cTotals,
  buildB2cRow,
  buildOrderActivityTimeline,
  calculateB2cPrice,
  classifyPipelineStage,
  cleanServiceName,
  computeCanonicalOrderBill,
  formatCompactStage,
  formatPieces,
  formatRescheduleCurrentSlot,
  getCollectedPaymentRows,
  getPaymentInfo,
  groupOf,
  hasVerifiedOnlinePayment,
  isConfirmedUnpaidDue,
  isHostel99Client,
  isPaymentCollected,
  isPureStoreWalkIn,
  isRevenueEligibleOrder,
  isRowInDateRange,
  isTestOrderLike,
  isWalkInOrder,
  partitionRangeOrders,
  paymentCollectedDayOf,
  receiptTotals,
  resolveCancellationAttribution,
  riderLines,
  stageOf,
  sumKg,
} from '../orders.js';
import { canonicalOrderTotal } from '../partialDelivery.js';
import { normalizeVoiceSearchText } from '../voiceSearch.js';
import {
  fmtInr,
  mergeDeletionReports,
  normalizeDeletionCategory,
} from '../deletionReports.js';
import { normalizeAreaKey, resolveActivatedArea } from '../puneAreas.js';
import { formatHhmm24, formatIstTime24h } from '../timeFormat.js';
import {
  _resetOverlayStackForTest,
  getOverlayCount,
  registerOverlay,
  setScreenLockedFlag,
} from '../overlayStack.js';
import { downloadCsvFile } from '../reportExport.js';

const NOW_MS = Date.parse('2026-12-29T19:30:00+05:30');
const TODAY = '2026-12-29';
const TOMORROW = '2026-12-30';

// Helper to build a mapped row cleanly from raw order + optional verification doc
function rowOf(order, ver = undefined) {
  return buildB2cRow(order, ver, {}, TODAY);
}

// ---------------------------------------------------------------------------
// BUG 1: Walk-in orders NEVER enter Delivery Delayed / Ops Delays; dedicated tab
// ---------------------------------------------------------------------------
const WALKIN_VARIANTS = [
  ['Maruti walk-in (isWalkIn, Ready for Delivery, store addr)', {
    id: 'ord_maruti', userName: 'Maruti', isWalkIn: true, status: 'Ready for Delivery',
    pickupDate: '2026-12-25', dropDate: '2026-12-27', address: 'Store Walk-In',
  }],
  ['Nandu walk-in (walkin_ id prefix, home address, Out for Delivery)', {
    id: 'walkin_nandu_1', userName: 'Nandu Sir', status: 'Out for Delivery',
    pickupDate: '2026-12-24', dropDate: '2026-12-26', address: 'Flat 12, Kothrud, Pune',
  }],
  ['walkIn boolean true + Washing overdue', {
    id: 'ord_wi_bool', userName: 'Amit', walkIn: true, status: 'Washing',
    pickupDate: '2026-12-24', dropDate: '2026-12-26',
  }],
  ['leadSource walk_in + pending overdue', {
    id: 'ord_wi_lead', userName: 'Suresh', leadSource: 'walk_in', status: 'pending',
    pickupDate: '2026-12-24', dropDate: '2026-12-26',
  }],
  ['orderSource walk-in + Ready for Delivery overdue', {
    id: 'ord_wi_os', userName: 'Priya', orderSource: 'walk-in', status: 'Ready for Delivery',
    pickupDate: '2026-12-25', dropDate: '2026-12-27',
  }],
  ['orderChannel store_walk_in + address present', {
    id: 'ord_wi_ch', userName: 'Rohan', orderChannel: 'store_walk_in', status: 'Ready for Delivery',
    pickupDate: '2026-12-25', dropDate: '2026-12-27', address: 'Baner Road, Pune',
  }],
  ['source walkin + deliverySelected false', {
    id: 'ord_wi_src', userName: 'Meera', source: 'walkin', deliverySelected: false,
    status: 'Ready for Delivery', pickupDate: '2026-12-25', dropDate: '2026-12-27',
  }],
  ['isStorePickup true without isWalkIn flag', {
    id: 'ord_wi_sp', userName: 'Kiran', isStorePickup: true, status: 'Ready for Delivery',
    pickupDate: '2026-12-25', dropDate: '2026-12-27', address: 'Warje, Pune',
  }],
];

for (const [label, order] of WALKIN_VARIANTS) {
  test(`Bug 1: ${label} never enters ops/delivery delayed`, () => {
    assert.equal(isWalkInOrder(order), true);

    const delay = classifyOrderDelay(order, { referenceDay: TODAY, nowMs: NOW_MS });
    assert.equal(delay.isWalkIn, true);
    assert.equal(delay.isDelayed, false);
    assert.equal(delay.isOperationalDelay, false);
    assert.equal(delay.category, 'walk_in');
    assert.notEqual(delay.category, 'delivery_delay');
    assert.notEqual(delay.category, 'pickup_delay');
    assert.notEqual(delay.category, 'processing_delay');

    const disp = classifyOrderForDispatch(order, { referenceDay: TODAY, nowMs: NOW_MS });
    assert.notEqual(disp.deliveryBucket, 'delivery_delayed');
    assert.notEqual(disp.deliveryBucket, 'delivery_in_store_delayed');
    assert.notEqual(disp.pickupBucket, 'pickup_delayed');
  });
}

test('Bug 1: summarizeLiveDelays puts walk-ins into walkInList and never opsDelayedList', () => {
  const walkIns = WALKIN_VARIANTS.map(([, o]) => o);
  const regularDelayedDelivery = {
    id: 'ord_reg_del', userName: 'Asha Rao', status: 'Ready for Delivery',
    pickupDate: '2026-12-26', dropDate: '2026-12-27', address: 'Karve Nagar, Pune',
  };
  const summary = summarizeLiveDelays([...walkIns, regularDelayedDelivery], {
    referenceDay: TODAY,
    nowMs: NOW_MS,
  });
  assert.equal(summary.counts.delivery, 1);
  assert.equal(summary.counts.opsTotal, 1);
  assert.equal(summary.opsDelayedList.length, 1);
  assert.equal(summary.opsDelayedList[0].order.id, 'ord_reg_del');
  assert.equal(summary.counts.walkIn, walkIns.length);
  assert.equal(summary.walkInList.length, walkIns.length);
});

test('Bug 1: unassigned walk-in with home address routes to Store Walk-Ins in dispatchTracker', () => {
  const maruti = {
    id: 'walkin_maruti_addr', userName: 'Maruti', isWalkIn: true, status: 'Ready for Delivery',
    pickupDate: '2026-12-25', dropDate: '2026-12-27', address: 'Flat 9, Kothrud, Pune',
  };
  const classified = [classifyOrderForDispatch(maruti, { referenceDay: TODAY, nowMs: NOW_MS })];
  assert.equal(classified[0].walkInBucket, 'walkin_ready');
  const sum = summarizeDispatch(classified);
  assert.equal(sum.counts.deliveryDelayed, 0);
  assert.equal(sum.counts.walkInReady, 1);
  assert.equal(filterDispatchItems(sum.baseFiltered, { bucket: 'store_walkins' }).length, 1);
  assert.equal(filterDispatchItems(sum.baseFiltered, { bucket: 'delivery_delayed' }).length, 0);
});

test('Bug 1: partitionRangeOrders isolates walk-in rows from rider rows', () => {
  const walkIn = rowOf({ id: 'walkin_1', userName: 'Maruti', isWalkIn: true, status: 'reached laundry facility', pickupDate: TODAY });
  const rider = rowOf({ id: 'reg_1', userName: 'Asha', status: 'pending', pickupDate: TODAY });
  const part = partitionRangeOrders([walkIn, rider], { from: TODAY, to: TODAY });
  assert.equal(part.walkInRows.length, 1);
  assert.equal(part.walkInActiveCount, 1);
  assert.equal(part.riderRows.length, 1);
  assert.equal(part.pipelineCounts.placed, 1);
});

// ---------------------------------------------------------------------------
// BUG 2: Customer Hold renamed to Customer Delayed across all sub-reasons
// ---------------------------------------------------------------------------
for (const [label, order, bags = []] of [
  ['rescheduled holdReason', { id: 'h1', status: 'Ready for Delivery', dropDate: '2026-12-27', holdReason: 'rescheduled' }],
  ['not_at_location', { id: 'h2', status: 'Ready for Delivery', dropDate: '2026-12-27', holdReason: 'not_at_location' }],
  ['no_contact', { id: 'h3', status: 'Ready for Delivery', dropDate: '2026-12-27', holdReason: 'no_contact' }],
  ['customer_denied', { id: 'h4', status: 'Out for Delivery', dropDate: '2026-12-27', customerDenied: true }],
  ['rider_denied', { id: 'h5', status: 'Out for Delivery', dropDate: '2026-12-27', riderDenied: true }],
  ['rewash', { id: 'h6', status: 'Washing', dropDate: '2026-12-27', isRewash: true }],
  ['zoneStatus rescheduled_return', { id: 'h7', status: 'Ready for Delivery', dropDate: '2026-12-27', zoneStatus: 'rescheduled_return' }],
  ['bag_stage rescheduled_return', { id: 'h8', status: 'Ready for Delivery', dropDate: '2026-12-27' }, [{ bag_stage: 'rescheduled_return' }]],
]) {
  test(`Bug 2: ${label} reports "Customer Delayed"`, () => {
    const info = classifyOrderDelay(order, { bags, referenceDay: TODAY, nowMs: NOW_MS });
    assert.equal(info.isCustomerHold, true);
    assert.equal(info.isCustomerDelayed, true);
    assert.equal(info.isOperationalDelay, false);
    assert.equal(info.categoryLabel, 'Customer Delayed');
    assert.ok(info.delayText.startsWith('Customer Delayed'), `got ${info.delayText}`);
  });
}

// ---------------------------------------------------------------------------
// BUG 3: Overview vs Delays & Issues exact live count parity
// ---------------------------------------------------------------------------
test('Bug 3: resolveOrderPhase and summarizeLiveDelays block stale terminal/cancelled/test orders', () => {
  assert.equal(resolveOrderPhase({ status: 'Ready for Delivery', zoneStatus: 'delivered' }), 'terminal');
  assert.equal(resolveOrderPhase({ status: 'Out for Delivery', isDelivered: true }), 'terminal');
  assert.equal(resolveOrderPhase({ status: 'pending', zoneStatus: 'cancelled' }), 'terminal');

  const orders = [
    // Real customer delayed (1 only!)
    { id: 'real_cust_delay', userName: 'Vikram', status: 'Ready for Delivery', dropDate: '2026-12-27', customerDenied: true },
    // Stale delivered hold that previously caused "Overview 2 vs Tab 1"
    { id: 'stale_deliv_hold', userName: 'Old Cust', status: 'Ready for Delivery', zoneStatus: 'delivered', customerDenied: true, dropDate: '2026-12-20' },
    // isDelivered true with stale hold
    { id: 'flag_deliv_hold', userName: 'Done Cust', status: 'Out for Delivery', isDelivered: true, holdReason: 'rescheduled', dropDate: '2026-12-22' },
    // Cancelled via zoneStatus
    { id: 'canc_zone', userName: 'Canc Cust', status: 'pending', zoneStatus: 'cancelled', pickupDate: '2026-12-21' },
    // Deleted order
    { id: 'del_ord', userName: 'Gone Cust', status: 'pending', deleted: true, pickupDate: '2026-12-21' },
    // Test order
    { id: 'test_ord', userName: 'Test User', status: 'pending', pickupDate: '2026-12-21', customerDenied: true },
    // Real overdue pickup / processing / delivery / walk-in
    { id: 'real_pickup', userName: 'P Cust', status: 'pending', pickupDate: '2026-12-27' },
    { id: 'real_proc', userName: 'Pr Cust', status: 'Washing', pickupDate: '2026-12-26', dropDate: '2026-12-27' },
    { id: 'real_del', userName: 'D Cust', status: 'Ready for Delivery', dropDate: '2026-12-27' },
    { id: 'real_wi', userName: 'Nandu', isWalkIn: true, status: 'Ready for Delivery', dropDate: '2026-12-26' },
  ];

  const summary = summarizeLiveDelays(orders, { referenceDay: TODAY, nowMs: NOW_MS });
  assert.equal(summary.counts.customer, 1);
  assert.equal(summary.customerDelayedList.length, 1);
  assert.equal(summary.customerDelayedList[0].order.id, 'real_cust_delay');
  assert.equal(summary.counts.pickup, 1);
  assert.equal(summary.counts.processing, 1);
  assert.equal(summary.counts.delivery, 1);
  assert.equal(summary.counts.opsTotal, 3);
  assert.equal(summary.opsDelayedList.length, 3);
  assert.equal(summary.counts.walkIn, 1);
  assert.equal(summary.walkInList.length, 1);
});

// ---------------------------------------------------------------------------
// BUG 4: Overview Shift Pipeline <-> Orders stage parity
// ---------------------------------------------------------------------------
test('Bug 4: confirmed and pickup-partner-on-the-way stay in placed in BOTH classifyPipelineStage & stageOf', () => {
  for (const status of ['pending', 'confirmed', 'pickup partner on the way', 'out for pickup', 'assigned', 'placed']) {
    const r = rowOf({ id: `p_${status}`, userName: 'Asha', status, pickupDate: TODAY });
    assert.equal(classifyPipelineStage(r), 'placed', status);
    assert.equal(stageOf(r), 'placed', status);
  }
});

test('Bug 4: Overview pipelineCounts, Orders stageCounts, and receiptTotals match 1-to-1 including subscriptions', () => {
  const rows = [
    rowOf({ id: 'o1', userName: 'A1', status: 'pending', pickupDate: TODAY }),
    rowOf({ id: 'o2', userName: 'A2', status: 'confirmed', pickupDate: TODAY }),
    rowOf({ id: 'o3', userName: 'A3', status: 'pickup partner on the way', pickupDate: TODAY, usesSubscription: true }),
    rowOf({ id: 'o4', userName: 'A4', status: 'order picked up', pickupDate: TODAY }),
    rowOf({ id: 'o5', userName: 'A5', status: 'order picked up', pickupDate: TODAY }, { storeReceipt: { bags: 1 } }),
    rowOf({ id: 'o6', userName: 'A6', status: 'washing', pickupDate: TODAY }),
    rowOf({ id: 'o7', userName: 'A7', status: 'ready for delivery', pickupDate: TODAY }),
    rowOf({ id: 'o8', userName: 'A8', status: 'out for delivery', pickupDate: TODAY }),
    rowOf({ id: 'o9', userName: 'A9', status: 'delivered', pickupDate: '2026-12-27', dropDate: TODAY, deliveredAt: '2026-12-29T10:00:00+05:30' }),
    rowOf({ id: 'o10', userName: 'A10', status: 'cancelled', pickupDate: TODAY }),
    rowOf({ id: 'o11', userName: 'Maruti', isWalkIn: true, status: 'washing', pickupDate: TODAY }),
    rowOf({ id: 'o12', userName: 'Test QA', isTestOrder: true, status: 'pending', pickupDate: TODAY }),
    rowOf({ id: 'o13', userName: 'RW', isRewash: true, status: 'pending', pickupDate: TODAY }),
  ];

  const part = partitionRangeOrders(rows, { from: TODAY, to: TODAY });
  const rec = receiptTotals(rows, { from: TODAY, to: TODAY });

  assert.equal(part.pipelineCounts.placed, 3);
  assert.equal(part.stageCounts.placed, 3);
  assert.equal(part.pipelineCounts.picked_up, 1);
  assert.equal(part.pipelineCounts.at_store, 2);
  assert.equal(part.pipelineCounts.ready, 1);
  assert.equal(part.pipelineCounts.out_for_delivery, 1);
  assert.equal(
    part.pipelineCounts.picked_up + part.pipelineCounts.at_store + part.pipelineCounts.ready + part.pipelineCounts.out_for_delivery,
    part.stageCounts.pickedup,
  );
  assert.equal(part.stageCounts.pickedup, 5);
  assert.equal(part.pipelineCounts.delivered, 1);
  assert.equal(part.stageCounts.delivered, 1);
  assert.equal(rec.delivered, 1);
  assert.equal(part.walkInActiveCount, 1);
  assert.equal(part.subActiveCount, 1);
});

// ---------------------------------------------------------------------------
// BUG 5: Payments Collected financial truth & click-through parity
// ---------------------------------------------------------------------------
test('Bug 5: isPaymentCollected and receiptTotals exclude pending, unweighed, cancelled, test, and past-day payments', () => {
  const mkPaidRow = (id, overrides = {}) => rowOf({
    id,
    userName: overrides.userName || 'Customer',
    status: overrides.status || 'pending',
    pickupDate: overrides.pickupDate || TODAY,
    dropDate: overrides.dropDate || TOMORROW,
    totalCost: overrides.totalCost ?? 200,
    paymentStatus: overrides.paymentStatus || 'pending',
    paymentMethod: overrides.paymentMethod || 'UPI',
    ...overrides,
  });

  const rows = [
    // Pending unweighed order (₹30 delivery fee placeholder) -> NOT collected, NOT due
    mkPaidRow('p_unweighed_pending', {
      status: 'pending', totalCost: 30, deliveryFee: 30,
      services: [{ service: 'Wash & Iron', quantity: 1, weight: 0 }],
      breakdown: { weightPending: true, perKg: { subtotal: 0 }, perPiece: { subtotal: 0 } },
    }),
    // Pending unweighed order accidentally stamped completed without paymentId/verification -> NOT collected!
    mkPaidRow('p_unweighed_fake_paid', {
      status: 'pending', totalCost: 30, deliveryFee: 30, paymentStatus: 'completed',
      services: [{ service: 'Wash & Iron', quantity: 1, weight: 0 }],
      breakdown: { weightPending: true, perKg: { subtotal: 0 }, perPiece: { subtotal: 0 } },
    }),
    // Pending piece order, unpaid (can still cancel) -> NOT collected, NOT due
    mkPaidRow('p_piece_unpaid', { status: 'pending', totalCost: 199, services: [{ service: 'Sports Shoes', quantity: 1, rate: 199 }] }),
    // Pending piece order, genuinely verified prepaid online -> COLLECTED (UPI)!
    mkPaidRow('p_piece_prepaid_verified', {
      status: 'pending', totalCost: 199, paymentStatus: 'completed',
      paymentVerifiedByServer: true, paymentId: 'zoho_123',
      services: [{ service: 'Sports Shoes', quantity: 1, rate: 199 }],
    }),
    // Delivered order paid via UPI today (₹444) -> COLLECTED (UPI)!
    mkPaidRow('p_deliv_upi', {
      status: 'delivered', totalCost: 444, paymentStatus: 'completed', paymentMethod: 'UPI',
      deliveredAt: '2026-12-29T12:00:00+05:30',
    }),
    // Walk-in weighed order paid cash today (₹30) -> COLLECTED (Cash)!
    mkPaidRow('p_wi_cash', {
      id: 'walkin_cash_1', isWalkIn: true, status: 'reached laundry facility',
      totalCost: 30, clothesWeightKg: 1.5, paymentStatus: 'completed', paymentMethod: 'cash',
      services: [{ service: 'Wash & Fold', weight: 1.5 }],
    }),
    // Delivered & paid 2 days ago (dropDay happens to be today) -> NOT collected today!
    mkPaidRow('p_old_paid', {
      status: 'delivered', totalCost: 600, paymentStatus: 'completed',
      dropDate: TODAY, deliveredAt: '2026-12-27T11:00:00+05:30',
    }),
    // Cancelled order marked paid -> NOT collected!
    mkPaidRow('p_canc_paid', { status: 'cancelled', totalCost: 500, paymentStatus: 'completed' }),
    // Test order marked paid -> NOT collected!
    mkPaidRow('p_test_paid', { userName: 'Test Order', status: 'delivered', totalCost: 700, paymentStatus: 'completed', deliveredAt: '2026-12-29T12:00:00+05:30' }),
    // Subscription ₹0 plan-covered delivered -> NOT collected!
    mkPaidRow('p_sub_zero', { status: 'delivered', totalCost: 0, paymentStatus: 'completed', usesSubscription: true, deliveredAt: '2026-12-29T12:00:00+05:30' }),
    // Weighed, in-store (still washing), unpaid ₹250 -> NOT collected, NOT due until ready/out/delivered
    mkPaidRow('p_weighed_due', {
      status: 'washing', totalCost: 250, clothesWeightKg: 3, paymentStatus: 'pending',
      services: [{ service: 'Wash & Fold', weight: 3 }],
    }),
    // Ready for delivery, genuinely unpaid ₹250 -> NOT collected, YES due!
    mkPaidRow('p_ready_due', {
      status: 'ready for delivery', totalCost: 250, clothesWeightKg: 3, paymentStatus: 'pending',
      services: [{ service: 'Wash & Fold', weight: 3 }],
    }),
  ];

  const collectedRows = getCollectedPaymentRows(rows, { from: TODAY, to: TODAY });
  const collectedIds = collectedRows.map((r) => r.id).sort();
  assert.deepEqual(collectedIds, ['p_deliv_upi', 'p_piece_prepaid_verified', 'walkin_cash_1']);

  const rec = receiptTotals(rows, { from: TODAY, to: TODAY });
  assert.equal(rec.collectedCount, 3);
  assert.equal(rec.collectedUpi, 199 + 444 + 30);
  assert.equal(rec.collectedCash, 0);
  assert.equal(rec.collected, 199 + 444 + 30);
  assert.equal(rec.collected, collectedRows.reduce((s, r) => s + r.payment.amount, 0));
  assert.equal(rec.dueCount, 1);
  assert.equal(rec.due, 250);
  assert.equal(isPaymentCollected(rows[0]), false);
  assert.equal(isConfirmedUnpaidDue(rows[0]), false);
  assert.equal(isConfirmedUnpaidDue(rows[2]), false);
  assert.equal(isConfirmedUnpaidDue(rows[10]), false);
  assert.equal(isConfirmedUnpaidDue(rows[11]), true);
});

// ---------------------------------------------------------------------------
// BUG 6: Tomorrow & cross-date filter accuracy
// ---------------------------------------------------------------------------
test('Bug 6: Tomorrow filter only includes orders scheduled for Tomorrow, zero 28th/29th leakage', () => {
  const rows = [
    // 28th pickup, 30th drop (pending)
    rowOf({ id: 'd28_p', userName: 'U1', status: 'pending', pickupDate: '2026-12-28', dropDate: TOMORROW }),
    // 28th pickup, 30th drop (picked up)
    rowOf({ id: 'd28_pk', userName: 'U2', status: 'order picked up', pickupDate: '2026-12-28', dropDate: TOMORROW }),
    // 28th pickup, 30th drop (already delivered on 29th!)
    rowOf({ id: 'd28_del', userName: 'U3', status: 'delivered', pickupDate: '2026-12-28', dropDate: TOMORROW, deliveredAt: '2026-12-29T14:00:00+05:30' }),
    // 29th pickup, 30th drop (pending)
    rowOf({ id: 'd29_p', userName: 'U4', status: 'pending', pickupDate: TODAY, dropDate: TOMORROW }),
    // 29th pickup, 30th drop (at store)
    rowOf({ id: 'd29_st', userName: 'U5', status: 'washing', pickupDate: TODAY, dropDate: TOMORROW }),
    // 29th pickup, 30th drop (delivered 29th)
    rowOf({ id: 'd29_del', userName: 'U6', status: 'delivered', pickupDate: TODAY, dropDate: TOMORROW, deliveredAt: '2026-12-29T17:00:00+05:30' }),
    // 30th pickup (2 regular + 1 subscription)
    rowOf({ id: 'd30_r1', userName: 'T1', status: 'pending', pickupDate: TOMORROW, dropDate: '2027-01-01' }),
    rowOf({ id: 'd30_r2', userName: 'T2', status: 'pending', pickupDate: TOMORROW, dropDate: '2027-01-01' }),
    rowOf({ id: 'd30_sub', userName: 'T3', status: 'pending', pickupDate: TOMORROW, dropDate: '2027-01-01', usesSubscription: true }),
    // Old overdue 25th order
    rowOf({ id: 'd25_old', userName: 'Old', status: 'pending', pickupDate: '2026-12-25', dropDate: '2026-12-27' }),
  ];

  // TOMORROW (2026-12-30)
  const tmwRange = { from: TOMORROW, to: TOMORROW };
  const tmw = partitionRangeOrders(rows, tmwRange);
  const tmwRec = receiptTotals(rows, tmwRange);

  assert.equal(tmw.pipelineCounts.placed, 3);
  assert.equal(tmw.stageCounts.placed, 3);
  assert.equal(tmw.pipelineCounts.picked_up, 0);
  assert.equal(tmw.pipelineCounts.at_store, 0);
  assert.equal(tmw.pipelineCounts.ready, 0);
  assert.equal(tmw.pipelineCounts.out_for_delivery, 0);
  assert.equal(tmw.stageCounts.pickedup, 0);
  assert.equal(tmw.pipelineCounts.delivered, 0);
  assert.equal(tmw.stageCounts.delivered, 0);
  assert.equal(tmwRec.delivered, 0);
  assert.equal(tmw.subActiveCount, 1);
  assert.ok(tmw.riderRows.every((r) => r.pickupDay === TOMORROW));

  // TODAY (2026-12-29)
  const todayRange = { from: TODAY, to: TODAY };
  const td = partitionRangeOrders(rows, todayRange);
  const tdRec = receiptTotals(rows, todayRange);

  assert.equal(td.pipelineCounts.placed, 1);
  assert.equal(td.stageCounts.placed, 1);
  assert.equal(td.riderRows.some((r) => r.id === 'd25_old'), false);
  assert.equal(td.pipelineCounts.delivered, 2);
  assert.equal(td.stageCounts.delivered, 2);
  assert.equal(tdRec.delivered, 2);
  assert.equal(isRowInDateRange(rows[2], todayRange), true);
  assert.equal(isRowInDateRange(rows[2], tmwRange), false);
});

// ---------------------------------------------------------------------------
// REGRESSION: Redesign canonical helpers (revenue, bill, labels, groups, delays, deletion dedupe, schedule)
// ---------------------------------------------------------------------------
test('Revenue eligibility strictly includes non-cancelled, non-rewash, non-test, non-sub ready/out/delivered orders', () => {
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r1', status: 'Ready for Delivery', totalCost: 300 })), true);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r2', status: 'Out for Delivery', totalCost: 300 })), true);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r3', status: 'Delivered', totalCost: 300 })), true);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r4', status: 'Placed', totalCost: 300 })), false);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r5', status: 'Washing', totalCost: 300 })), false);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r6', status: 'Cancelled', totalCost: 300 })), false);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r7', status: 'Delivered', totalCost: 300, isRewash: true })), false);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r8', status: 'Delivered', totalCost: 300, userName: 'Test User' })), false);
  assert.equal(isRevenueEligibleOrder(rowOf({ id: 'r9', status: 'Delivered', totalCost: 0, usesSubscription: true })), false);
});

test('computeCanonicalOrderBill computes canonical totals while payment.methodLabel defaults to UPI with Cash fallback', () => {
  const upiRow = rowOf({
    id: 'bill_upi', status: 'Ready for Delivery', totalCost: 199, deliveryFee: 0,
    paymentStatus: 'pending', paymentMethod: 'COD',
    services: [{ service: 'Sports Shoes', quantity: 1, rate: 199 }],
  });
  const upiBill = computeCanonicalOrderBill(upiRow);
  assert.equal(upiRow.payment.methodLabel, 'UPI');
  assert.equal(upiBill.total, 199);
  assert.equal(upiBill.due, 199);

  const cashRow = rowOf({
    id: 'bill_cash', status: 'Delivered', totalCost: 120, deliveryFee: 0,
    paymentStatus: 'completed', paymentMethod: 'cash',
    services: [{ service: 'Wash & Fold', weight: 2, rate: 60 }],
  });
  const cashBill = computeCanonicalOrderBill(cashRow);
  assert.equal(cashRow.payment.methodLabel, 'UPI');
  assert.equal(cashBill.isPaid, true);
  assert.equal(cashBill.paid, 120);
  assert.equal(cashBill.due, 0);
});

test('formatPieces, cleanServiceName, and groupOf handle shoes & household cleanly', () => {
  assert.equal(formatPieces(0), '0 pcs');
  assert.equal(formatPieces(1), '1 pc');
  assert.equal(formatPieces(5), '5 pcs');
  assert.equal(cleanServiceName('Dry_Clean_Shirt'), 'Dry Clean Shirt');
  assert.equal(groupOf('Sports Shoes'), 'shoes');
  assert.equal(groupOf('Bed Sheet'), 'household');
});

test('classifyOrderDelay priorityTier distinguishes P0 stuck, P1, and P2 delays', () => {
  const p2 = classifyOrderDelay(
    { status: 'Placed', pickupDate: '2026-12-28', slaDeadline: '2026-12-29T10:00:00+05:30' },
    { bags: [], referenceDay: TODAY, nowMs: NOW_MS },
  );
  const p1 = classifyOrderDelay(
    { status: 'Washing', pickupDate: '2026-12-26', dropDate: '2026-12-27' },
    { bags: [], referenceDay: TODAY, nowMs: NOW_MS },
  );
  const p0 = classifyOrderDelay(
    { status: 'Washing', pickupDate: '2026-12-24', dropDate: '2026-12-25' },
    { bags: [], referenceDay: TODAY, nowMs: NOW_MS },
  );
  assert.equal(p2.priorityTier, 'P2');
  assert.equal(p1.priorityTier, 'P1');
  assert.equal(p1.isStuck, false);
  assert.equal(p0.priorityTier, 'P0');
  assert.equal(p0.isStuck, true);
});

test('mergeDeletionReports normalizes aliases and deduplicates rapid cloud/local duplicates', () => {
  assert.equal(normalizeDeletionCategory('order_deleted'), normalizeDeletionCategory('order_delete'));
  const cloud = [
    { id: 'c1', category: 'order_delete', recordIds: ['ord_1'], createdAtMs: 1700000000000, actionLabel: 'Deleted #3701' },
  ];
  const local = [
    { id: 'l1', category: 'order_deleted', recordIds: ['ord_1'], createdAtMs: 1700000002000, actionLabel: 'Deleted #3701' },
    { id: 'l2', category: 'b2b_delete', recordIds: ['b2b_9'], createdAtMs: 1700000010000, actionLabel: 'Deleted batch' },
  ];
  const merged = mergeDeletionReports(cloud, local);
  assert.equal(merged.length, 2);
});

test('formatDispatchSchedule avoids duplicate day strings inside slot labels', () => {
  const formatted = formatDispatchSchedule('2026-12-29', 'Tue, 29 Dec · 18:00 - 22:00');
  assert.equal(formatted.includes('Tue, 29 Dec · Tue, 29 Dec'), false);
  assert.equal(formatted.includes('18:00 - 22:00'), true);
});

test('formatCompactStage shortens verbose stage names cleanly', () => {
  assert.equal(formatCompactStage('Pickup Partner On The Way'), 'Pickup · On way');
  assert.equal(formatCompactStage('Reached Laundry Facility'), 'At Store');
  assert.equal(formatCompactStage('Ready for Delivery'), 'Ready');
  assert.equal(formatCompactStage('Out for Delivery'), 'Out for Deliv.');
  assert.equal(formatCompactStage('delivered_at_next_door'), 'Delivered');
  assert.equal(formatCompactStage('cancelled'), 'Cancelled');
});

test('resolveCancellationAttribution distinguishes customer, manager, admin, rider, system, and unknown', () => {
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', cancelledBy: 'customer', cancellationReason: 'Changed mind' }).actorType,
    'customer',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', userId: 'u_9', cancelledBy: 'u_9' }).badgeLabel,
    'By Customer',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', cancelledBy: 'system', highDemandArea: { cancelled: true, title: 'High Demand' } }).badgeLabel,
    'By System',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', riderCancelledBy: 'r_1', riderCancelReason: 'Customer unreachable' }).badgeLabel,
    'By Rider',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', cancelledByRole: 'admin', cancelledByEmail: 'satya@andes.co.in', cancellationReason: 'Duplicate' }).badgeLabel,
    'By Admin',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled', cancelledByEmail: 'mgr@andes.co.in', cancellationReason: 'Slot full' }).badgeLabel,
    'By Manager',
  );
  assert.equal(
    resolveCancellationAttribution({ status: 'cancelled' }).actorType,
    'unknown',
  );
});

test('buildOrderActivityTimeline merges milestones, bag events, staff events, and cancellation attribution', () => {
  const row = rowOf(
    {
      id: 'ord_tl_1',
      userName: 'Asha',
      status: 'cancelled',
      createdAt: '2026-12-28T10:00:00+05:30',
      pickedUpAt: '2026-12-28T18:00:00+05:30',
      cancelledAt: '2026-12-29T09:00:00+05:30',
      cancelledByRole: 'manager',
      cancelledByEmail: 'mgr@andes.co.in',
      cancellationReason: 'Customer asked on call',
    },
    { history: [{ action: 'verify', by: 'mgr@andes.co.in', at: '2026-12-28T11:00:00+05:30' }] },
  );
  const events = buildOrderActivityTimeline(row, {
    bagEvents: [{ id: 'b1', event: 'slot_override_rack_full', bag_code: 'DN9S', previous_slot_id: 'A1', slot_id: 'C2', worker_name: 'Raju', timestamp: '2026-12-28T20:00:00+05:30' }],
    staffEvents: [{ id: 's1', action: 'edit_weight', details: '2kg -> 3.5kg', byName: 'Satya', byRole: 'admin', atMs: Date.parse('2026-12-28T21:00:00+05:30') }],
  });
  assert.ok(events.length >= 6);
  assert.equal(events[0].actorRole, 'Manager');
  assert.ok(events[0].title.includes('By Manager'));
  assert.ok(events.some((e) => e.title.includes('DN9S')));
  assert.ok(events.some((e) => e.actorRole === 'Admin' && e.actorLabel === 'Satya'));
});

test('normalizeVoiceSearchText normalizes spoken order numbers, hashes, phones, and areas', () => {
  assert.equal(normalizeVoiceSearchText('order number 3757.'), '3757');
  assert.equal(normalizeVoiceSearchText('Find order #3630!'), '3630');
  assert.equal(normalizeVoiceSearchText('search for order number 3757'), '3757');
  assert.equal(normalizeVoiceSearchText('hashtag #3630'), '3630');
  assert.equal(normalizeVoiceSearchText('hash 3776'), '3776');
  assert.equal(normalizeVoiceSearchText('plus 91 9822 110 011'), '+919822110011');
  assert.equal(normalizeVoiceSearchText('9,822,110,011'), '9822110011');
  assert.equal(normalizeVoiceSearchText('2026-12-29'), '2026-12-29');
  assert.equal(normalizeVoiceSearchText('10-20'), '10-20');
  assert.equal(normalizeVoiceSearchText('9 8 2 2 1 1 0 0 1 1'), '9822110011');
  assert.equal(normalizeVoiceSearchText('Kothrud.'), 'Kothrud');
});

test('Phase 6 regression: overlayStack LIFO Escape and screen lock guard', () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => listeners.get(ev)?.delete(fn),
  };
  try {
    _resetOverlayStackForTest();
    const calls = [];
    const u1 = registerOverlay(() => calls.push('drawer'));
    const u2 = registerOverlay(() => calls.push('sheet'));
    assert.equal(getOverlayCount(), 2);

    const dispatchEsc = () => {
      let stopped = false;
      const ev = {
        key: 'Escape',
        preventDefault: () => {},
        stopPropagation: () => { stopped = true; },
        stopImmediatePropagation: () => { stopped = true; },
      };
      for (const fn of [...(listeners.get('keydown') || [])]) {
        if (stopped) break;
        fn(ev);
      }
    };

    // Locked screen blocks Escape
    setScreenLockedFlag(true);
    dispatchEsc();
    assert.deepEqual(calls, []);

    // LIFO unwind: top sheet closes first, drawer second
    setScreenLockedFlag(false);
    dispatchEsc();
    assert.deepEqual(calls, ['sheet']);
    u2();
    dispatchEsc();
    assert.deepEqual(calls, ['sheet', 'drawer']);
    u1();
    assert.equal(getOverlayCount(), 0);
  } finally {
    _resetOverlayStackForTest();
    globalThis.window = prevWindow;
  }
});

test('Phase 6 regression: orders.js stages, payment proof, ₹0 manual bill, timeline null-safety & developer attribution', () => {
  assert.equal(formatCompactStage('ready for pickup'), 'Ready · Pickup');
  assert.equal(formatCompactStage('collected'), 'Collected');
  assert.equal(formatCompactStage('not cancelled'), 'Not Cancelled');
  assert.equal(formatCompactStage('pickup_partner_on_the_way'), 'Pickup · On way');
  assert.equal(formatCompactStage('pickup partner assigned'), 'Pickup · Assigned');

  // Unpaid zohoPaymentSessionId must NOT prove verified online payment
  const unpaidSessionRow = rowOf({ id: 'z1', status: 'delivered', zohoPaymentSessionId: 'sess_unpaid_123' });
  assert.equal(hasVerifiedOnlinePayment(unpaidSessionRow), false);

  // Explicit 0 pieces on kg lines preserved
  const kgRow = rowOf({
    id: 'kg0',
    status: 'washing',
    services: [{ name: 'Wash & Fold', weight: 3.5, quantity: 0, pieces: 0 }],
    perKgDetails: { 'Wash & Fold': { weight: 3.5, count: 0 } },
  });
  const wfLine = kgRow.lines.find((l) => l.group === 'wash_fold');
  assert.ok(wfLine);
  assert.equal(wfLine.qty, 0);

  // ₹0 manual override respected + discounts/tip/partial paid handled
  const zeroBillRow = rowOf(
    { id: 'b0', status: 'ready for delivery', totalCost: 0, manualAmountOverride: true, couponDiscount: 50, deliveryFee: 30 },
    { payment: { amount: 0, status: 'unpaid' } },
  );
  assert.equal(computeCanonicalOrderBill(zeroBillRow).total, 0);

  const partialRow = rowOf(
    { id: 'bp', status: 'ready for delivery', totalCost: 200, manualPaidAmount: 75, paymentStatus: 'pending' },
  );
  const partialBill = computeCanonicalOrderBill(partialRow);
  assert.equal(partialBill.paid, 75);
  assert.equal(partialBill.due, 125);

  // Developer cancellation attribution + rawStatus check
  const devCancel = resolveCancellationAttribution({ rawStatus: 'cancelled', cancelledByRole: 'developer', cancelledByEmail: 'dev@andes.co.in' });
  assert.equal(devCancel.isCancelled, true);
  assert.equal(devCancel.badgeLabel, 'By Dev');

  // Hostel 99 matcher rejects unrelated "99 Laundry"
  assert.equal(isHostel99Client('Hostel 99'), true);
  assert.equal(isHostel99Client('99 Laundry'), false);

  // Timeline tolerates null 2nd arg, reads payment.updatedAt, skips epoch-0 ghost event
  const tlRow = rowOf(
    { id: 'tl_null', userName: 'Asha', pickupDay: TODAY, paymentStatus: 'completed', paymentDoneOnDelivery: true, totalCost: 150 },
    { payment: { amount: 150, status: 'paid', updatedAt: '2026-12-29T12:00:00+05:30' } },
  );
  const tl = buildOrderActivityTimeline(tlRow, null);
  assert.ok(tl.some((e) => e.id === 'milestone_paid'));
  assert.ok(!tl.some((e) => e.id === 'milestone_created' && e.atMs === 0));
});

test('Phase 6 regression: delayClassification negations, walk-in stale-rack, dmy bounds & delivery bookedDueMs', () => {
  assert.equal(resolveOrderPhase({ status: 'not delivered' }), 'pickup');
  assert.equal(resolveOrderPhase({ status: 'failed to deliver' }), 'pickup');
  assert.equal(resolveOrderPhase({ status: 'not cancelled' }), 'pickup');

  // Walk-in with pickupSkip.at is NOT exempted from stale rack alert on G-J
  const staleRes = evaluateStaleRackBag(
    { slot_id: 'G11', bag_stage: 'ready_for_dispatch', slot_placed_at: Date.parse('2026-12-27T10:00:00+05:30') },
    { id: 'walkin_skip', isWalkIn: true, pickupSkip: { at: '2026-12-27T11:00:00+05:30', reason: 'not at home' } },
    NOW_MS,
  );
  assert.equal(staleRes.isStale, true);

  // Invalid US MM/DD/YYYY string rejected cleanly (no 2026-29-12)
  const badDate = classifyOrderDelay(
    { id: 'bad_dmy', status: 'pending', pickupDate: '12/29/2026' },
    { referenceDay: TODAY, nowMs: NOW_MS },
  );
  assert.notEqual(badDate.pickupDay, '2026-29-12');

  // Delivery order >48h old without explicit dropDate still flags overdue via bookedDueMs
  const oldReady = classifyOrderDelay(
    { id: 'old_rdy', status: 'ready for delivery', createdAt: '2026-12-25T10:00:00+05:30' },
    { referenceDay: TODAY, nowMs: NOW_MS },
  );
  assert.equal(oldReady.isDelayed, true);
  assert.equal(oldReady.category, 'delivery_delay');
});

test('Phase 6 regression: walkIn, puneAreas pincode boundary, deletionReports fmtInr, timeFormat h23 & reportExport', () => {
  // deliverySelected: true beats empty address
  assert.equal(isPureStoreWalkIn({ isWalkIn: true, deliverySelected: true, address: '' }), false);
  // +919999999999 caught as test order
  assert.equal(isTestOrderLike({ userName: 'Rahul', userMobile: '+919999999999' }), true);

  // Pincode boundary: order/phone containing 411038 does NOT falsely match Kothrud
  assert.equal(normalizeAreaKey('9841103899'), '9841103899');
  assert.equal(resolveActivatedArea({ text: 'Order 9841103899', allowStoreHqFallback: false }), null);
  assert.equal(normalizeAreaKey('Flat 4, Kothrud 411038'), 'kothrud');

  // fmtInr('') returns em-dash placeholder, never ₹0
  assert.equal(fmtInr(''), '—');
  assert.equal(fmtInr(0), '₹0');

  // Midnight IST uses 00:xx (never 24:xx) & formatHhmm24 clamps minutes
  const midnightIst = Date.parse('2026-12-29T00:05:00+05:30');
  assert.equal(formatIstTime24h(midnightIst), '00:05');
  assert.equal(formatHhmm24('09:99'), '09:59');
  assert.equal(typeof downloadCsvFile, 'function');
});

// ---------------------------------------------------------------------------
// REGRESSION (2026-12-30): Subodh Shinde dry-clean weight/rate, Reschedule crash,
// manual ₹0 payment edit syncing, and Test Order flag & exclusions
// ---------------------------------------------------------------------------
test('Dry cleaning piece-only order (Subodh Shinde) has 0 kg weight and 0 perKgRate (never ₹59/kg Wash)', () => {
  const subodhOrder = {
    id: 'subodh_dc_1',
    userName: 'Subodh Shinde',
    status: 'reached laundry facility',
    pickupDate: TODAY,
    services: {
      'Saree (Dry Cleaning)': 1,
      'Kurta/Kurti (Dry Cleaning)': 3,
      'Blouse (Dry Cleaning)': 1,
    },
    serviceRates: {
      'Saree (Dry Cleaning)': 200,
      'Kurta/Kurti (Dry Cleaning)': 360,
      'Blouse (Dry Cleaning)': 50,
    },
    totalCost: 326,
  };
  const lines = riderLines(subodhOrder, {
    'saree (dry cleaning)': 'Dry Cleaning',
    'kurta/kurti (dry cleaning)': 'Dry Cleaning',
    'blouse (dry cleaning)': 'Dry Cleaning',
  });
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => l.kg === 0), `Expected all dry clean lines to have kg=0, got ${JSON.stringify(lines)}`);
  assert.equal(sumKg(lines), 0);

  const price = calculateB2cPrice(subodhOrder, lines, {});
  assert.equal(price.subtotal, 1330);
  assert.equal(price.perKgItems.length, 0);
  assert.equal(price.perKgRate, 0);
  assert.equal(price.perPieceItems.length, 3);

  // Mixed order: Wash & Fold carries weight & rate; Dry Cleaning stays kg === 0
  const mixedOrder = {
    id: 'mixed_wf_dc',
    userName: 'Mixed Customer',
    status: 'reached laundry facility',
    pickupDate: TODAY,
    services: {
      'Wash & Fold': 1,
      'Saree (Dry Cleaning)': 1,
    },
    perKgDetails: {
      'Wash & Fold': { weight: 2.5, count: 8 },
    },
    serviceRates: {
      'Wash & Fold': 59,
      'Saree (Dry Cleaning)': 200,
    },
  };
  const mixedLines = riderLines(mixedOrder, {
    'wash & fold': 'Wash & Fold',
    'saree (dry cleaning)': 'Dry Cleaning',
  });
  const wf = mixedLines.find((l) => l.group === 'wash_fold');
  const dc = mixedLines.find((l) => l.name.includes('Saree'));
  assert.equal(wf.kg, 2.5);
  assert.equal(dc.kg, 0);
  assert.equal(sumKg(mixedLines), 2.5);
  const mixedPrice = calculateB2cPrice(mixedOrder, mixedLines, {});
  assert.equal(mixedPrice.perKgItems.length, 1);
  assert.equal(mixedPrice.perKgRate, 59);
  assert.equal(mixedPrice.perKgSubtotal, Math.round(2.5 * 59));
  assert.equal(mixedPrice.perPieceSubtotal, 200);
});

test('formatRescheduleCurrentSlot handles Timestamps, Dates, slot objects, strings, and nulls safely', () => {
  const tsObj = { seconds: 1798617600, nanoseconds: 0 };
  const toDateObj = { toDate: () => new Date('2026-12-30T10:00:00+05:30') };
  const jsDate = new Date('2026-12-31T12:00:00+05:30');
  const slotObj = { start: '18:00', end: '22:00' };
  const labelObj = { label: '10:00 - 14:00' };

  const cases = [
    { order: { dropTime: tsObj, dropDate: '2026-12-30' }, leg: 'delivery' },
    { order: { dropTime: toDateObj }, leg: 'delivery' },
    { order: { pickupTime: jsDate }, leg: 'pickup' },
    { order: { pickupSlot: slotObj, pickupDate: '2026-12-30' }, leg: 'pickup' },
    { order: { dropSlot: labelObj }, leg: 'delivery' },
    { order: { pickupTime: '2026-12-30 · 18:00 - 22:00' }, leg: 'pickup' },
    { order: {}, leg: 'pickup' },
    { order: { dropTime: { unknown: true } }, leg: 'delivery' },
  ];
  for (const c of cases) {
    const out = formatRescheduleCurrentSlot(c, c.leg);
    assert.equal(typeof out, 'string');
    assert.ok(!out.includes('[object Object]'));
  }
  assert.equal(formatRescheduleCurrentSlot({ order: { pickupSlot: slotObj, pickupDate: '2026-12-30' } }, 'pickup'), '2026-12-30 · 18:00 - 22:00');
  assert.equal(formatRescheduleCurrentSlot({ order: { dropSlot: labelObj } }, 'delivery'), '10:00 - 14:00');
  assert.equal(formatRescheduleCurrentSlot({ order: { dropTime: toDateObj } }, 'delivery'), '2026-12-30');
});

test('Manual amount override to ₹0 and modified non-zero sync cleanly across payments, revenue, and historical dates', () => {
  // 1) Order edited to ₹0 with manualAmountOverride (even if stale breakdown/payableAmount is ₹326)
  const zeroOrder = {
    id: 'pay_zero_1',
    userName: 'Zero Customer',
    status: 'delivered',
    pickupDate: TODAY,
    dropDate: TODAY,
    deliveredAt: '2026-12-29T12:00:00+05:30',
    totalCost: 0,
    total: 0,
    amount: 0,
    payableAmount: 326,
    manualAmountOverride: true,
    amountPaid: 0,
    manualPaidAmount: 0,
    amountDue: 0,
    paymentStatus: 'completed',
    paymentMethod: 'upi',
    paymentUpdatedAt: '2026-12-29T15:00:00+05:30',
    breakdown: { total: 326 },
  };
  const zeroVer = { payment: { status: 'paid', method: 'upi', amount: 0, paidAmount: 0, updatedAt: '2026-12-29T15:00:00+05:30' } };
  assert.equal(canonicalOrderTotal(zeroOrder, zeroVer), 0);
  const zeroPay = getPaymentInfo(zeroOrder, zeroVer);
  assert.equal(zeroPay.amount, 0);
  const zeroRow = rowOf(zeroOrder, zeroVer);
  assert.equal(computeCanonicalOrderBill(zeroRow).total, 0);
  assert.equal(isPaymentCollected(zeroRow), false);
  assert.equal(getCollectedPaymentRows([zeroRow], { from: TODAY, to: TODAY }).length, 0);
  assert.equal(receiptTotals([zeroRow], { from: TODAY, to: TODAY }).collected, 0);
  assert.equal(b2cTotals([zeroRow], { from: TODAY, to: TODAY }).totalRevenue, 0);

  // 2) Stale verification doc overridden by newer cartdetails.paymentUpdatedAt (₹326 -> ₹0)
  const staleVerOrder = {
    ...zeroOrder,
    id: 'pay_zero_stale_ver',
    paymentUpdatedAt: '2026-12-29T18:00:00+05:30',
  };
  const staleVer = { payment: { status: 'paid', method: 'upi', amount: 326, updatedAt: '2026-12-29T14:00:00+05:30' } };
  assert.equal(getPaymentInfo(staleVerOrder, staleVer).amount, 0);

  // 3) Modified non-zero amount (₹326 -> ₹180) on yesterday's paid order keeps yesterday's paidAt date
  const yestOrder = {
    id: 'pay_mod_180',
    userName: 'Edited Customer',
    status: 'delivered',
    pickupDate: '2026-12-28',
    dropDate: '2026-12-28',
    deliveredAt: '2026-12-28T16:00:00+05:30',
    paidAt: '2026-12-28T16:05:00+05:30',
    paymentUpdatedAt: '2026-12-29T19:00:00+05:30',
    totalCost: 180,
    totalAmount: 180,
    amount: 180,
    payableAmount: 180,
    amountPaid: 180,
    manualPaidAmount: 180,
    amountDue: 0,
    manualAmountOverride: true,
    paymentStatus: 'completed',
    paymentMethod: 'upi',
  };
  const yestVer = { payment: { status: 'paid', method: 'upi', amount: 180, paidAt: '2026-12-28T16:05:00+05:30', updatedAt: '2026-12-29T19:00:00+05:30' } };
  const yestRow = rowOf(yestOrder, yestVer);
  assert.equal(paymentCollectedDayOf(yestRow), '2026-12-28');
  assert.equal(getCollectedPaymentRows([yestRow], { from: '2026-12-28', to: '2026-12-28' }).length, 1);
  assert.equal(getCollectedPaymentRows([yestRow], { from: TODAY, to: TODAY }).length, 0);
  assert.equal(receiptTotals([yestRow], { from: '2026-12-28', to: '2026-12-28' }).collected, 180);
});

test('Test Order flag excludes orders everywhere (orders, dispatch, delays, outlet) and allows explicit restoration', () => {
  const flagged = rowOf({
    id: 'real_name_marked_test',
    userName: 'Priya Sharma',
    userMobile: '+919822112233',
    status: 'delivered',
    pickupDate: TODAY,
    dropDate: TODAY,
    deliveredAt: '2026-12-29T12:00:00+05:30',
    totalCost: 500,
    paymentStatus: 'completed',
    paymentMethod: 'upi',
    isTestOrder: true,
  });
  assert.equal(isTestOrderLike(flagged), true);
  assert.equal(isRevenueEligibleOrder(flagged), false);
  assert.equal(isPaymentCollected(flagged), false);
  assert.equal(receiptTotals([flagged], { from: TODAY, to: TODAY }).collected, 0);
  assert.equal(b2cTotals([flagged], { from: TODAY, to: TODAY }).totalRevenue, 0);
  assert.equal(classifyOrderForDispatch(flagged.order, { referenceDay: TODAY, nowMs: NOW_MS }), null);

  // Explicit isTestOrder: false restores even if name matched heuristic
  const restored = { id: 'restored_1', userName: 'Testarosa Patel', isTestOrder: false };
  assert.equal(isTestOrderLike(restored), false);
  assert.equal(isTestOrderLike({ id: 'restored_2', userName: 'Test Order', isTestOrder: false }), false);
});
