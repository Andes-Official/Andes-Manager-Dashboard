import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeOrderManualEditConsequences } from '../manualEditConsequences.js';

test('manual total override locks the bill and warns loudly', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { totalCost: 444, paymentStatus: 'pending' },
    draft: { totalCost: 350, manualAmountOverride: true },
    context: 'payment',
  });
  assert.equal(impact.hasChanges, true);
  assert.equal(impact.severity, 'danger');
  assert.ok(impact.diffs.some((d) => d.label === 'Order Total' && d.from === '₹444' && d.to === '₹350'));
  assert.ok(impact.consequences.some((c) => /locked by manual override/i.test(c.title)));
});

test('marking paid without gateway ID warns about manual settlement', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { totalCost: 260, paymentStatus: 'pending' },
    draft: { paymentStatus: 'paid', paymentMethod: 'upi' },
  });
  assert.equal(impact.severity, 'danger');
  assert.ok(impact.consequences.some((c) => /no gateway payment id/i.test(c.detail)));
});

test('reopening paid order to pending warns about due reconciliation', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { totalCost: 260, paymentStatus: 'completed' },
    draft: { paymentStatus: 'pending' },
  });
  assert.equal(impact.severity, 'danger');
  assert.ok(impact.consequences.some((c) => /reopens order as unpaid/i.test(c.title)));
});

test('editing items under a locked manual total warns old bill persists', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { totalCost: 500, manualAmountOverride: true, clothesWeightKg: 4 },
    draft: { weight: 6, itemsChanged: true },
    context: 'items',
  });
  assert.equal(impact.severity, 'danger');
  assert.ok(impact.consequences.some((c) => /keep the old bill/i.test(c.title)));
});

test('manual delivered on unpaid order warns OTP bypass and unpaid due', () => {
  const impact = analyzeOrderManualEditConsequences({
    beforeOrder: { status: 'ready for delivery', totalCost: 384, paymentStatus: 'pending' },
    draft: { status: 'delivered' },
    context: 'status',
  });
  assert.equal(impact.severity, 'danger');
  assert.ok(impact.consequences.some((c) => /otp/i.test(c.title) && /unpaid/i.test(c.title)));
});

test('backward status move and schedule date edits produce targeted consequences', () => {
  const back = analyzeOrderManualEditConsequences({
    beforeOrder: { status: 'ready for delivery' },
    draft: { status: 'order picked up' },
    context: 'status',
  });
  assert.ok(back.consequences.some((c) => /backward/i.test(c.title)));

  const sched = analyzeOrderManualEditConsequences({
    beforeOrder: { pickupDate: '2027-01-02', dropDate: '2027-01-04' },
    draft: { pickupDate: '2027-01-03', dropDate: '2027-01-05' },
    context: 'schedule',
  });
  assert.ok(sched.consequences.some((c) => /rider routes/i.test(c.title)));
});

test('settling remaining split due warns clearly without altering order total', () => {
  const settle = analyzeOrderManualEditConsequences({
    beforeOrder: { totalCost: 500, amountPaid: 200, amountDue: 300, paymentStatus: 'partial' },
    draft: { settleDueOnly: true, dueAmount: 300, paymentMethod: 'upi', paymentStatus: 'paid' },
    context: 'payment',
  });
  assert.ok(settle.diffs.some((d) => d.label === 'Remaining Due' && d.from === '₹300'));
  assert.ok(settle.consequences.some((c) => /without altering the order total/i.test(c.detail)));
});
