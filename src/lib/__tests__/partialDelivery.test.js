import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canCancelOrDeleteOrder,
  collectRiderPartialTrips,
  getOrderPartialMeta,
  getOrderPaymentEvents,
  getOrderRevenueEvents,
  previewEditedTotalDue,
} from '../partialDelivery.js';
import { classifyOrderDelay, resolveOrderPhase } from '../delayClassification.js';
import { classifyOrderForDispatch, buildRiderBreakdownRows } from '../dispatchTracker.js';
import { buildB2cRow, receiptTotals, resolveActiveLegAndRider } from '../orders.js';
import { getOrderActiveLeg } from '../riderRouteChronology.js';

const day1Ms = Date.parse('2026-12-28T15:00:00+05:30');
const day2Ms = Date.parse('2026-12-29T18:00:00+05:30');

function sample5BagOrder(overrides = {}) {
  return {
    id: 'ord_split_590',
    globalOrderNumber: 9001,
    userName: 'Priya Sharma',
    status: 'processing',
    zoneStatus: 'processing',
    totalCost: 590,
    totalAmount: 590,
    paymentStatus: 'pending',
    paymentMethod: 'upi',
    pickupDate: '2026-12-28',
    dropDate: '2026-12-29',
    bags: [{ bagId: 'B1' }, { bagId: 'B2' }, { bagId: 'B3' }, { bagId: 'B4' }, { bagId: 'B5' }],
    juteBagIds: ['B5'],
    readyBagIds: [],
    deliveredJuteBagIds: ['B1', 'B2', 'B3', 'B4'],
    pendingJuteBagIds: ['B5'],
    partialDelivery: true,
    amountPaid: 472,
    amountDue: 118,
    paymentRecordedAt: { toMillis: () => day1Ms },
    partialBill: {
      nowAmount: 472,
      laterAmount: 118,
      total: 590,
      prepaid: false,
      nowBagIds: ['B1', 'B2', 'B3', 'B4'],
      laterBagIds: ['B5'],
      paidNow: 472,
      at: { toMillis: () => day1Ms },
    },
    partialDeliveries: [
      {
        at: { toMillis: () => day1Ms },
        riderId: 'rider_A',
        reason: 'wash_24h',
        reasonText: 'Wash & Fold / Iron need 24 hours',
        bags: [{ bagId: 'B1' }, { bagId: 'B2' }, { bagId: 'B3' }, { bagId: 'B4' }],
        remaining: 1,
        handedTo: 'customer',
        amountPaid: 472,
        amountLeft: 118,
      },
    ],
    ...overrides,
  };
}

test('part-ready order displays Ready for delivery · 4 of 5 bags and routes to delivery leg', () => {
  const order = {
    id: 'ord_pr',
    status: 'processing',
    zoneStatus: 'processing',
    bags: [{ bagId: 'B1' }, { bagId: 'B2' }, { bagId: 'B3' }, { bagId: 'B4' }, { bagId: 'B5' }],
    readyBagIds: ['B1', 'B2', 'B3', 'B4'],
    partialDeliveryReady: true,
    totalCost: 590,
    paymentStatus: 'pending',
  };
  const meta = getOrderPartialMeta(order);
  assert.equal(meta.isPartReady, true);
  assert.equal(meta.readyCount, 4);
  assert.equal(meta.totalActiveBagCount, 5);
  assert.equal(meta.partReadyLabel, 'Ready for delivery · 4 of 5 bags');
  assert.equal(resolveOrderPhase(order), 'delivery');
  assert.equal(resolveActiveLegAndRider(order).leg, 'delivery');
  assert.equal(getOrderActiveLeg(order), 'delivery');

  const dItem = classifyOrderForDispatch(order, { referenceDay: '2026-12-29' });
  assert.equal(dItem.phase, 'delivery');
  assert.equal(dItem.isPartReady, true);
});

test('partially delivered status is never treated as terminal or pickup', () => {
  const order = sample5BagOrder({
    status: 'partially delivered',
    zoneStatus: 'partially delivered',
    dropDate: '2026-12-27',
  });
  assert.equal(resolveOrderPhase(order), 'processing');
  assert.equal(getOrderActiveLeg(order), null);
  const delay = classifyOrderDelay(order, { referenceDay: '2026-12-29' });
  assert.equal(delay.isDelayed, true);
  assert.equal(delay.isOperationalDelay, true);
  assert.equal(delay.phase, 'processing');
});

