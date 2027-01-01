import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyError, formatActionableError, formatAssignError } from '../errorGuidance.js';

test('functions/failed-precondition business error shows exact server message instead of index warning', () => {
  const err = Object.assign(
    new Error('Order is still at the laundry facility / in processing. Wait until at least one bag is Ready on Rack before assigning a delivery rider.'),
    { code: 'functions/failed-precondition' },
  );
  const info = classifyError(err, 'Assign rider');
  assert.equal(info.kind, 'precondition');
  assert.equal(info.title, 'Assign rider blocked');
  assert.match(info.explanation, /Order is still at the laundry facility/);
  assert.doesNotMatch(info.title, /Query setup needed/i);
  const formatted = formatActionableError(err, 'Assign rider');
  assert.doesNotMatch(formatted, /Query setup needed|index update/i);
  assert.match(formatted, /Assign rider blocked\./);
});

test('Firestore missing-index error still classifies as index guidance', () => {
  const err = Object.assign(
    new Error('The query requires an index. You can create it here: https://console.firebase.google.com/...'),
    { code: 'failed-precondition' },
  );
  const info = classifyError(err, 'Load orders');
  assert.equal(info.kind, 'index');
  assert.equal(info.title, 'Query setup needed');
});

test('formatAssignError does not prepend daily cap prefix to non-cap precondition errors', () => {
  const err = Object.assign(
    new Error('functions/failed-precondition: Cannot assign delivery rider for order #2045 because no bags are ready on a delivery rack yet.'),
    { code: 'functions/failed-precondition' },
  );
  const out = formatAssignError(err);
  assert.doesNotMatch(out, /Daily rider order cap reached/i);
  assert.equal(out, 'Cannot assign delivery rider for order #2045 because no bags are ready on a delivery rack yet.');

  const capErr = Object.assign(
    new Error('Rider Pritam Kumar already has 30/30 orders today. Maximum 30 orders/day reached.'),
    { code: 'functions/failed-precondition' },
  );
  assert.equal(formatAssignError(capErr), 'Rider Pritam Kumar already has 30/30 orders today. Maximum 30 orders/day reached.');
});
