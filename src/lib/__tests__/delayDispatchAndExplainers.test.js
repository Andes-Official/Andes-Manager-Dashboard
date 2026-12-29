import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyOrderDelay,
  compareDelayedOrders,
  todayIstDay,
  tsValueToMs,
} from '../delayClassification.js';
import { isPureStoreWalkIn, isWalkInDropOff } from '../dispatchTracker.js';
import {
  actualDeliveredDayOf,
  isTestOrderLike,
  receiptTotals,
} from '../orders.js';
import {
  MANAGER_EXPLAINERS,
  MANAGER_EXPLAINER_GROUPS,
  getExplainerItem,
} from '../managerExplainers.js';

const NOW_MS = Date.parse('2026-12-29T12:00:00+05:30');
const REF_DAY = '2026-12-29';

// 1. Delay priority tree classification
for (const [label, order, expected] of [
  [
    'past pickup date -> P0 pickup_delay (rank 1)',
    { status: 'Placed', pickupDate: '2026-12-27' },
    { isDelayed: true, category: 'pickup_delay', priorityRank: 1, priorityTier: 'P0' },
  ],
  [
    'future pickup date -> NOT delayed',
    { status: 'Placed', pickupDate: '2026-12-31' },
    { isDelayed: false, isFutureStop: true },
  ],
  [
    'picked up yesterday, drop overdue 2d -> P1 processing_delay (rank 2)',
    { status: 'Washing', pickupDate: '2026-12-26', dropDate: '2026-12-27' },
    { isDelayed: true, category: 'processing_delay', priorityRank: 2, priorityTier: 'P1', isStuck: false },
  ],
  [
    'picked up 4d ago, drop overdue 3d -> P0 processing_delay stuck (rank 2)',
    { status: 'Washing', pickupDate: '2026-12-25', dropDate: '2026-12-26' },
    { isDelayed: true, category: 'processing_delay', priorityRank: 2, priorityTier: 'P0', isStuck: true },
  ],
  [
    'picked up, drop overdue 1d -> P1 processing_delay (rank 2)',
    { status: 'Ironing', pickupDate: '2026-12-27', dropDate: '2026-12-28' },
    { isDelayed: true, category: 'processing_delay', priorityRank: 2, priorityTier: 'P1' },
  ],
  [
    'ready for delivery overdue 1d -> P1 delivery_delay (rank 3)',
    { status: 'Ready for Delivery', dropDate: '2026-12-28' },
    { isDelayed: true, category: 'delivery_delay', priorityRank: 3, priorityTier: 'P1' },
  ],
  [
    'ready for delivery overdue 3d -> P0 delivery_delay (rank 3)',
    { status: 'Out for Delivery', dropDate: '2026-12-26' },
    { isDelayed: true, category: 'delivery_delay', priorityRank: 3, priorityTier: 'P0' },
  ],
  [
    'future delivery date -> NOT delayed',
    { status: 'Ready for Delivery', dropDate: '2026-12-30' },
    { isDelayed: false, isFutureStop: true },
  ],
  [
    'delivered order -> NOT delayed',
    { status: 'Delivered', dropDate: '2026-12-20' },
    { isDelayed: false },
  ],
  [
    'delivered_at_next_door -> NOT delayed',
    { status: 'delivered_at_next_door', dropDate: '2026-12-20' },
    { isDelayed: false },
  ],
  [
    'cancelled order -> NOT delayed',
    { status: 'Cancelled', pickupDate: '2026-12-20' },
    { isDelayed: false },
  ],
  [
    'customer rescheduled -> hold (not operational delay)',
    { status: 'Ready for Delivery', dropDate: '2026-12-26', holdReason: 'rescheduled' },
    { isOperationalDelay: false, isCustomerHold: true, priorityRank: 4 },
  ],
  [
    'zoneStatus rescheduled_return -> hold (not operational delay)',
    { status: 'Ready for Delivery', dropDate: '2026-12-26', zoneStatus: 'rescheduled_return' },
    { isOperationalDelay: false, isCustomerHold: true, priorityRank: 4 },
  ],
  [
    'customer denied -> hold (not operational delay)',
    { status: 'Out for Delivery', dropDate: '2026-12-27', customerDenied: true },
    { isOperationalDelay: false, isCustomerHold: true, priorityRank: 4 },
  ],
  [
    'rewash hold -> isolated from operational delay',
    { status: 'Washing', dropDate: '2026-12-27', isRewash: true },
    { isOperationalDelay: false, isCustomerHold: true },
  ],
]) {
  test(`classifyOrderDelay: ${label}`, () => {
    const res = classifyOrderDelay(order, { bags: [], referenceDay: REF_DAY, nowMs: NOW_MS });
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(res[k], v, `expected ${k}=${v} got ${res[k]}`);
    }
  });
}

