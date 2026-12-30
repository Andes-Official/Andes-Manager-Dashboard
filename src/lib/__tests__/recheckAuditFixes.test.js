import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canCancelOrDeleteOrder,
  getOrderPartialMeta,
} from '../partialDelivery.js';
import {
  computeBagPriorityMeta,
  effectiveOrderStatus,
  QR_PRINT_MAX_MM,
  QR_PRINT_MIN_MM,
  summarizeDarkStoreFloor,
} from '../darkStore.js';
import { mergeDeletionReports } from '../deletionReports.js';
import {
  buildCanonicalRiderIndex,
  buildRiderBreakdownRows,
  classifyOrderForDispatch,
  formatDispatchSchedule,
  getDispatchSubFilters,
} from '../dispatchTracker.js';
import {
  actualDeliveredDayOf,
  b2cTotals,
  computeCanonicalOrderBill,
  getPaymentInfo,
  getPriorityMeta,
  isActivePriorityOrder,
  isAndesPassOrderRow,
  isConfirmedUnpaidDue,
  isPriorityOrder,
  isSubscriptionRow,
  humanizeOrderStatus,
  partitionRangeOrders,
  receiptTotals,
  resolveActiveLegAndRider,
  resolveOrderRiderDisplay,
} from '../orders.js';
import {
  buildRiderRouteChronology,
  formatOrderRefDisplay,
} from '../riderRouteChronology.js';
import { isActiveDispatchRider, isTestOrderLike, isTestRiderLike } from '../walkIn.js';
import { shouldAnimateLockKey } from '../screenLock.js';

test('#1: unpaid pending unweighed order is NOT split-due or confirmed unpaid UPI due', () => {
  const order = {
    id: 'ord_pending_1',
    status: 'pending',
    paymentStatus: 'pending',
    paymentMethod: 'upi',
    totalCost: 700,
    amountDue: 700,
    clothesWeightKg: 0,
    weightPending: true,
    breakdownReady: false,
  };
  const pm = getOrderPartialMeta(order);
  assert.equal(pm.hasExplicitSplitDue, false);
  assert.equal(
    isConfirmedUnpaidDue({
      order,
      status: 'pending',
      isCancelled: false,
      isDelivered: false,
      pay: { paid: false, method: 'upi', amount: 700 },
      amount: 700,
    }),
    false,
  );
});

test('#5: summarizeDarkStoreFloor separates rack, crate, free, and conflict bags cleanly', () => {
  const bags = [
    { id: 'A1B2', status: 'assigned', current_order_id: 'o1', slot_id: 'A11' },
    { id: 'C3D4', status: 'assigned', current_order_id: 'o2', slot_id: 'A11' },
    { id: 'E5F6', status: 'unassigned', slot_id: 'CR1' },
    { id: 'G7H8', status: 'unassigned' },
    { id: 'J9K2', status: 'at_store', current_order_id: 'o3', conflict_flag: true, conflict_slot_id: 'B11' },
    { id: 'OLD1', retired_legacy_bag: true, status: 'unassigned' },
  ];
  const slots = [
    { slotId: 'A11', capacity: 3 },
    { slotId: 'A12', capacity: 3 },
    { slotId: 'CR1', capacity: 25 },
  ];
  const s = summarizeDarkStoreFloor(bags, slots);
  assert.equal(s.totalBags, 5);
  assert.equal(s.rackBags, 2);
  assert.equal(s.crateBags, 1);
  assert.equal(s.freeBags, 1);
  assert.equal(s.conflictBags, 1);
  assert.equal(s.occupiedSlots, 1);
  assert.equal(s.activeSlots, 2);
});

test('#11: computeCanonicalOrderBill ignores stale manual zero when manualAmountOverride is not true', () => {
  const res = computeCanonicalOrderBill({
    order: {
      id: 'ord_3779',
      totalCost: 0,
      subtotal: 590,
      services: [{ name: 'Wash & Iron', quantity: 10, price: 59 }],
    },
    lines: [{ name: 'Wash & Iron', qty: 10, rate: 59, amount: 590 }],
    verification: {
      payment: { amount: 0, status: 'completed', method: 'upi' },
    },
  });
  assert.equal(res.total, 590);
});

