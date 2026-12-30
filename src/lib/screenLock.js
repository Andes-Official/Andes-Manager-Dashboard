import { deleteApp, initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';

export const SCREEN_LOCK_STORAGE_KEY = 'andes_mgr_screen_lock_v1';
export const DEFAULT_LOCK_TIMEOUT_SECONDS = 120; // 2 minutes

export const LOCK_TIMEOUT_OPTIONS = [
  { seconds: 60, label: '1 minute' },
  { seconds: 120, label: '2 minutes (Default)' },
  { seconds: 300, label: '5 minutes' },
  { seconds: 600, label: '10 minutes' },
  { seconds: 900, label: '15 minutes' },
  { seconds: 0, label: 'Manual lock only' },
];

export function isValidPin(pin) {
  return /^\d{4}$/.test(String(pin || ''));
}

export function shouldAnimateLockKey({ source = 'click', detail = 0, pointerType = '' } = {}) {
  if (source === 'keyboard') return false;
  const pt = String(pointerType || '').toLowerCase();
  if (pt === 'mouse' || pt === 'touch' || pt === 'pen') return true;
  return Number(detail) > 0;
}

export async function hashPin(pin, salt = 'andes_mgr_pin_salt_v1') {
  const input = `${salt}:${String(pin || '')}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Minimal deterministic fallback for non-secure test contexts
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function readStoreMap() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SCREEN_LOCK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoreMap(map) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SCREEN_LOCK_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function readUserLockConfig(uid) {
  if (!uid) return null;
  const map = readStoreMap();
  const entry = map[uid];
  if (!entry || !entry.enabled || !entry.pinHash) return null;
  return {
    uid,
    email: entry.email || '',
    enabled: true,
    pinHash: String(entry.pinHash),
    timeoutSeconds:
      typeof entry.timeoutSeconds === 'number' ? entry.timeoutSeconds : DEFAULT_LOCK_TIMEOUT_SECONDS,
    locked: Boolean(entry.locked),
    lockedReason: entry.lockedReason || '',
    updatedAt: entry.updatedAt || '',
  };
}

export function saveUserLockConfig(uid, config) {
  if (!uid) return null;
  const map = readStoreMap();
  map[uid] = {
    email: config.email || '',
    enabled: Boolean(config.enabled),
    pinHash: String(config.pinHash || ''),
    timeoutSeconds:
      typeof config.timeoutSeconds === 'number' ? config.timeoutSeconds : DEFAULT_LOCK_TIMEOUT_SECONDS,
    locked: Boolean(config.locked),
    lockedReason: config.lockedReason || '',
    updatedAt: new Date().toISOString(),
  };
  writeStoreMap(map);
  return map[uid];
}

export function removeUserLockConfig(uid) {
  if (!uid) return;
  const map = readStoreMap();
  delete map[uid];
  writeStoreMap(map);
}

export function listAllSavedBrowserLocks() {
  const map = readStoreMap();
  return Object.entries(map)
    .filter(([, entry]) => entry && entry.enabled)
    .map(([uid, entry]) => ({
      uid,
      email: entry.email || uid,
      timeoutSeconds:
        typeof entry.timeoutSeconds === 'number' ? entry.timeoutSeconds : DEFAULT_LOCK_TIMEOUT_SECONDS,
      locked: Boolean(entry.locked),
      updatedAt: entry.updatedAt || '',
    }));
}

const LOCK_COOLDOWN_KEY_PREFIX = 'andes_lock_cooldown_v1_';

export function readLockCooldown(uid) {
  if (!uid || typeof window === 'undefined') return { attempts: 0, cooldownUntil: 0 };
  try {
    const raw = window.localStorage.getItem(`${LOCK_COOLDOWN_KEY_PREFIX}${uid}`);
    if (!raw) return { attempts: 0, cooldownUntil: 0 };
    const parsed = JSON.parse(raw);
    const cooldownUntil = Number(parsed?.cooldownUntil) || 0;
    const attempts = Number(parsed?.attempts) || 0;
    return {
      attempts: cooldownUntil > Date.now() ? 0 : attempts,
      cooldownUntil: cooldownUntil > Date.now() ? cooldownUntil : 0,
    };
  } catch {
    return { attempts: 0, cooldownUntil: 0 };
  }
}

export function writeLockCooldown(uid, { attempts = 0, cooldownUntil = 0 } = {}) {
  if (!uid || typeof window === 'undefined') return;
  try {
    if (!attempts && !cooldownUntil) {
      window.localStorage.removeItem(`${LOCK_COOLDOWN_KEY_PREFIX}${uid}`);
      return;
    }
    window.localStorage.setItem(`${LOCK_COOLDOWN_KEY_PREFIX}${uid}`, JSON.stringify({ attempts, cooldownUntil }));
  } catch {
    /* ignore */
  }
}

/**
 * Verifies a Developer account via an isolated temporary Firebase app so the
 * currently signed-in Manager session is never disturbed.
 */
export async function verifyDeveloperOverrideCredentials({ email, password, firebaseConfig }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanPass) {
    throw Object.assign(new Error('Enter developer email and password.'), { code: 'ANDES-LOCK-403' });
  }
  if (!firebaseConfig) {
    throw Object.assign(new Error('Firebase config unavailable.'), { code: 'ANDES-LOCK-403' });
  }

  const tempName = `mgr-dev-override-${Date.now()}`;
  const tempApp = initializeApp(firebaseConfig, tempName);
  const tempAuth = getAuth(tempApp);
  const tempDb = getFirestore(tempApp);
  const tempFns = getFunctions(tempApp, 'us-central1');
  try {
    let loginEmail = cleanEmail;
    try {
      const aliasRes = await httpsCallable(tempFns, 'resolveStaffLoginEmail', { timeout: 10000 })({
        email: cleanEmail,
      });
      const resolved = String(aliasRes?.data?.resolvedEmail || '').trim().toLowerCase();
      if (resolved) loginEmail = resolved;
    } catch {
      // Fall back to the entered email if alias lookup is unavailable.
    }
    const cred = await signInWithEmailAndPassword(tempAuth, loginEmail, cleanPass);
    const uid = cred.user?.uid;
    if (!uid) {
      throw Object.assign(new Error('Authentication failed.'), { code: 'ANDES-LOCK-403' });
    }
    const snap = await getDoc(doc(tempDb, 'b2b_managers', uid));
    const data = snap.exists() ? snap.data() : null;
    const isDev =
      data
      && data.disabled !== true
      && data.active !== false
      && String(data.role || '').toLowerCase() === 'developer';
    if (!isDev) {
      throw Object.assign(
        new Error('Only active Developer accounts can override a screen lock.'),
        { code: 'ANDES-LOCK-403' },
      );
    }
    return { ok: true, uid, email: cleanEmail };
  } finally {
    await signOut(tempAuth).catch(() => {});
    await deleteApp(tempApp).catch(() => {});
  }
}
