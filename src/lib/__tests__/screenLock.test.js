import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  canOverrideScreenLock,
  clearUserLockedFlag,
  hashPin,
  isValidPin,
  readUserLockConfig,
  saveUserLockConfig,
  shouldAnimateLockKey,
  verifyDeveloperOverrideCredentials,
} from '../screenLock.js';

function createMockLocalStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

function makeMockDeps({
  signInImpl = async () => ({ user: { uid: 'dev-1', email: 'dev@andes.co.in' } }),
  profileExists = true,
  profileData = { role: 'developer', email: 'dev@andes.co.in', disabled: false, active: true },
  aliasImpl = async () => ({ data: { resolvedEmail: '' } }),
} = {}) {
  const calls = {
    initializeApp: 0,
    initializeAuthArgs: [],
    signInArgs: [],
    aliasArgs: [],
    signOut: 0,
    terminate: 0,
    deleteApp: 0,
  };
  const tempApp = { name: 'temp-app' };
  const tempAuth = { name: 'temp-auth' };
  const tempDb = { name: 'temp-db' };
  const tempFns = { name: 'temp-fns' };
  const inMemoryPersistence = { type: 'NONE' };

  return {
    calls,
    tempApp,
    tempAuth,
    tempDb,
    inMemoryPersistence,
    deps: {
      initializeApp: () => { calls.initializeApp += 1; return tempApp; },
      deleteApp: async () => { calls.deleteApp += 1; },
      initializeAuth: (app, opts) => { calls.initializeAuthArgs.push({ app, opts }); return tempAuth; },
      inMemoryPersistence,
      getAuth: () => tempAuth,
      signInWithEmailAndPassword: async (auth, email, pw) => {
        calls.signInArgs.push({ auth, email, pw });
        return signInImpl(auth, email, pw);
      },
      signOut: async () => { calls.signOut += 1; },
      getFirestore: () => tempDb,
      terminate: async () => { calls.terminate += 1; },
      doc: (_db, col, id) => ({ col, id }),
      getDoc: async () => ({ exists: () => profileExists, data: () => profileData }),
      getFunctions: () => tempFns,
      httpsCallable: () => async (payload) => {
        calls.aliasArgs.push(payload);
        return aliasImpl(payload);
      },
    },
  };
}

test('isValidPin validates strictly 4 numeric digits', () => {
  assert.equal(isValidPin('0000'), true);
  assert.equal(isValidPin('1234'), true);
  assert.equal(isValidPin('9876'), true);
  assert.equal(isValidPin('123'), false);
  assert.equal(isValidPin('12345'), false);
  assert.equal(isValidPin('12ab'), false);
  assert.equal(isValidPin(''), false);
  assert.equal(isValidPin(null), false);
});

test('hashPin hashes deterministically and differs for different pins', async () => {
  const h1 = await hashPin('4821');
  const h2 = await hashPin('4821');
  const h3 = await hashPin('4822');
  assert.ok(h1);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('shouldAnimateLockKey animates only pointer clicks and never physical keyboard events', () => {
  assert.equal(shouldAnimateLockKey({ source: 'keyboard', detail: 1, pointerType: 'mouse' }), false);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: '' }), false);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 1, pointerType: 'mouse' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: 'touch' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 0, pointerType: 'pen' }), true);
  assert.equal(shouldAnimateLockKey({ source: 'click', detail: 1, pointerType: '' }), true);
});

test('canOverrideScreenLock permits only active Developer accounts', () => {
  assert.equal(canOverrideScreenLock({ role: 'developer', disabled: false, active: true }), true);
  assert.equal(canOverrideScreenLock({ role: 'Developer', active: true }), true);
  assert.equal(canOverrideScreenLock({ role: 'developer', disabled: true }), false);
  assert.equal(canOverrideScreenLock({ role: 'developer', active: false }), false);
  assert.equal(canOverrideScreenLock({ role: 'admin', adminPermissions: true }), false);
  assert.equal(canOverrideScreenLock({ role: 'manager' }), false);
  assert.equal(canOverrideScreenLock({ role: 'ops' }), false);
  assert.equal(canOverrideScreenLock(null), false);
});