test('#18/#43/#44: dispatch schedule formatting and dynamic dayShort sub-filters', () => {
  const sched = formatDispatchSchedule('2026-12-31', 'standard');
  assert.match(sched, /31 Dec|Today|Tomorrow/i);
  assert.match(sched, /Standard \(48h\)/i);

  const sub = getDispatchSubFilters('30 Dec');
  assert.ok(sub.pickup_today.some((x) => x.label.includes('30 Dec')));
  assert.ok(sub.delivery_today.some((x) => x.label.includes('30 Dec')));
});

test('#19: computeBagPriorityMeta incorporates orderDelay and falls back age cleanly', () => {
  const now = Date.parse('2026-12-31T10:00:00+05:30');
  const meta = computeBagPriorityMeta(
    { id: 'ABCD', status: 'at_store', current_order_id: 'o1', priority_pinned: true },
    { id: 'o1', pickedUpAt: now - 30 * 3600e3 },
    [],
    now,
    { orderDelay: { isOperationalDelay: true, delayDays: 2, category: 'processing_delay' } },
  );
  assert.equal(meta.priority_pinned || meta.isPinned || Boolean(meta.score), true);
  assert.equal(meta.ageHours >= 29, true);
  assert.equal(meta.isDelayed, true);
});

test('#23: QR print bounds are 45–80 mm', () => {
  assert.equal(QR_PRINT_MIN_MM, 45);
  assert.equal(QR_PRINT_MAX_MM, 80);
});

test('#27/#29: active dispatch rider filter excludes test, inactive, removed, and admin accounts', () => {
  assert.equal(isTestRiderLike({ id: 'r1', name: 'Test Rider QA' }), true);
  assert.equal(isActiveDispatchRider({ id: 'r1', name: 'Test Rider QA', isActive: true }), false);
  assert.equal(isActiveDispatchRider({ id: 'r2', name: 'Rahul', role: 'admin' }), false);
  assert.equal(isActiveDispatchRider({ id: 'r3', name: 'Amit', isActive: false }), false);
  assert.equal(isActiveDispatchRider({ id: 'r4', name: 'Suresh', removedAt: 12345 }), false);
  assert.equal(isActiveDispatchRider({ id: 'r5', name: 'Rohan', onDuty: true }), true);

  const idx = buildCanonicalRiderIndex([
    { id: 'r1', name: 'Test Rider QA', isActive: true },
    { id: 'r5', name: 'Rohan', onDuty: true },
  ]);
  assert.equal(idx.list.length, 1);
  assert.equal(idx.list[0].name, 'Rohan');
});

test('#30/#49: effectiveOrderStatus guards stale zoneStatus and delivery phase ignores pickup-only riderId', () => {
  assert.equal(
    effectiveOrderStatus({ status: 'pending', zoneStatus: 'pickup partner on the way' }),
    'pending',
  );
  const rd = resolveOrderRiderDisplay({
    status: 'ready for delivery',
    riderId: 'pk_rider',
    pickupRiderId: 'pk_rider',
    pickupRiderName: 'Pickup Guy',
  });
  assert.equal(rd.riderId || '', '');
  assert.equal(rd.name || 'Unassigned', 'Unassigned');
});

test('#32: mergeDeletionReports deduplicates matching records across cloud and local within 120s', () => {
  const now = Date.now();
  const merged = mergeDeletionReports(
    [{
      id: 'del_1',
      category: 'order_delete',
      deletedAtMs: now,
      records: [{ id: 'ord_259636', orderNumber: '259636' }],
    }],
    [{
      id: 'local_2',
      category: 'order_delete',
      deletedAtMs: now + 30000,
      records: [{ id: 'ord_259636', orderNumber: '259636' }],
    }],
  );
  assert.equal(merged.length, 1);
});

test('#35: getPaymentInfo normalizes cash/cod to UPI', () => {
  const p = getPaymentInfo({ paymentStatus: 'completed', paymentMethod: 'cash', totalCost: 250 });
  assert.equal(p.method, 'upi');
  const totals = b2cTotals([
    {
      status: 'delivered',
      isDelivered: true,
      isCancelled: false,
      actualDeliveredDay: '2026-12-30',
      bookedDay: '2026-12-30',
      paymentCollectedDay: '2026-12-30',
      pay: { paid: true, method: 'upi', amount: 250 },
      amount: 250,
      kg: 2,
      clothes: 5,
    },
  ], { from: '2026-12-30', to: '2026-12-30' });
  assert.equal(totals.collectedCash || 0, 0);
});

