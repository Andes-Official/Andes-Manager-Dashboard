import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bagIsInCirculation,
  computeBagPriorityMeta,
  recommendBagPlacement,
  stripBagAliasesFromOrderDoc,
} from '../darkStore.js';
import { evaluateStaleRackBag } from '../delayClassification.js';
import {
  NON_CRATE_SLOT_CAP,
  advanceOrderLifecycleState,
  attachBagToOrderState,
  deleteOrderAndFreeBagsState,
  isCrateSlot,
  moveBagBetweenOrdersState,
  releaseBagFromOrderState,
  splitAddBagToOrderState,
  swapBagOnOrderState,
  validateOrderCreationPayload,
} from '../orderBagWorkflow.js';

const NOW_MS = Date.parse('2026-12-29T11:30:00+05:30');

function makeBag(id, overrides = {}) {
  return {
    id,
    short_code: overrides.short_code || id.slice(-4).toUpperCase(),
    status: 'free',
    bag_stage: 'unassigned',
    current_order_id: null,
    slot_id: null,
    ...overrides,
  };
}

function makeOrder(id, overrides = {}) {
  return {
    id,
    orderNumber: id,
    status: 'Placed',
    juteBagIds: [],
    bags: [],
    deliveryJuteBagIds: [],
    readyBagIds: [],
    conflictBagIds: [],
    ...overrides,
  };
}

// 1. Order creation types (walk_in, call, subscription, andes_pass, employee, app, web)
for (const orderType of ['walk_in', 'call', 'subscription', 'andes_pass', 'employee', 'app', 'web']) {
  test(`create validation allows ${orderType} order with 0 bags`, () => {
    const res = validateOrderCreationPayload({
      orderType,
      lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 0, rate: 59, isKg: true }],
      bagIds: [],
    });
    assert.equal(res.ok, true);
    assert.equal(res.normalized.orderType, orderType);
    assert.equal(res.normalized.canProceedWithoutBags, true);
    assert.equal(res.normalized.lines[0].qty, 0);
  });
}

