import test from 'node:test';
import assert from 'node:assert/strict';
import { extractWorkbenchLines, serializeWorkbenchLines } from '../workbenchLines.js';
import { analyzeOrderManualEditConsequences } from '../manualEditConsequences.js';
import { partitionRangeOrders, stageOf } from '../orders.js';

const groupFromName = (name) => {
  const k = String(name || '').toLowerCase();
  if (k.includes('wash') && k.includes('iron')) return 'wash_iron';
  if (k.includes('wash')) return 'wash_fold';
  if (k.includes('dry')) return 'dry_clean';
  if (k.includes('shoe') || k.includes('bag')) return 'shoes_bags';
  return 'iron';
};

const lookupCatalogRate = (_name, isKg) => (isKg ? 59 : 10);

test('extractWorkbenchLines preserves Wash & Fold clothesCount + Hanky (12 pcs, never 2 pcs)', () => {
  const lines = extractWorkbenchLines(
    { services: ['Wash & Fold', 'Hanky'], clothesCount: 11, clothesWeightKg: 0 },
    null,
    {},
    { groupFromName, lookupCatalogRate },
  );
  assert.equal(lines.length, 2);
  assert.equal(lines.find((l) => l.name === 'Wash & Fold').qty, 11);
  assert.equal(lines.find((l) => l.name === 'Hanky').qty, 1);
  assert.equal(lines.reduce((s, l) => s + l.qty, 0), 12);
});

test('extractWorkbenchLines preserves serviceClothesCount and perKgDetails counts', () => {
  const fromMap = extractWorkbenchLines(
    { services: ['Wash & Fold', 'Hanky'], serviceClothesCount: { 'Wash & Fold': 11, Hanky: 1 } },
    null,
    {},
    { groupFromName, lookupCatalogRate },
  );
  assert.equal(fromMap.reduce((s, l) => s + l.qty, 0), 12);

  const fromKgDetails = extractWorkbenchLines(
    {
      perKgDetails: { 'Wash & Fold': { count: 9, weight: 3.4, rate: 59 } },
      extraServices: [{ name: 'Iron', quantity: 2, rate: 10 }],
    },
    null,
    {},
    { groupFromName, lookupCatalogRate },
  );
  assert.equal(fromKgDetails.reduce((s, l) => s + l.qty, 0), 11);
  assert.equal(fromKgDetails.find((l) => l.name === 'Wash & Fold').kg, 3.4);
});

test('serializeWorkbenchLines ignores line ordering/uid and flags real quantity edits', () => {
  const a = [
    { uid: '1', name: 'Wash & Fold', group: 'wash_fold', isKg: true, kg: 0, qty: 11, rate: 59 },
    { uid: '2', name: 'Hanky', group: 'iron', isKg: false, kg: 0, qty: 1, rate: 9 },
  ];
  const b = [
    { uid: '9', name: 'Hanky', group: 'iron', isKg: false, kg: 0, qty: 1, rate: 9 },
    { uid: '8', name: 'Wash & Fold', group: 'wash_fold', isKg: true, kg: 0, qty: 11, rate: 59 },
  ];
  const c = [
    { uid: '1', name: 'Wash & Fold', group: 'wash_fold', isKg: true, kg: 0, qty: 10, rate: 59 },
    { uid: '2', name: 'Hanky', group: 'iron', isKg: false, kg: 0, qty: 1, rate: 9 },
  ];
  assert.equal(serializeWorkbenchLines(a), serializeWorkbenchLines(b));
  assert.notEqual(serializeWorkbenchLines(a), serializeWorkbenchLines(c));
});

test('analyzeOrderManualEditConsequences omits phantom item diff when itemsChanged=false', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { status: 'pending', clothesCount: 11, totalCost: 39, paymentStatus: 'pending' },
    draft: { status: 'delivered', itemsChanged: false },
    context: 'order',
  });
  assert.equal(impact.hasChanges, true);
  assert.deepEqual(impact.diffs.map((d) => d.label), ['Order Status']);
});

test('partitionRangeOrders surfaces active subscription orders under All when none are placed', () => {
  const rows = [
    {
      id: 'sub1',
      status: 'order picked up',
      pickupDay: '2027-01-02',
      dropDay: '2027-01-04',
      isDelivered: false,
      order: { isSubscriptionOrder: true, status: 'order picked up' },
    },
    {
      id: 'sub2',
      status: 'processing',
      pickupDay: '2027-01-01',
      dropDay: '2027-01-03',
      isDelivered: false,
      order: { isSubscriptionOrder: true, status: 'processing' },
    },
  ];
  const part = partitionRangeOrders(rows, { from: '2027-01-01', to: '2027-01-02' });
  assert.equal(part.subStageCounts.placed, 0);
  assert.equal(part.subStageCounts.pickedup, 2);
  assert.equal(part.subActiveCount, 2);
  // Under default 'all' stage, both active sub orders stay visible
  const visible = part.subRows.filter((r) => stageOf(r) !== 'cancelled');
  assert.equal(visible.length, 2);
});