test('#41: buildRiderBreakdownRows tracks partialTripsToday without inflating deliveriesTodayDone', () => {
  const refDay = '2026-12-30';
  const rider = { id: 'r1', name: 'Rohan', onDuty: true };
  const idx = buildCanonicalRiderIndex([rider]);
  const order = {
    id: 'o_part',
    status: 'partially delivered',
    deliveryRiderId: 'r1',
    deliveryRiderName: 'Rohan',
    dropDate: refDay,
    partialDeliveries: [
      { id: 't1', riderId: 'r1', riderName: 'Rohan', deliveredAt: Date.parse(`${refDay}T12:00:00+05:30`), amountPaid: 100, bagIds: ['A1B2'] },
    ],
  };
  const item = classifyOrderForDispatch(order, { referenceDay: refDay, riderIndex: idx });
  const breakdown = buildRiderBreakdownRows([item], [rider], { referenceDay: refDay });
  assert.equal(breakdown.totalRow.deliveriesTodayDone, 0);
  assert.equal(breakdown.totalRow.partialTripsToday, 1);
});

test('#47: premium_pass is subscription row, not Andes Pass perks row', () => {
  const premiumRow = { order: { subscriptionPlanId: 'premium_pass_monthly', subscriptionOrder: true } };
  const passRow = { order: { passApplied: true, passPlanId: 'andes_pass_49' } };
  assert.equal(isSubscriptionRow(premiumRow), true);
  assert.equal(isAndesPassOrderRow(premiumRow), false);
  assert.equal(isAndesPassOrderRow(passRow), true);
});

test('#50: terminal delivered order clears partial-delivery cancellation block message', () => {
  const order = {
    id: 'o_done',
    status: 'delivered',
    zoneStatus: 'delivered',
    partialDeliveryTrips: [],
  };
  const pm = getOrderPartialMeta(order);
  assert.equal(pm.hadPartialDeliveries, false);
  const guard = canCancelOrDeleteOrder(order);
  assert.equal(Boolean(guard.reason && /remaining bags/i.test(guard.reason)), false);
});

test('#54/#55: formatOrderRefDisplay hides raw doc IDs and chronology reconciles shift/stop counts', () => {
  assert.equal(formatOrderRefDisplay('efEVy7xK9mNqRsTuVwXy'), '');
  assert.equal(formatOrderRefDisplay('3788'), '3788');
  const day = '2026-12-30';
  const chrono = buildRiderRouteChronology({
    dateStr: day,
    gpsTrail: [{ lat: 18.5, lng: 73.8, tsMs: Date.parse(`${day}T10:00:00+05:30`) }],
    shiftDoc: { check_in_at_ms: Date.parse(`${day}T09:00:00+05:30`) },
    orders: [],
    riderId: 'r1',
  });
  const sum = chrono.pickupsDone + chrono.deliveriesDone + chrono.partialDeliveriesDone + chrono.pingCount + chrono.shiftCount + chrono.otherStopsCount;
  assert.equal(sum, chrono.events.length);
});

test('Priority helpers: isPriorityOrder, isActivePriorityOrder, getPriorityMeta', () => {
  const active = { id: 'p1', status: 'pending', isPriority: true, priorityReason: 'VIP customer' };
  const done = { id: 'p2', status: 'delivered', isPriority: true };
  assert.equal(isPriorityOrder(active), true);
  assert.equal(isActivePriorityOrder({ order: active, isCancelled: false, isDelivered: false }), true);
  assert.equal(isActivePriorityOrder({ order: done, isCancelled: false, isDelivered: true }), false);
  const meta = getPriorityMeta(active);
  assert.ok(meta && meta.label);
});

test('actualDeliveredDayOf reads lowercase zoneTimes delivered timestamp', () => {
  const day = actualDeliveredDayOf({
    order: {
      status: 'delivered',
      zoneTimes: { delivered: Date.parse('2026-12-30T14:00:00+05:30') },
    },
  });
  assert.equal(day, '2026-12-30');
});

test('shouldAnimateLockKey animates only pointer clicks and never physical keyboard events', () => {
  assert.equal(shouldAnimateLockKey({ source: 'keyboard', detail: 1, pointerType: 'mouse' }), false);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: '' }), false);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 1, pointerType: 'mouse' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: 'touch' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: 'pen' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 1, pointerType: '' }), true);
});