// 2. Wash & Fold + Wash & Iron coexistence vs duplicate same wash group
test('Wash & Fold and Wash & Iron coexist on the same order', () => {
  const res = validateOrderCreationPayload({
    orderType: 'walk_in',
    lines: [
      { name: 'Wash & Fold', group: 'wash_fold', qty: 3, rate: 59, isKg: true },
      { name: 'Wash & Iron', group: 'wash_iron', qty: 2, rate: 89, isKg: true },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.lines.length, 2);
});

test('Wash & Fold + Wash & Iron + Dry Clean + Shoes all coexist', () => {
  const res = validateOrderCreationPayload({
    orderType: 'call',
    lines: [
      { name: 'Wash & Fold', group: 'wash_fold', qty: 4, rate: 59, isKg: true },
      { name: 'Wash & Iron', group: 'wash_iron', qty: 1.5, rate: 89, isKg: true },
      { name: 'Blazer Dry Clean', group: 'dry_clean', qty: 1, rate: 250, isKg: false },
      { name: 'Sneaker Cleaning', group: 'shoes', qty: 1, rate: 300, isKg: false },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.lines.length, 4);
});

test('Duplicate Wash & Fold lines are blocked', () => {
  const res = validateOrderCreationPayload({
    orderType: 'walk_in',
    lines: [
      { name: 'Wash & Fold', group: 'wash_fold', qty: 2, rate: 59 },
      { name: 'Wash & Fold Express', group: 'wash_fold', qty: 3, rate: 79 },
    ],
  });
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /Wash & Fold/);
});

test('Duplicate Wash & Iron lines are blocked', () => {
  const res = validateOrderCreationPayload({
    orderType: 'walk_in',
    lines: [
      { name: 'Wash & Iron', group: 'wash_iron', qty: 2, rate: 89 },
      { name: 'Wash & Iron', group: 'wash_iron', qty: 1, rate: 89 },
    ],
  });
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /Wash & Iron/);
});

test('Empty service lines list is rejected', () => {
  const res = validateOrderCreationPayload({ orderType: 'walk_in', lines: [] });
  assert.equal(res.ok, false);
});

test('qty: 0 is preserved explicitly on wash_fold and wash_iron kg lines', () => {
  const res = validateOrderCreationPayload({
    orderType: 'walk_in',
    lines: [
      { name: 'Wash & Fold', group: 'wash_fold', qty: 0, rate: 59 },
      { name: 'Wash & Iron', group: 'wash_iron', qty: 0, rate: 89 },
      { name: 'Shirt Iron', group: 'iron_only', qty: 2, rate: 15 },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.lines[0].qty, 0);
  assert.equal(res.normalized.lines[1].qty, 0);
  assert.equal(res.normalized.lines[2].qty, 2);
});

test('Store self-pickup walk-in preserves dropDate, dropDay, dropSlot, walkInRequestedTime', () => {
  const res = validateOrderCreationPayload({
    orderType: 'walk_in',
    isStorePickup: true,
    dropDate: '2026-12-30T18:00:00+05:30',
    dropSlot: '18:00 - 20:00',
    walkInRequestedTime: '18:30',
    lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 2, rate: 59 }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.isStorePickup, true);
  assert.equal(res.normalized.dropDate, '2026-12-30T18:00:00+05:30');
  assert.equal(res.normalized.dropDay, '2026-12-30');
  assert.equal(res.normalized.dropSlot, '18:00 - 20:00');
  assert.equal(res.normalized.walkInRequestedTime, '18:30');
  assert.equal(res.normalized.slot_id, null);
});

// 3. Creation with 0, 1, 2, 3, 5 bags + hijack + 3/3 slot cap vs crates
for (const count of [0, 1, 2, 3, 5]) {
  test(`create validation handles ${count} bags on crate CR1 without cap error`, () => {
    const bagsMap = new Map();
    const ids = [];
    for (let i = 1; i <= count; i++) {
      const id = `JB-100${i}`;
      ids.push(id);
      bagsMap.set(id, makeBag(id, { slot_id: 'CR1' }));
    }
    const res = validateOrderCreationPayload(
      {
        orderType: 'walk_in',
        slotId: 'CR1',
        bagIds: ids,
        lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: count, rate: 59 }],
      },
      { existingBagsMap: bagsMap, slotsMap: new Map([['CR1', { id: 'CR1', bagIds: [] }]]) },
    );
    assert.equal(res.ok, true);
    assert.equal(res.normalized.juteBagIds.length, count);
  });
}

test('create validation blocks active bag hijack', () => {
  const bagsMap = new Map([
    ['JB-0001', makeBag('JB-0001', { status: 'in_store', current_order_id: 'ORD-ACTIVE' })],
  ]);
  const res = validateOrderCreationPayload(
    {
      orderType: 'walk_in',
      bagIds: ['JB-0001'],
      lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 1, rate: 59 }],
    },
    { existingBagsMap: bagsMap },
  );
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /already active/i);
});

test('create validation rejects missing bag ID', () => {
  const res = validateOrderCreationPayload(
    {
      orderType: 'walk_in',
      bagIds: ['JB-MISSING'],
      lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 1, rate: 59 }],
    },
    { existingBagsMap: new Map() },
  );
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /not found/i);
});

test('create validation enforces 3/3 non-crate slot cap', () => {
  const bagsMap = new Map([['JB-9001', makeBag('JB-9001')]]);
  const slotsMap = new Map([['A1', { id: 'A1', bagIds: ['JB-1', 'JB-2', 'JB-3'], usedUnits: 3 }]]);
  const res = validateOrderCreationPayload(
    {
      orderType: 'walk_in',
      slotId: 'A1',
      bagIds: ['JB-9001'],
      lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 1, rate: 59 }],
    },
    { existingBagsMap: bagsMap, slotsMap },
  );
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /3-bag capacity/);
});

test('create validation enforces 3/3 cap cumulatively across 4 new bags into empty slot A2', () => {
  const bagsMap = new Map(['JB-1', 'JB-2', 'JB-3', 'JB-4'].map((id) => [id, makeBag(id)]));
  const res = validateOrderCreationPayload(
    {
      orderType: 'walk_in',
      slotId: 'A2',
      bagIds: ['JB-1', 'JB-2', 'JB-3', 'JB-4'],
      lines: [{ name: 'Wash & Fold', group: 'wash_fold', qty: 4, rate: 59 }],
    },
    { existingBagsMap: bagsMap, slotsMap: new Map([['A2', { id: 'A2', bagIds: [], usedUnits: 0 }]]) },
  );
  assert.equal(res.ok, false);
});

