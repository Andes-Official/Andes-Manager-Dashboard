import test from 'node:test';
import assert from 'node:assert/strict';

import {
  b2cTotals,
  computeCanonicalOrderBill,
  formatCompactStage,
  formatPieces,
  getDropDay,
  humanizeOrderStatus,
  isAndesPassOrderRow,
  isRowInDateRange,
  pickupDay,
  resolveActiveLegAndRider,
} from '../orders.js';
import {
  classifyOrderForDispatch,
  filterDispatchItems,
  formatDispatchSchedule,
} from '../dispatchTracker.js';
import { classifyOrderDelay } from '../delayClassification.js';
import { cleanDeletionActionLabel, fmtInr } from '../deletionReports.js';

test('Grobot #5: Upcoming range includes active orders whose dropDay falls in range', () => {
  const tomorrow = new Date(Date.now() + 5.5 * 3600e3 + 86400e3).toISOString().slice(0, 10);
  const nextWeek = new Date(Date.now() + 5.5 * 3600e3 + 7 * 86400e3).toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() + 5.5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
  const row = {
    id: 'ord_upcoming',
    pickupDay: yesterday,
    dropDay: tomorrow,
    status: 'pending',
    orderStatus: 'ready for delivery',
    effectiveOrderStatus: 'ready for delivery',
    isDelivered: false,
    order: { status: 'ready for delivery', dropDate: tomorrow, pickupDate: yesterday },
  };
  assert.equal(isRowInDateRange(row, { from: tomorrow, to: nextWeek }), true);
  // Past/today ranges still do not leak via dropDay
  assert.equal(isRowInDateRange(row, { from: '2026-12-01', to: '2026-12-30' }), false);
});

test('Grobot #19 & #43: yearless "29 Dec" does not parse as year 2001 in V8', () => {
  const order = {
    id: 'ord_dec29',
    pickupTime: 'Tue, 29 Dec · 18:00 - 22:00',
    dropTime: 'Wed, 30 Dec · 18:00 - 22:00',
    createdAt: '2026-12-29T08:00:00+05:30',
  };
  assert.equal(pickupDay(order), '2026-12-29');
  assert.equal(getDropDay(order), '2026-12-30');
});

test('Grobot #20: formatDispatchSchedule strips stale "Tomorrow, 17 Dec" even with year in day label', () => {
  assert.equal(
    formatDispatchSchedule('Thu, 17 Dec 2026', 'Tomorrow, 17 Dec'),
    'Thu, 17 Dec 2026',
  );
  assert.equal(
    formatDispatchSchedule('Thu, 17 Dec 2026', 'Tomorrow, 17 Dec · 18:00 - 22:00'),
    'Thu, 17 Dec 2026 · 18:00 - 22:00',
  );
});

test('Grobot #32: past dropDay on delivery leg never falls into delivery_today_pending', () => {
  const order = {
    id: 'ord_past_drop',
    status: 'ready for delivery',
    zoneStatus: 'ready for delivery',
    pickupDate: '2026-12-23',
    dropDate: '2026-12-25',
    createdAt: '2026-12-23T10:00:00+05:30',
    address: 'Kothrud, Pune',
  };
  const item = classifyOrderForDispatch(order, { referenceDay: '2027-01-01', istToday: '2027-01-01' });
  assert.equal(item.deliveryBucket, 'delivery_delayed');
});

test('Grobot #48: pickup_delay hours and days agree with each other', () => {
  const slaMs = Date.parse('2026-12-24T18:00:00+05:30');
  const nowMs = slaMs + 180 * 3600e3; // exactly 180h = 7d 12h
  const info = classifyOrderDelay(
    {
      id: 'ord_3478',
      status: 'pending',
      pickupDate: '2026-12-24',
      slaDeadline: new Date(slaMs).toISOString(),
      createdAt: '2026-12-23T10:00:00+05:30',
    },
    { referenceDay: '2027-01-01', nowMs },
  );
  assert.equal(info.delayHours, 180);
  assert.equal(info.delayDays, 7);
  assert.match(info.delayText, /7 days/);
});

test('Grobot #45: readyOnRack order resolves to delivery phase (never processing_delay)', () => {
  const info = classifyOrderDelay(
    {
      id: 'ord_rack',
      status: 'reached laundry facility',
      readyOnRack: true,
      pickupDate: '2026-12-28',
      dropDate: '2026-12-30',
      createdAt: '2026-12-28T10:00:00+05:30',
    },
    { referenceDay: '2027-01-01', nowMs: Date.parse('2027-01-01T12:00:00+05:30') },
  );
  assert.equal(info.phase, 'delivery');
  assert.notEqual(info.category, 'processing_delay');
});

test('Grobot #18: isAndesPassOrderRow catches pass discount/flag fields and b2cTotals matches delivered sub range', () => {
  assert.equal(isAndesPassOrderRow({ order: { passDiscount: 40 } }), true);
  assert.equal(isAndesPassOrderRow({ order: { freeDeliveryByPass: true } }), true);
  const subDeliveredDec = {
    id: 'sub_1',
    pickupDay: '2026-11-30',
    dropDay: '2026-12-02',
    status: 'verified',
    isDelivered: true,
    orderStatus: 'delivered',
    lines: [],
    kg: 3,
    clothes: 10,
    order: {
      subscriptionOrder: true,
      status: 'delivered',
      deliveredAt: '2026-12-02T12:00:00+05:30',
    },
  };
  const totals = b2cTotals([subDeliveredDec], { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(totals.subOrders, 1);
});

test('Grobot #25: hasSubtotalMismatch is false when itemsSubtotal matches displayed total', () => {
  const bill = computeCanonicalOrderBill({
    id: 'ord_3394',
    orderStatus: 'delivered',
    lines: [{ name: 'Wash & Iron', qty: 4, kg: 2, amount: 242 }],
    payment: { amount: 242, isPaid: true },
    verification: {
      lines: [{ name: 'Wash & Iron', qty: 4, kg: 2, amount: 242 }],
      bill: { total: 242, subtotal: 242 },
    },
    order: { totalCost: 242, amount: 242 },
  });
  assert.equal(bill.hasSubtotalMismatch, false);
});

test('Grobot #12, #34, #59, #63: stage labels, walk-in rider filter, deletion labels & INR format', () => {
  assert.equal(humanizeOrderStatus('picked_up'), 'Picked Up (Transit)');
  assert.equal(formatCompactStage('order picked up'), 'Picked Up (Transit)');
  assert.equal(formatPieces(1), '1 pc');
  assert.equal(formatPieces(3), '3 pcs');
  assert.equal(fmtInr(133.5), '₹133.50');
  assert.equal(fmtInr(-71), '-₹71');
  assert.equal(cleanDeletionActionLabel('Cleared 46 wallets (46 selected wallets)'), 'Cleared 46 wallets');

  const walkInItems = [{ id: 'w1', isPureStoreWalkIn: true, walkInBucket: 'walkin_ready', hasRelevantBucket: true }];
  assert.equal(filterDispatchItems(walkInItems, { bucket: 'store_walkins', riderFilter: '__unassigned__' }).length, 0);

  const leg = resolveActiveLegAndRider({ id: 'o1', status: 'ready for delivery', pickupRiderId: 'r_pickup' });
  assert.equal(leg.leg, 'delivery');
  assert.equal(leg.riderId, '');
});