test('isActivePriorityOrder rejects raw terminal, deleted, and test orders', () => {
  assert.equal(isActivePriorityOrder({ id: 'r1', status: 'delivered', isPriority: true }), false);
  assert.equal(isActivePriorityOrder({ id: 'r2', status: 'Completed', isPriority: true }), false);
  assert.equal(isActivePriorityOrder({ id: 'r3', status: 'pending', zoneStatus: 'cancelled', isPriority: true }), false);
  assert.equal(isActivePriorityOrder({ id: 'r4', status: 'pending', deleted: true, isPriority: true }), false);
  assert.equal(isActivePriorityOrder({ id: 'r5', status: 'pending', isTestOrder: true, isPriority: true }), false);
  assert.equal(isActivePriorityOrder({ id: 'r6', status: 'pending', isPriority: true }), true);
});

test('31 Dec recheck: isTestOrderLike catches trailing Test names while respecting explicit false', () => {
  assert.equal(isTestOrderLike({ id: 't1', userName: 'Priya Test' }), true);
  assert.equal(isTestOrderLike({ id: 't2', userName: 'Aarav Test' }), true);
  assert.equal(isTestOrderLike({ id: 't3', userName: 'Priya Test', isTestOrder: false }), false);
  assert.equal(isTestOrderLike({ id: 't4', userName: 'Priya Sharma' }), false);
});

test('31 Dec recheck: buildRiderBreakdownRows excludes test riders like Andes Test', () => {
  const riders = [
    { id: 'r_real', name: 'Maruti1', onDuty: true },
    { id: 'r_test', name: 'Andes Test', isActive: false },
  ];
  const idx = buildCanonicalRiderIndex(riders);
  const c1 = classifyOrderForDispatch({ id: 'o1', status: 'pending', pickupDate: '2026-12-31', riderId: 'r_real', riderName: 'Maruti1' }, { referenceDay: '2026-12-31', riderIndex: idx });
  const c2 = classifyOrderForDispatch({ id: 'o2', status: 'order picked up', pickupDate: '2026-12-31', riderId: 'r_test', riderName: 'Andes Test' }, { referenceDay: '2026-12-31', riderIndex: idx });
  const br = buildRiderBreakdownRows([c1, c2], riders, { referenceDay: '2026-12-31' });
  assert.equal(br.rows.some((r) => /Andes Test/i.test(r.riderName)), false);
  assert.equal(br.totalRow.pickupsTodayDone, 0);
  assert.equal(br.totalRow.pickupsTodayPending, 1);
});

test('31 Dec recheck: stale pickup riderId is treated as Unassigned on partial and ready orders, while delivered falls back cleanly', () => {
  const partialStale = {
    id: 'o3753',
    status: 'partially_delivered',
    pickupRiderId: 'vinay_1',
    riderId: 'vinay_1',
    riderName: 'Vinay kanojiya',
    partialDeliveries: [{ bagIds: ['B1', 'B2'], amountPaid: 200, amountLeft: 100 }],
    juteBagIds: ['B3'],
  };
  assert.equal(resolveActiveLegAndRider(partialStale).riderId, '');
  assert.equal(resolveOrderRiderDisplay(partialStale).deliveryName, '');
  const dPartial = classifyOrderForDispatch(partialStale, { referenceDay: '2026-12-31', riders: [{ id: 'vinay_1', name: 'Vinay kanojiya' }] });
  assert.equal(dPartial.deliveryRiderAssigned, false);

  const readyStaleZone = {
    id: 'o3426',
    status: 'ready for delivery',
    zoneStatus: 'delivery partner on the way',
    pickupRiderId: 'satya_1',
    riderId: 'satya_1',
    riderName: 'satya',
  };
  assert.equal(resolveActiveLegAndRider(readyStaleZone).riderId, '');
  const dReady = classifyOrderForDispatch(readyStaleZone, { referenceDay: '2026-12-31', riders: [{ id: 'satya_1', name: 'satya' }] });
  assert.equal(dReady.deliveryRiderAssigned, false);

  const deliveredFallback = {
    id: 'o283169',
    status: 'delivered',
    riderId: 'aryan_1',
    riderName: 'Aryan Gupta',
  };
  assert.equal(resolveOrderRiderDisplay(deliveredFallback).deliveryName, 'Aryan Gupta');
});