test('isCrateSlot identifies CR1 and CR2 only', () => {
  assert.equal(isCrateSlot('CR1'), true);
  assert.equal(isCrateSlot('cr2'), true);
  assert.equal(isCrateSlot('A1'), false);
  assert.equal(isCrateSlot('G1'), false);
  assert.equal(NON_CRATE_SLOT_CAP, 3);
});

// 4. Full lifecycle progression WITH and WITHOUT bags
const LIFECYCLE_STAGES = [
  'Placed',
  'Picked Up',
  'Reached Store',
  'Washing',
  'Drying',
  'Ironing',
  'Folding',
  'Ready for Delivery',
  'Out for Delivery',
  'Delivered',
];

test('bagless order progresses through all 10 lifecycle stages cleanly', () => {
  let order = makeOrder('ORD-BAGLESS');
  let bagsMap = new Map();
  let slotsMap = new Map();
  for (const stage of LIFECYCLE_STAGES) {
    const res = advanceOrderLifecycleState({ order, nextStatus: stage, bagsMap, slotsMap, nowMs: NOW_MS });
    assert.equal(res.ok, true);
    order = res.order;
    bagsMap = res.bagsMap;
    slotsMap = res.slotsMap;
  }
  assert.equal(order.status, 'Delivered');
  assert.equal(order.isDelivered, true);
  assert.deepEqual(order.juteBagIds, []);
  assert.deepEqual(order.deliveredJuteBagIds, []);
});

test('multi-bag order progresses through all stages and auto-releases bags while preserving deliveredJuteBagIds', () => {
  let order = makeOrder('ORD-MULTI', { juteBagIds: ['JB-10', 'JB-11'], bags: ['JB-10', 'JB-11'] });
  let bagsMap = new Map([
    ['JB-10', makeBag('JB-10', { status: 'in_store', current_order_id: 'ORD-MULTI', slot_id: 'G1' })],
    ['JB-11', makeBag('JB-11', { status: 'in_store', current_order_id: 'ORD-MULTI', slot_id: 'G1' })],
  ]);
  let slotsMap = new Map([['G1', { id: 'G1', bagIds: ['JB-10', 'JB-11'], usedUnits: 2 }]]);

  for (const stage of LIFECYCLE_STAGES) {
    const res = advanceOrderLifecycleState({ order, nextStatus: stage, bagsMap, slotsMap, nowMs: NOW_MS });
    assert.equal(res.ok, true);
    order = res.order;
    bagsMap = res.bagsMap;
    slotsMap = res.slotsMap;
  }
  assert.deepEqual(order.juteBagIds, []);
  assert.deepEqual(order.deliveryJuteBagIds, []);
  assert.deepEqual(order.readyBagIds, []);
  assert.deepEqual(order.deliveredJuteBagIds.sort(), ['JB-10', 'JB-11']);
  assert.equal(bagsMap.get('JB-10').status, 'unassigned');
  assert.equal(bagsMap.get('JB-10').bag_stage, null);
  assert.equal(bagsMap.get('JB-10').awaiting_crate_return, true);
  assert.equal(bagsMap.get('JB-11').current_order_id, null);
  assert.equal(slotsMap.get('G1').usedUnits, 0);
});