test('compareDelayedOrders sorts P0 pickup before processing before delivery before holds', () => {
  const pickup = { delayInfo: classifyOrderDelay({ status: 'Placed', pickupDate: '2026-12-28' }, { bags: [], referenceDay: REF_DAY, nowMs: NOW_MS }) };
  const proc = { delayInfo: classifyOrderDelay({ status: 'Washing', dropDate: '2026-12-26' }, { bags: [], referenceDay: REF_DAY, nowMs: NOW_MS }) };
  const deliv = { delayInfo: classifyOrderDelay({ status: 'Ready for Delivery', dropDate: '2026-12-25' }, { bags: [], referenceDay: REF_DAY, nowMs: NOW_MS }) };
  const hold = { delayInfo: classifyOrderDelay({ status: 'Ready for Delivery', dropDate: '2026-12-24', customerDenied: true }, { bags: [], referenceDay: REF_DAY, nowMs: NOW_MS }) };
  const sorted = [hold, deliv, proc, pickup].sort(compareDelayedOrders);
  assert.deepEqual(
    sorted.map((x) => x.delayInfo.priorityRank),
    [1, 2, 3, 4],
  );
});

test('compareDelayedOrders breaks same-rank ties by larger delayDays then delayHours', () => {
  const older = { delayInfo: { priorityRank: 2, delayDays: 3, delayHours: 72, bookedMs: 100 } };
  const newer = { delayInfo: { priorityRank: 2, delayDays: 1, delayHours: 24, bookedMs: 50 } };
  assert.ok(compareDelayedOrders(older, newer) < 0);
});

// 2. Time helpers
test('todayIstDay converts UTC late evening to next IST calendar day', () => {
  assert.equal(todayIstDay(Date.parse('2026-12-28T20:00:00Z')), '2026-12-29');
  assert.equal(todayIstDay(Date.parse('2026-12-28T18:00:00Z')), '2026-12-28');
});

for (const [label, input, expectFinite] of [
  ['epoch ms', 1798524000000, true],
  ['epoch seconds', 1798524000, true],
  ['Firestore-like seconds object', { seconds: 1798524000, nanoseconds: 0 }, true],
  ['toMillis object', { toMillis: () => 1798524000000 }, true],
  ['toDate object', { toDate: () => new Date(1798524000000) }, true],
  ['ISO string', '2026-12-29T06:00:00Z', true],
  ['empty string', '', false],
  ['null', null, false],
]) {
  test(`tsValueToMs handles ${label}`, () => {
    const out = tsValueToMs(input);
    assert.equal(Number.isFinite(out), expectFinite);
  });
}

// 3. Walk-in & self-pickup routing
for (const [label, order, expectWalkIn, expectPure] of [
  ['explicit isStorePickup flag', { isStorePickup: true, address: 'Kothrud' }, false, true],
  ['deliverySelected === false', { deliverySelected: false, address: 'Baner' }, false, true],
  ['walk-in with store counter address', { orderSource: 'walk_in', address: 'Store Walk-In' }, true, true],
  ['walk-in with customer home address', { isWalkIn: true, address: 'Flat 402, Karve Road, Pune' }, true, false],
  ['walkin_ id prefix with blank address', { id: 'walkin_12345', address: '' }, true, true],
  ['regular app order with home address', { id: 'ord_99', address: 'Warje, Pune' }, false, false],
]) {
  test(`dispatch walk-in check: ${label}`, () => {
    assert.equal(isWalkInDropOff(order), expectWalkIn);
    assert.equal(isPureStoreWalkIn(order), expectPure);
  });
}