test('31 Dec recheck: computeCanonicalOrderBill never zeroes a partial-paid subscription order (#3779)', () => {
  const row = {
    id: 'o3779',
    order: {
      id: 'o3779',
      usesSubscription: true,
      totalCost: 0,
      amountPaid: 472,
      amountDue: 118,
      partialDeliveries: [{ bagIds: ['A1'], amountPaid: 472, amountLeft: 118 }],
      breakdown: { perPiece: { subtotal: 590 }, total: 0 },
    },
    lines: [{ name: 'Shirt', group: 'dry_clean', isKg: false, qty: 1, rate: 590, amount: 590 }],
    payment: { amount: 0, isPaid: false, walletUsed: 0 },
    isDelivered: false,
  };
  const bill = computeCanonicalOrderBill(row);
  assert.equal(bill.isPlanCovered, false);
  assert.equal(bill.total, 590);
  assert.equal(bill.paid, 472);
  assert.equal(bill.due, 118);
});

test('31 Dec recheck: partitionRangeOrders separates backdated cleanups and receiptTotals reconciles revenue', () => {
  const rows = [
    {
      id: 'del_normal',
      order: { id: 'del_normal', status: 'delivered', createdAt: '2026-12-28T10:00:00+05:30', dropDate: '2026-12-30', deliveredAt: '2026-12-30T15:00:00+05:30', totalCost: 400, paymentStatus: 'completed' },
      status: 'verified', orderStatus: 'delivered', isDelivered: true, pickupDay: '2026-12-28', dropDay: '2026-12-30',
      lines: [], payment: { amount: 400, isPaid: true },
    },
    {
      id: 'del_cleanup_nov',
      order: { id: 'del_cleanup_nov', status: 'delivered', createdAt: '2026-11-26T10:00:00+05:30', dropDate: '2026-11-28', deliveredAt: '2026-12-30T15:00:00+05:30', deliverySource: 'manual_cleanup', totalCost: 200, paymentStatus: 'pending' },
      status: 'verified', orderStatus: 'delivered', isDelivered: true, pickupDay: '2026-11-26', dropDay: '2026-11-28',
      lines: [], payment: { amount: 200, isPaid: false },
    },
    {
      id: 'ready_due',
      order: { id: 'ready_due', status: 'ready for delivery', createdAt: '2026-12-29T10:00:00+05:30', dropDate: '2026-12-31', totalCost: 300, paymentStatus: 'pending' },
      status: 'verified', orderStatus: 'ready for delivery', isDelivered: false, pickupDay: '2026-12-29', dropDay: '2026-12-31',
      lines: [], payment: { amount: 300, isPaid: false },
    },
  ];
  const range = { from: '2026-12-01', to: '2026-12-31' };
  const part = partitionRangeOrders(rows, range);
  const rec = receiptTotals(rows, range);
  assert.equal(part.stageCounts.delivered, 1);
  assert.equal(part.deliveredCleanupCount, 1);
  assert.equal(rec.delivered, 1);
  assert.equal(rec.revenue, 900);
  assert.equal(rec.revenueDue, 500);
  assert.equal(rec.revenueCollected, 400);
  assert.equal(rec.revenueCollected + rec.revenueDue, rec.revenue);
});

test('31 Dec recheck: summarizeDarkStoreFloor aligns rackBags with occupied slots and freeBags with Jute Bags', () => {
  const bags = [
    { id: 'B1', slot_id: 'A1', current_order_id: 'o1', status: 'in_store' },
    { id: 'B2', slot_id: 'A2', conflict_flag: true, status: 'free' },
    { id: 'B3', slot_id: 'CR1', status: 'free' },
    { id: 'B4', status: 'free' },
  ];
  const slots = [
    { slotId: 'A1', capacity: 3 },
    { slotId: 'A2', capacity: 3 },
    { slotId: 'CR1', capacity: 50 },
  ];
  const s = summarizeDarkStoreFloor(bags, slots);
  assert.equal(s.occupiedSlots, 2);
  assert.equal(s.totalRackBags, 2);
  assert.equal(s.totalFreeBags, 2);
  assert.equal(s.conflictBags, 1);
});

test('31 Dec recheck: humanizeOrderStatus maps raw lowercase statuses and respects Customer Delayed', () => {
  assert.equal(humanizeOrderStatus('delivery partner on the way'), 'Out for Delivery');
  assert.equal(humanizeOrderStatus('delivery partner on the way', { isCustomerHold: true }), 'Customer Delayed');
  assert.equal(humanizeOrderStatus('ready for delivery'), 'Ready for Delivery');
  assert.equal(humanizeOrderStatus('pending', { isDelivered: true }), 'Delivered');
});