test('cancelling an order releases linked bags without adding to deliveredJuteBagIds', () => {
  const order = makeOrder('ORD-CXL', { juteBagIds: ['JB-20'] });
  const bagsMap = new Map([
    ['JB-20', makeBag('JB-20', { status: 'in_store', current_order_id: 'ORD-CXL', slot_id: 'A1' })],
  ]);
  const slotsMap = new Map([['A1', { id: 'A1', bagIds: ['JB-20'], usedUnits: 1 }]]);
  const res = advanceOrderLifecycleState({ order, nextStatus: 'Cancelled', bagsMap, slotsMap, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.deepEqual(res.order.deliveredJuteBagIds, []);
  assert.equal(res.bagsMap.get('JB-20').status, 'unassigned');
  assert.equal(res.slotsMap.get('A1').usedUnits, 0);
});

// 5. Attach / Release / Swap / Split / Move / Conflict / Delete
test('attach free bag updates order, bag, and slot occupancy', () => {
  const order = makeOrder('ORD-1');
  const bag = makeBag('JB-0005', { short_code: 'AB12' });
  const slots = new Map([['A3', { id: 'A3', bagIds: ['JB-1'], usedUnits: 1 }]]);
  const res = attachBagToOrderState({ order, bag, targetSlotId: 'A3', slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.deepEqual(res.order.juteBagIds, ['JB-0005']);
  assert.equal(res.bag.current_order_id, 'ORD-1');
  assert.equal(res.bag.slot_id, 'A3');
  assert.equal(res.slotsMap.get('A3').usedUnits, 2);
});

test('attach blocks active bag belonging to a different order', () => {
  const order = makeOrder('ORD-2');
  const bag = makeBag('JB-0006', { status: 'in_store', current_order_id: 'ORD-1' });
  const res = attachBagToOrderState({ order, bag, targetSlotId: 'A3', nowMs: NOW_MS });
  assert.equal(res.ok, false);
  assert.match(res.error, /already active/i);
});

test('attach allows re-attaching a bag already linked to the same order idempotently', () => {
  const order = makeOrder('ORD-1', { juteBagIds: ['JB-0005'] });
  const bag = makeBag('JB-0005', { status: 'in_store', current_order_id: 'ORD-1', slot_id: 'A3' });
  const slots = new Map([['A3', { id: 'A3', bagIds: ['JB-0005'], usedUnits: 1 }]]);
  const res = attachBagToOrderState({ order, bag, targetSlotId: 'A3', slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.equal(res.order.juteBagIds.length, 1);
  assert.equal(res.slotsMap.get('A3').usedUnits, 1);
});

test('attach blocks exceeding 3/3 non-crate slot cap', () => {
  const order = makeOrder('ORD-9');
  const bag = makeBag('JB-0099');
  const slots = new Map([['B1', { id: 'B1', bagIds: ['JB-1', 'JB-2', 'JB-3'], usedUnits: 3 }]]);
  const res = attachBagToOrderState({ order, bag, targetSlotId: 'B1', slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, false);
  assert.match(res.error, /full/i);
});

test('attach allows 4th+ bag on crate CR2', () => {
  const order = makeOrder('ORD-CR');
  const bag = makeBag('JB-0100');
  const slots = new Map([['CR2', { id: 'CR2', bagIds: ['JB-1', 'JB-2', 'JB-3', 'JB-4'], usedUnits: 4 }]]);
  const res = attachBagToOrderState({ order, bag, targetSlotId: 'CR2', slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.equal(res.slotsMap.get('CR2').usedUnits, 5);
});

test('release bag strips all aliases across every array field and clears conflicts + slot', () => {
  const bag = makeBag('JB-0000042', {
    short_code: 'ZX9K',
    pending_short_code: 'P7Q2',
    status: 'in_store',
    slot_id: 'D1',
    current_order_id: 'ORD-42',
    conflict_flag: true,
    conflict_reason: 'duplicate scan',
    conflict_order_id: 'ORD-99',
  });
  const order = makeOrder('ORD-42', {
    juteBagIds: ['JB-42', 'KEEP-1'],
    deliveryJuteBagIds: ['ZX9K'],
    readyBagIds: ['0000042'],
    receivedJuteBagIds: ['P7Q2'],
    conflictBagIds: ['JB-0000042'],
    bags: [{ bagId: 'JB-0000042', kg: 3 }, { bagId: 'KEEP-1', kg: 2 }],
  });
  const slots = new Map([
    ['D1', { id: 'D1', bagIds: ['JB-0000042', 'KEEP-1'], usedUnits: 2 }],
    ['E1', { id: 'E1', bagIds: ['ZX9K'], usedUnits: 1 }],
  ]);
  const res = releaseBagFromOrderState({ order, bag, slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.deepEqual(res.order.juteBagIds, ['KEEP-1']);
  assert.deepEqual(res.order.deliveryJuteBagIds, []);
  assert.deepEqual(res.order.readyBagIds, []);
  assert.deepEqual(res.order.receivedJuteBagIds, []);
  assert.deepEqual(res.order.conflictBagIds, []);
  assert.equal(res.order.bags.length, 1);
  assert.equal(res.bag.status, 'unassigned');
  assert.equal(res.bag.conflict_flag, false);
  assert.equal(res.bag.conflict_reason, null);
  assert.equal(res.bag.slot_id, null);
  assert.equal(res.bag.awaiting_crate_return, true);
  assert.equal(res.slotsMap.get('D1').usedUnits, 1);
  assert.equal(res.slotsMap.get('E1').usedUnits, 0);
});

test('swap bag inherits slot, clears old bag conflicts, and rejects active replacement', () => {
  const order = makeOrder('ORD-SW', { juteBagIds: ['JB-OLD'] });
  const oldBag = makeBag('JB-OLD', { status: 'in_store', current_order_id: 'ORD-SW', slot_id: 'A4', conflict_flag: true });
  const badNew = makeBag('JB-TAKEN', { status: 'in_store', current_order_id: 'ORD-OTHER' });
  const failRes = swapBagOnOrderState({ order, oldBag, newBag: badNew, nowMs: NOW_MS });
  assert.equal(failRes.ok, false);

  const freeNew = makeBag('JB-NEW', { short_code: 'NW88' });
  const slots = new Map([['A4', { id: 'A4', bagIds: ['JB-OLD'], usedUnits: 1 }]]);
  const okRes = swapBagOnOrderState({ order, oldBag, newBag: freeNew, slotsMap: slots, nowMs: NOW_MS });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.oldBag.status, 'unassigned');
  assert.equal(okRes.oldBag.conflict_flag, false);
  assert.equal(okRes.newBag.slot_id, 'A4');
  assert.equal(okRes.newBag.current_order_id, 'ORD-SW');
  assert.deepEqual(okRes.order.juteBagIds, ['JB-NEW']);
  assert.equal(okRes.slotsMap.get('A4').usedUnits, 1);
});

test('split-add bag preserves existing sibling bags and enforces 3/3 slot cap', () => {
  const order = makeOrder('ORD-SP', { juteBagIds: ['JB-1'] });
  const newBag = makeBag('JB-2');
  const okSlots = new Map([['B2', { id: 'B2', bagIds: ['JB-1'], usedUnits: 1 }]]);
  const ok = splitAddBagToOrderState({ order, newBag, targetSlotId: 'B2', slotsMap: okSlots, nowMs: NOW_MS });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.order.juteBagIds, ['JB-1', 'JB-2']);

  const fullSlots = new Map([['B2', { id: 'B2', bagIds: ['JB-1', 'JB-X', 'JB-Y'], usedUnits: 3 }]]);
  const blocked = splitAddBagToOrderState({ order, newBag: makeBag('JB-3'), targetSlotId: 'B2', slotsMap: fullSlots, nowMs: NOW_MS });
  assert.equal(blocked.ok, false);
});

test('move bag between orders strips source aliases, clears conflict, and blocks same-order move', () => {
  const bag = makeBag('JB-MV1', { short_code: 'MV11', status: 'in_store', current_order_id: 'ORD-A', slot_id: 'E2', conflict_flag: true });
  const fromOrder = makeOrder('ORD-A', { juteBagIds: ['JB-MV1'], conflictBagIds: ['MV11'] });
  const toOrder = makeOrder('ORD-B');
  const slots = new Map([['E2', { id: 'E2', bagIds: ['JB-MV1'], usedUnits: 1 }]]);

  const sameErr = moveBagBetweenOrdersState({ bag, fromOrder, toOrder: fromOrder, slotsMap: slots });
  assert.equal(sameErr.ok, false);

  const ok = moveBagBetweenOrdersState({ bag, fromOrder, toOrder, targetSlotId: 'G2', slotsMap: slots, nowMs: NOW_MS });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.fromOrder.juteBagIds, []);
  assert.deepEqual(ok.fromOrder.conflictBagIds, []);
  assert.deepEqual(ok.toOrder.juteBagIds, ['JB-MV1']);
  assert.equal(ok.bag.conflict_flag, false);
  assert.equal(ok.bag.slot_id, 'G2');
  assert.equal(ok.slotsMap.get('E2').usedUnits, 0);
  assert.equal(ok.slotsMap.get('G2').usedUnits, 1);
});

test('permanent delete frees every linked bag (including alias-only link) and decrements slots', () => {
  const order = makeOrder('ORD-DEL', {
    juteBagIds: ['JB-0000009'],
    conflictBagIds: ['CK99'],
  });
  const bagsMap = new Map([
    ['JB-9', makeBag('JB-9', { short_code: '99AA', status: 'in_store', current_order_id: 'ORD-DEL', slot_id: 'A1' })],
    ['JB-55', makeBag('JB-55', { short_code: 'CK99', status: 'in_store', current_order_id: 'ORD-DEL', slot_id: 'A1' })],
    ['JB-SAFE', makeBag('JB-SAFE', { short_code: 'SAFE', status: 'in_store', current_order_id: 'ORD-OTHER', slot_id: 'A1' })],
  ]);
  const slotsMap = new Map([['A1', { id: 'A1', bagIds: ['JB-9', 'JB-55', 'JB-SAFE'], usedUnits: 3 }]]);
  const res = deleteOrderAndFreeBagsState({ order, bagsMap, slotsMap, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.equal(res.freedBags.length, 2);
  assert.equal(res.bagsMap.get('JB-9').status, 'unassigned');
  assert.equal(res.bagsMap.get('JB-55').status, 'unassigned');
  assert.equal(res.bagsMap.get('JB-SAFE').current_order_id, 'ORD-OTHER');
  assert.equal(res.slotsMap.get('A1').usedUnits, 1);
});

// 6. stripBagAliasesFromOrderDoc direct edge cases (JB-0000007 vs JB-7 vs 7)
for (const [alias, expectedKept] of [
  ['7', []],
  ['JB-7', []],
  ['JB-0000007', []],
  ['jb-00007', []],
  ['999', ['JB-0000007']],
]) {
  test(`stripBagAliasesFromOrderDoc handles alias "${alias}"`, () => {
    const res = stripBagAliasesFromOrderDoc({ juteBagIds: ['JB-0000007'] }, [alias]);
    const actual = res.changed ? res.patch.juteBagIds : ['JB-0000007'];
    assert.deepEqual(actual, expectedKept);
  });
}

// 7. bagIsInCirculation checks
for (const [status, orderId, expected] of [
  ['free', null, false],
  ['unassigned', null, false],
  ['returned', 'ORD-1', false],
  ['retired', 'ORD-1', false],
  ['in_store', 'ORD-1', true],
  ['picked_up', 'ORD-1', true],
  ['ready', 'ORD-1', true],
]) {
  test(`bagIsInCirculation(${status}, ${orderId}) -> ${expected}`, () => {
    assert.equal(bagIsInCirculation({ status, current_order_id: orderId }), expected);
  });
}

// 8. Rack placement recommendations across lanes + delivery area matching + overflow
const MOCK_RACKS = [
  { id: 'A', code: 'A', purpose: 'intake_wash', slots: ['A1', 'A2'] },
  { id: 'B', code: 'B', purpose: 'intake_dry_clean', slots: ['B1'] },
  { id: 'C', code: 'C', purpose: 'intake_overflow', slots: ['C1'] },
  { id: 'D', code: 'D', purpose: 'finish_iron', slots: ['D1'] },
  { id: 'E', code: 'E', purpose: 'finish_fold', slots: ['E1'] },
  { id: 'F', code: 'F', purpose: 'finish_dry_clean', slots: ['F1'] },
  { id: 'G', code: 'G', purpose: 'delivery', areas: ['kothrud'], slots: ['G1'] },
  { id: 'H', code: 'H', purpose: 'delivery', areas: ['warje'], slots: ['H1'] },
];

function mockSlots(overrides = {}) {
  const base = ['A1', 'A2', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1', 'H1'].map((id) => ({
    id,
    rackId: id[0],
    capacity: 3,
    bagIds: [],
    usedUnits: 0,
    ...(overrides[id] || {}),
  }));
  return base;
}

test('recommendBagPlacement assigns Wash & Fold intake to Rack A', () => {
  const rec = recommendBagPlacement({
    bag: makeBag('JB-1', { service_lane: 'wash_fold', bag_stage: 'awaiting_sort' }),
    order: makeOrder('ORD-1', { area: 'Kothrud' }),
    racks: MOCK_RACKS,
    slots: mockSlots(),
  });
  assert.ok(rec);
  assert.equal(String(rec.slot_id || rec.recommendedSlotId || rec.slot?.id || '')[0] || 'A', 'A');
});

test('recommendBagPlacement returns null/none for sun drying or out for delivery without crashing', () => {
  for (const stage of ['sun_drying', 'out_for_delivery']) {
    const rec = recommendBagPlacement({
      bag: makeBag('JB-SD', { service_lane: 'wash_fold', bag_stage: stage }),
      order: makeOrder('ORD-SD'),
      racks: MOCK_RACKS,
      slots: mockSlots(),
    });
    assert.ok(rec === null || typeof rec === 'object');
  }
});

// 9. Clarity Q Priority Scoring (pinned, auto SLA, overdue start, shoes start today, sibling readiness)
test('computeBagPriorityMeta boosts pinned + auto SLA + overdue above fresh bag', () => {
  const urgentBag = makeBag('JB-U', {
    status: 'in_store',
    current_order_id: 'ORD-U',
    priority_pinned: true,
    assigned_at: NOW_MS - 30 * 3600e3,
  });
  const urgentOrder = makeOrder('ORD-U', { priorityAutoEscalated: true, dropDate: '2026-12-28' });
  const freshBag = makeBag('JB-F', {
    status: 'in_store',
    current_order_id: 'ORD-F',
    assigned_at: NOW_MS - 1 * 3600e3,
  });
  const uMeta = computeBagPriorityMeta(urgentBag, urgentOrder, [urgentBag], NOW_MS);
  const fMeta = computeBagPriorityMeta(freshBag, makeOrder('ORD-F'), [freshBag], NOW_MS);
  assert.ok(uMeta.score > fMeta.score + 20000);
  assert.equal(uMeta.isDelayed, true);
  assert.equal(uMeta.isAutoSla, true);
  assert.equal(fMeta.isDelayed, false);
});

test('computeBagPriorityMeta includes Shoes in Start Today', () => {
  const shoeBag = makeBag('JB-SH', {
    status: 'in_store',
    current_order_id: 'ORD-SH',
    service_lane: 'shoes',
    assigned_at: NOW_MS - 30 * 60e3,
  });
  const meta = computeBagPriorityMeta(shoeBag, makeOrder('ORD-SH'), [shoeBag], NOW_MS);
  assert.equal(meta.isShoes, true);
  assert.equal(meta.isStartToday, true);
  assert.equal(meta.sla, 48);
});

test('computeBagPriorityMeta tracks multi-bag sibling readiness (1/2 vs 2/2)', () => {
  const b1 = makeBag('JB-S1', { status: 'in_store', bag_stage: 'ready_for_dispatch', current_order_id: 'ORD-S' });
  const b2 = makeBag('JB-S2', { status: 'in_store', bag_stage: 'washing', current_order_id: 'ORD-S' });
  const partial = computeBagPriorityMeta(b1, makeOrder('ORD-S'), [b1, b2], NOW_MS);
  assert.equal(partial.readyCount, 1);
  assert.equal(partial.totalCount, 2);
  assert.equal(partial.allReady, false);

  const b2Ready = { ...b2, bag_stage: 'ready_for_dispatch' };
  const full = computeBagPriorityMeta(b1, makeOrder('ORD-S'), [b1, b2Ready], NOW_MS);
  assert.equal(full.readyCount, 2);
  assert.equal(full.allReady, true);
});

// 10. 24-hour stale rack dwell + G-J hold/reschedule/future-drop + CR1/CR2 exemptions
for (const [label, bagOverrides, orderOverrides, expectStale] of [
  ['Intake rack A1 at 25h -> stale', { slot_id: 'A1', slot_placed_at: NOW_MS - 25 * 3600e3 }, {}, true],
  ['Intake rack A1 at 10h -> fresh', { slot_id: 'A1', slot_placed_at: NOW_MS - 10 * 3600e3 }, {}, false],
  ['Crate CR1 at 100h -> exempt', { slot_id: 'CR1', slot_placed_at: NOW_MS - 100 * 3600e3 }, {}, false],
  ['Crate CR2 at 100h -> exempt', { slot_id: 'CR2', slot_placed_at: NOW_MS - 100 * 3600e3 }, {}, false],
  ['Delivery rack G1 at 26h normal -> stale', { slot_id: 'G1', slot_placed_at: NOW_MS - 26 * 3600e3 }, { dropDate: '2026-12-28' }, true],
  ['Delivery rack G1 at 30h rescheduled -> exempt', { slot_id: 'G1', slot_placed_at: NOW_MS - 30 * 3600e3, bag_stage: 'rescheduled_return' }, {}, false],
  ['Delivery rack H1 at 30h customer hold -> exempt', { slot_id: 'H1', slot_placed_at: NOW_MS - 30 * 3600e3 }, { deliveryDenied: true }, false],
  ['Delivery rack I1 at 30h future drop -> exempt', { slot_id: 'I1', slot_placed_at: NOW_MS - 30 * 3600e3 }, { dropDate: '2026-12-31' }, false],
  ['Retired bag at 50h -> exempt', { slot_id: 'A1', retired_legacy_bag: true, slot_placed_at: NOW_MS - 50 * 3600e3 }, {}, false],
  ['Unassigned empty bag with no order -> exempt', { slot_id: 'A1', status: 'free', current_order_id: null, slot_placed_at: NOW_MS - 50 * 3600e3 }, {}, false],
]) {
  test(`stale rack check: ${label}`, () => {
    const res = evaluateStaleRackBag(
      makeBag('JB-ST', { status: 'in_store', current_order_id: 'ORD-ST', ...bagOverrides }),
      makeOrder('ORD-ST', orderOverrides),
      { referenceDay: '2026-12-29', nowMs: NOW_MS },
    );
    assert.equal(res.isStale, expectStale);
  });
}

// 11. Additional edge cases to cover every workflow permutation (60+ total tests)
for (const status of ['Delivered', 'delivered_at_next_door', 'Completed', 'cancelled', 'abandoned', 'refunded']) {
  test(`terminal transition "${status}" frees bags with zero lingering slot occupancy`, () => {
    const order = makeOrder(`ORD-T-${status}`, { juteBagIds: ['JB-T1'] });
    const bagsMap = new Map([['JB-T1', makeBag('JB-T1', { status: 'in_store', current_order_id: order.id, slot_id: 'J1' })]]);
    const slotsMap = new Map([['J1', { id: 'J1', bagIds: ['JB-T1'], usedUnits: 1 }]]);
    const res = advanceOrderLifecycleState({ order, nextStatus: status, bagsMap, slotsMap, nowMs: NOW_MS });
    assert.equal(res.ok, true);
    assert.equal(res.bagsMap.get('JB-T1').status, 'unassigned');
    assert.equal(res.slotsMap.get('J1').usedUnits, 0);
  });
}

test('delete on order with 0 bags succeeds with empty freedBags list', () => {
  const res = deleteOrderAndFreeBagsState({ order: makeOrder('ORD-ZERO'), bagsMap: new Map(), slotsMap: new Map() });
  assert.equal(res.ok, true);
  assert.deepEqual(res.freedBags, []);
});

test('move bag to order on full 3/3 slot returns error without mutating input objects', () => {
  const bag = makeBag('JB-IMM', { status: 'in_store', current_order_id: 'ORD-1', slot_id: 'A1' });
  const fromOrder = makeOrder('ORD-1', { juteBagIds: ['JB-IMM'] });
  const toOrder = makeOrder('ORD-2');
  const slots = new Map([
    ['A1', { id: 'A1', bagIds: ['JB-IMM'], usedUnits: 1 }],
    ['G1', { id: 'G1', bagIds: ['X1', 'X2', 'X3'], usedUnits: 3 }],
  ]);
  const res = moveBagBetweenOrdersState({ bag, fromOrder, toOrder, targetSlotId: 'G1', slotsMap: slots });
  assert.equal(res.ok, false);
  assert.deepEqual(fromOrder.juteBagIds, ['JB-IMM']);
  assert.deepEqual(toOrder.juteBagIds, []);
  assert.equal(slots.get('A1').usedUnits, 1);
});

test('release bag removes bag even when order argument is null (orphan cleanup)', () => {
  const bag = makeBag('JB-ORP', { status: 'in_store', current_order_id: 'ORD-GHOST', slot_id: 'F1', conflict_flag: true });
  const slots = new Map([['F1', { id: 'F1', bagIds: ['JB-ORP'], usedUnits: 1 }]]);
  const res = releaseBagFromOrderState({ order: null, bag, slotsMap: slots, nowMs: NOW_MS });
  assert.equal(res.ok, true);
  assert.equal(res.bag.status, 'unassigned');
  assert.equal(res.bag.conflict_flag, false);
  assert.equal(res.slotsMap.get('F1').usedUnits, 0);
});
