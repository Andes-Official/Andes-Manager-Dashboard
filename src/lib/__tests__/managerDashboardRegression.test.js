import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOrderDelay,
  resolveOrderPhase,
  summarizeLiveDelays,
} from '../delayClassification.js';
import {
  classifyOrderForDispatch,
  filterDispatchItems,
  summarizeDispatch,
} from '../dispatchTracker.js';
import {
  buildB2cRow,
  classifyPipelineStage,
  getCollectedPaymentRows,
  isConfirmedUnpaidDue,
  isPaymentCollected,
  isRowInDateRange,
  isWalkInOrder,
  partitionRangeOrders,
  receiptTotals,
  stageOf,
} from '../orders.js';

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
    // Weighed, in-store, genuinely unpaid ₹250 -> NOT collected, YES due!
    mkPaidRow('p_weighed_due', {
      status: 'washing', totalCost: 250, clothesWeightKg: 3, paymentStatus: 'pending',
      services: [{ service: 'Wash & Fold', weight: 3 }],
    }),
  ];

  const collectedRows = getCollectedPaymentRows(rows, { from: TODAY, to: TODAY });
  const collectedIds = collectedRows.map((r) => r.id).sort();
  assert.deepEqual(collectedIds, ['p_deliv_upi', 'p_piece_prepaid_verified', 'walkin_cash_1']);

  const rec = receiptTotals(rows, { from: TODAY, to: TODAY });
  assert.equal(rec.collectedCount, 3);
  assert.equal(rec.collectedUpi, 199 + 444);
  assert.equal(rec.collectedCash, 30);
  assert.equal(rec.collected, 199 + 444 + 30);
  assert.equal(rec.collected, collectedRows.reduce((s, r) => s + r.payment.amount, 0));
  assert.equal(rec.dueCount, 1);
  assert.equal(rec.due, 250);
  assert.equal(isPaymentCollected(rows[0]), false);
  assert.equal(isConfirmedUnpaidDue(rows[0]), false);
  assert.equal(isConfirmedUnpaidDue(rows[2]), false);
  assert.equal(isConfirmedUnpaidDue(rows[10]), true);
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
