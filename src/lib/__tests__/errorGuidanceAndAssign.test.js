import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractReadableMessage,
  inferErrorCode,
  normalizeConsoleError,
} from '../consoleErrors.js';
import { classifyError, formatActionableError, formatAssignError } from '../errorGuidance.js';

test('functions/failed-precondition business error shows exact server message and ANDES-FN-412', () => {
  const err = Object.assign(
    new Error('Order is still at the laundry facility / in processing. Wait until at least one bag is Ready on Rack before assigning a delivery rider.'),
    { code: 'functions/failed-precondition' },
  );
  const info = classifyError(err, 'Assign rider');
  assert.equal(info.kind, 'precondition');
  assert.equal(info.code, 'ANDES-FN-412');
  assert.equal(info.title, 'Assign rider blocked');
  assert.match(info.explanation, /Order is still at the laundry facility/);
  assert.doesNotMatch(info.title, /Query setup needed/i);
  const formatted = formatActionableError(err, 'Assign rider');
  assert.doesNotMatch(formatted, /Query setup needed|index update/i);
  assert.match(formatted, /Assign rider blocked:/);
  assert.match(formatted, /\(ANDES-FN-412\)/);
});

test('all Cloud Function codes emit ANDES-FN-* and keep server messages intact', () => {
  const cases = [
    ['functions/invalid-argument', 'orderId is required.', 'ANDES-FN-400'],
    ['functions/permission-denied', 'Only managers can edit this order.', 'ANDES-FN-403'],
    ['functions/not-found', 'Target rider not found.', 'ANDES-FN-404'],
    ['functions/already-exists', 'Bag code A1B2 already exists.', 'ANDES-FN-409'],
    ['functions/resource-exhausted', 'Too many SMS attempts for this hour.', 'ANDES-FN-429'],
  ];
  for (const [code, msg, expected] of cases) {
    const err = Object.assign(new Error(msg), { code });
    assert.equal(inferErrorCode(err), expected);
    const info = classifyError(err, 'Save');
    assert.equal(info.code, expected);
    assert.equal(info.explanation, msg);
  }
});

test('rider daily cap and rack full codes are detected strictly without false positives', () => {
  const capErr = Object.assign(
    new Error('Rider Pritam Kumar already has 30/30 orders today. Maximum 30 orders/day reached.'),
    { code: 'functions/failed-precondition' },
  );
  assert.equal(inferErrorCode(capErr), 'ANDES-RIDER-CAP');
  assert.equal(classifyError(capErr, 'Assign rider').title, 'Rider daily limit reached');

  const rackErr = new Error('Rack slot G11 is full (3/3). Pick another slot.');
  assert.equal(inferErrorCode(rackErr), 'ANDES-RACK-FULL');

  const genericCap = new Error('Check store capacity plan for Saturday.');
  assert.notEqual(inferErrorCode(genericCap), 'ANDES-RACK-FULL');
});

test('order numbers containing HTTP digits and rider availability are never misclassified', () => {
  assert.notEqual(inferErrorCode(new Error('Order #4041 cannot be edited')), 'ANDES-FS-404');
  assert.notEqual(inferErrorCode(new Error('Order #4032 needs bags')), 'ANDES-FS-403');
  assert.notEqual(inferErrorCode(new Error('Order #4019 waiting for pickup')), 'ANDES-AUTH-401');
  assert.notEqual(inferErrorCode(new Error('Order #4290 missing address')), 'ANDES-AUTH-429');

  const offlineRider = Object.assign(new Error('Rider is offline right now.'), { code: 'unavailable' });
  assert.notEqual(inferErrorCode(offlineRider), 'ANDES-NET-000');
  assert.notEqual(classifyError(offlineRider, 'Assign rider').kind, 'network');
});

test('human Error messages, runtime JS errors, chunk loads, and index errors classify accurately', () => {
  const ruleErr = new Error('Cannot cancel after a part delivery (2 bags already delivered).');
  const ruleInfo = classifyError(ruleErr, 'Cancel');
  assert.equal(ruleInfo.kind, 'rule');
  assert.equal(ruleInfo.code, 'ANDES-OPS-422');
  assert.equal(ruleInfo.explanation, 'Cannot cancel after a part delivery (2 bags already delivered).');

  const rtErr = new TypeError("Cannot read properties of undefined (reading 'foo')");
  assert.equal(inferErrorCode(rtErr), 'ANDES-UI-500');
  assert.equal(classifyError(rtErr, 'Orders').title, 'Orders screen error');

  const chunkErr = new Error('Failed to fetch dynamically imported module: https://manager.andes.co.in/assets/x.js');
  assert.equal(inferErrorCode(chunkErr), 'ANDES-UI-CHUNK');
  assert.equal(classifyError(chunkErr).kind, 'chunk');

  const idxErr = Object.assign(
    new Error('The query requires an index. You can create it here: https://console.firebase.google.com/...'),
    { code: 'failed-precondition' },
  );
  assert.equal(inferErrorCode(idxErr), 'ANDES-FS-409');
  assert.equal(classifyError(idxErr, 'Load orders').title, 'Database index needed');
});

test('extractReadableMessage, normalizeConsoleError, and formatAssignError clean noisy prefixes', () => {
  assert.equal(
    extractReadableMessage('functions/failed-precondition: No bags ready yet.'),
    'No bags ready yet.',
  );
  const norm = normalizeConsoleError(
    Object.assign(new Error('Store counter-pickup walk-in orders cannot be assigned to a rider.'), {
      code: 'functions/failed-precondition',
    }),
    { action: 'assign_rider' },
  );
  assert.equal(norm.code, 'ANDES-FN-412');
  assert.equal(norm.message, 'Store counter-pickup walk-in orders cannot be assigned to a rider.');

  const assignErr = Object.assign(
    new Error('functions/failed-precondition: Cannot assign delivery rider for order #2045 because no bags are ready on a delivery rack yet.'),
    { code: 'functions/failed-precondition' },
  );
  assert.equal(
    formatAssignError(assignErr),
    'Cannot assign delivery rider for order #2045 because no bags are ready on a delivery rack yet.',
  );
});