test('storage round-trip and clearUserLockedFlag clears locked without erasing PIN config', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { localStorage: createMockLocalStorage() };
  try {
    saveUserLockConfig('uid-1', {
      email: 'satya@andes.co.in',
      enabled: true,
      pinHash: 'hash_abc',
      timeoutSeconds: 120,
      locked: true,
      lockedReason: 'manual',
    });
    const before = readUserLockConfig('uid-1');
    assert.equal(before.enabled, true);
    assert.equal(before.locked, true);
    assert.equal(before.lockedReason, 'manual');

    clearUserLockedFlag('uid-1');
    const after = readUserLockConfig('uid-1');
    assert.equal(after.enabled, true);
    assert.equal(after.pinHash, 'hash_abc');
    assert.equal(after.locked, false);
    assert.equal(after.lockedReason, '');

    // Calling on missing uid or unlocked entry is a safe no-op
    assert.doesNotThrow(() => clearUserLockedFlag('missing-uid'));
    assert.doesNotThrow(() => clearUserLockedFlag('uid-1'));
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('verifyDeveloperOverrideCredentials rejects empty credentials and missing config without init', async () => {
  const m = makeMockDeps();
  await assert.rejects(
    () => verifyDeveloperOverrideCredentials({ email: '', password: 'pw', firebaseConfig: { projectId: 'p' }, _deps: m.deps }),
    { code: 'ANDES-LOCK-403', message: 'Enter developer email and password.' },
  );
  await assert.rejects(
    () => verifyDeveloperOverrideCredentials({ email: 'dev@andes.co.in', password: '', firebaseConfig: { projectId: 'p' }, _deps: m.deps }),
    { code: 'ANDES-LOCK-403', message: 'Enter developer email and password.' },
  );
  await assert.rejects(
    () => verifyDeveloperOverrideCredentials({ email: 'dev@andes.co.in', password: 'pw', firebaseConfig: null, _deps: m.deps }),
    { code: 'ANDES-LOCK-403', message: 'Firebase config unavailable.' },
  );
  assert.equal(m.calls.initializeApp, 0);
});

test('verifyDeveloperOverrideCredentials maps auth errors cleanly and cleans up temp app', async () => {
  for (const code of ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found']) {
    const m = makeMockDeps({
      signInImpl: async () => { throw Object.assign(new Error(`raw ${code}`), { code }); },
    });
    await assert.rejects(
      () => verifyDeveloperOverrideCredentials({ email: 'dev@andes.co.in', password: 'bad', firebaseConfig: { projectId: 'p' }, _deps: m.deps }),
      { code: 'ANDES-LOCK-403', message: 'Invalid developer email or password.' },
    );
    assert.equal(m.calls.signOut, 1);
    assert.equal(m.calls.terminate, 1);
    assert.equal(m.calls.deleteApp, 1);
  }

  const rate = makeMockDeps({
    signInImpl: async () => { throw Object.assign(new Error('raw'), { code: 'auth/too-many-requests' }); },
  });
  await assert.rejects(
    () => verifyDeveloperOverrideCredentials({ email: 'dev@andes.co.in', password: 'bad', firebaseConfig: { projectId: 'p' }, _deps: rate.deps }),
    { code: 'ANDES-LOCK-403', message: 'Too many failed attempts. Wait a moment and retry.' },
  );

  const badEmail = makeMockDeps({
    signInImpl: async () => { throw Object.assign(new Error('raw'), { code: 'auth/invalid-email' }); },
  });
  await assert.rejects(
    () => verifyDeveloperOverrideCredentials({ email: 'bad', password: 'pw', firebaseConfig: { projectId: 'p' }, _deps: badEmail.deps }),
    { code: 'ANDES-LOCK-403', message: 'Enter a valid developer email address.' },
  );
});

test('verifyDeveloperOverrideCredentials rejects non-developer, disabled, and inactive developer accounts', async () => {
  const cases = [
    { role: 'admin', disabled: false, active: true },
    { role: 'manager', disabled: false, active: true },
    { role: 'ops', disabled: false, active: true },
    { role: 'developer', disabled: true, active: true },
    { role: 'developer', disabled: false, active: false },
  ];
  for (const profileData of cases) {
    const m = makeMockDeps({ profileData });
    await assert.rejects(
      () => verifyDeveloperOverrideCredentials({ email: 'staff@andes.co.in', password: 'pw', firebaseConfig: { projectId: 'p' }, _deps: m.deps }),
      { code: 'ANDES-LOCK-403', message: 'Only active Developer accounts can override a screen lock.' },
    );
    assert.equal(m.calls.signOut, 1);
    assert.equal(m.calls.terminate, 1);
    assert.equal(m.calls.deleteApp, 1);
  }
});

test('verifyDeveloperOverrideCredentials succeeds for active developer with inMemoryPersistence and resolves alias', async () => {
  const m = makeMockDeps({
    aliasImpl: async () => ({ data: { resolvedEmail: 'primary-dev@andes.co.in' } }),
    signInImpl: async () => ({ user: { uid: 'dev-7', email: 'primary-dev@andes.co.in' } }),
    profileData: { role: 'developer', email: 'primary-dev@andes.co.in', disabled: false, active: true },
  });
  const res = await verifyDeveloperOverrideCredentials({
    email: 'alias@andes.co.in',
    password: 'real-password',
    firebaseConfig: { projectId: 'p' },
    _deps: m.deps,
  });
  assert.deepEqual(res, { ok: true, uid: 'dev-7', email: 'primary-dev@andes.co.in' });
  assert.equal(m.calls.initializeAuthArgs.length, 1);
  assert.equal(m.calls.initializeAuthArgs[0].opts.persistence, m.inMemoryPersistence);
  assert.equal(m.calls.signInArgs[0].email, 'primary-dev@andes.co.in');
  assert.equal(m.calls.signOut, 1);
  assert.equal(m.calls.terminate, 1);
  assert.equal(m.calls.deleteApp, 1);
});

test('UI and context contain no passwordless developerQuickOverride or Unlock as Developer button', () => {
  const overlaySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ScreenLockOverlay.jsx'), 'utf8');
  const ctxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/context/ScreenLockContext.jsx'), 'utf8');
  assert.equal(overlaySrc.includes('developerQuickOverride'), false);
  assert.equal(overlaySrc.includes('Unlock as Developer'), false);
  assert.equal(ctxSrc.includes('developerQuickOverride'), false);
});