// 4. orders.js helpers (receiptTotals, isTestOrderLike, actualDeliveredDayOf)
test('receiptTotals tracks received, mismatches, missing receipts, and excludes rewash', () => {
  const rows = [
    {
      id: '1',
      status: 'Picked Up',
      pickedUp: true,
      pickupDay: '2026-12-29',
      dropDay: '2026-12-30',
      isDelivered: false,
      receipt: { bags: 2 },
      bagDiff: 0,
      rewash: { isRewash: false },
      payment: { isPaid: true, amount: 500, method: 'UPI' },
    },
    {
      id: '2',
      status: 'Picked Up',
      pickedUp: true,
      pickupDay: '2026-12-29',
      dropDay: '2026-12-30',
      isDelivered: false,
      receipt: { bags: 2 },
      bagDiff: -1,
      rewash: { isRewash: false },
      payment: { isPaid: true, amount: 400, method: 'Cash' },
    },
    {
      id: '3',
      status: 'Picked Up',
      pickedUp: true,
      pickupDay: '2026-12-29',
      dropDay: '2026-12-30',
      isDelivered: false,
      receipt: null,
      bagDiff: 0,
      rewash: { isRewash: false },
      payment: { isPaid: false, amount: 300, method: 'UPI' },
    },
    {
      id: '3b',
      status: 'Ready for Delivery',
      orderStatus: 'Ready for Delivery',
      pickedUp: true,
      pickupDay: '2026-12-29',
      dropDay: '2026-12-30',
      isDelivered: false,
      receipt: { bags: 1 },
      bagDiff: 0,
      rewash: { isRewash: false },
      payment: { isPaid: false, amount: 300, method: 'UPI' },
    },
    {
      id: '4',
      status: 'Picked Up',
      pickedUp: true,
      pickupDay: '2026-12-29',
      dropDay: '2026-12-30',
      isDelivered: false,
      receipt: { bags: 5 },
      bagDiff: 4,
      rewash: { isRewash: true },
      payment: { isPaid: false, amount: 0, method: 'UPI' },
    },
  ];
  const res = receiptTotals(rows, { from: '2026-12-29', to: '2026-12-29' });
  assert.equal(res.pickedUp, 4);
  assert.equal(res.received, 3);
  assert.equal(res.awaiting, 1);
  assert.equal(res.mismatched, 1);
  assert.equal(res.missingBags, 1);
  assert.equal(res.collected, 900);
  assert.equal(res.collectedUpi, 500);
  assert.equal(res.collectedCash, 400);
  assert.equal(res.due, 300);
});

test('isTestOrderLike detects QA/test markers cleanly without false positives', () => {
  assert.equal(isTestOrderLike({ customerName: 'Test User' }), true);
  assert.equal(isTestOrderLike({ isTestOrder: true, customerName: 'Asha Rao' }), true);
  assert.equal(isTestOrderLike({ customerName: 'Asha Rao', notes: 'Regular laundry' }), false);
});

test('actualDeliveredDayOf extracts IST delivery day accurately', () => {
  const day = actualDeliveredDayOf({ deliveredAt: '2026-12-28T19:00:00Z' });
  assert.equal(day, '2026-12-29');
});

// 5. managerExplainers.js completeness & schema invariants
const REQUIRED_GROUPS = [
  'overview',
  'orders',
  'dispatch',
  'floor',
  'delays_issues',
  'team_live',
  'b2b',
  'workbench',
  'inventory',
];

for (const groupId of REQUIRED_GROUPS) {
  test(`managerExplainers includes group "${groupId}" with valid items`, () => {
    const group = MANAGER_EXPLAINERS[groupId];
    assert.ok(group, `missing group ${groupId}`);
    assert.ok(group.tabLabel.length > 0);
    assert.ok(group.summary.length > 0);
    assert.ok(Array.isArray(group.items) && group.items.length > 0);
    for (const item of group.items) {
      assert.ok(item.id && item.title && item.formula && item.algorithm, `incomplete item in ${groupId}`);
      assert.equal(getExplainerItem(groupId, item.id)?.id, item.id);
    }
  });
}

test('managerExplainers has unique item ids across all groups and exposes array', () => {
  assert.equal(MANAGER_EXPLAINER_GROUPS.length, REQUIRED_GROUPS.length);
  const seen = new Set();
  for (const g of MANAGER_EXPLAINER_GROUPS) {
    for (const item of g.items) {
      assert.equal(seen.has(item.id), false, `duplicate explainer id: ${item.id}`);
      seen.add(item.id);
    }
  }
  assert.equal(getExplainerItem('nope', 'nope'), null);
});