test('5-bag ₹590 split reports ₹472 on Day 1, ₹118 due, and ₹118 on Day 2 when settled', () => {
  const day1Order = sample5BagOrder();
  const meta1 = getOrderPartialMeta(day1Order);
  assert.equal(meta1.isFullyPaid, false);
  assert.equal(meta1.isPartPaid, true);
  assert.equal(meta1.amountPaid, 472);
  assert.equal(meta1.amountDue, 118);
  assert.equal(meta1.moneySplitLabel, 'Paid ₹472 · Due ₹118');

  const payEvs1 = getOrderPaymentEvents(day1Order, { total: 590, isPaid: false, defaultPaidDay: '2026-12-28' });
  assert.equal(payEvs1.length, 1);
  assert.equal(payEvs1[0].day, '2026-12-28');
  assert.equal(payEvs1[0].amount, 472);

  const row1 = buildB2cRow(day1Order, null, {}, '2026-12-28');
  assert.equal(row1.payment.isPaid, false);
  assert.equal(row1.payment.status, 'part_paid');
  const tDay1 = receiptTotals([row1], { from: '2026-12-28', to: '2026-12-28' });
  assert.equal(tDay1.collected, 472);
  assert.equal(tDay1.due, 118);
  assert.equal(tDay1.revenue, 472);

  // Now settled on Day 2
  const day2Order = sample5BagOrder({
    status: 'delivered',
    zoneStatus: 'delivered',
    paymentStatus: 'completed',
    paymentDoneOnDelivery: true,
    isPaid: true,
    amountPaid: 590,
    amountDue: 0,
    deliveredAt: { toMillis: () => day2Ms },
    pendingJuteBagIds: [],
    partialBill: {
      ...sample5BagOrder().partialBill,
      laterPaidAt: { toMillis: () => day2Ms },
    },
  });
  const row2 = buildB2cRow(day2Order, null, {}, '2026-12-29');
  const tDay2 = receiptTotals([row2], { from: '2026-12-29', to: '2026-12-29' });
  assert.equal(tDay2.collected, 118);
  assert.equal(tDay2.due, 0);
  assert.equal(tDay2.revenue, 118);

  const revEvsBoth = getOrderRevenueEvents(day2Order, {
    total: 590,
    isEligible: true,
    defaultRevDay: '2026-12-29',
    isDelivered: true,
    isFullyPaid: true,
  });
  assert.equal(revEvsBoth.reduce((s, e) => s + e.amount, 0), 590);
});

test('prepaid and normal orders remain completely unchanged', () => {
  const normal = {
    id: 'ord_norm',
    status: 'delivered',
    totalCost: 300,
    paymentStatus: 'completed',
    paymentDoneOnDelivery: true,
    deliveredAt: { toDate: () => new Date(day2Ms), toMillis: () => day2Ms },
    paymentRecordedAt: { toDate: () => new Date(day2Ms), toMillis: () => day2Ms },
  };
  const row = buildB2cRow(normal, null, {}, '2026-12-29');
  const t = receiptTotals([row], { from: '2026-12-29', to: '2026-12-29' });
  assert.equal(t.collected, 300);
  assert.equal(t.revenue, 300);
  assert.equal(t.due, 0);

  const prepaidPartial = sample5BagOrder({
    paymentStatus: 'completed',
    isPaid: true,
    amountPaid: 590,
    amountDue: 0,
    partialBill: { ...sample5BagOrder().partialBill, prepaid: true },
  });
  const pEvs = getOrderPaymentEvents(prepaidPartial, { total: 590, isPaid: true, defaultPaidDay: '2026-12-28' });
  assert.equal(pEvs.length, 1);
  assert.equal(pEvs[0].amount, 590);
});

test('previewEditedTotalDue and canCancelOrDeleteOrder enforce refund & cancel rules', () => {
  const order = sample5BagOrder();
  const raised = previewEditedTotalDue(order, 650);
  assert.equal(raised.alreadyPaid, 472);
  assert.equal(raised.newDue, 178);
  assert.equal(raised.needsRefund, false);

  const lowered = previewEditedTotalDue(order, 400);
  assert.equal(lowered.newDue, 0);
  assert.equal(lowered.overpaidBy, 72);
  assert.equal(lowered.needsRefund, true);

  const guard = canCancelOrDeleteOrder(order);
  assert.equal(guard.allowed, false);
  assert.ok(guard.reason.includes('472'));

  assert.equal(canCancelOrDeleteOrder({ id: 'fresh', status: 'placed', totalCost: 200 }).allowed, true);
});

test('collectRiderPartialTrips deduplicates partialHistory and order.partialDeliveries and credits rider rows', () => {
  const order = sample5BagOrder({ deliveryRiderId: 'rider_B', deliveryRiderName: 'Rider B' });
  const riderA = {
    id: 'rider_A',
    name: 'Rider A',
    onDuty: true,
    partialHistory: {
      ord_split_590__0: {
        orderId: 'ord_split_590',
        globalOrderNumber: 9001,
        userName: 'Priya Sharma',
        at: { toMillis: () => day1Ms },
        bags: ['B1', 'B2', 'B3', 'B4'],
        remaining: 1,
        amountPaid: 472,
        amountLeft: 118,
        totalCost: 590,
      },
    },
  };
  const collected = collectRiderPartialTrips(riderA, [order], { dateFrom: '2026-12-28', dateTo: '2026-12-28' });
  assert.equal(collected.totalTrips, 1);
  assert.equal(collected.totalCollected, 472);

  const dItem = classifyOrderForDispatch(order, { referenceDay: '2026-12-28', riders: [riderA] });
  const { rows } = buildRiderBreakdownRows([dItem], [riderA], { referenceDay: '2026-12-28' });
  const rowA = rows.find((r) => r.riderId === 'rider_A');
  assert.equal(rowA.partialTripsToday, 1);
  assert.equal(rowA.partialCollectedToday, 472);
  assert.equal(rowA.deliveriesTodayDone, 1);
});
