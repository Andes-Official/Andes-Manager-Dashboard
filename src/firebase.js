import { initializeApp } from 'firebase/app';
import { logManagerActivity, setManagerActivityContext } from './lib/staffActivityLog';
import { canCancelOrDeleteOrder, getOrderPartialMeta, round2 } from './lib/partialDelivery';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  collection,
  doc,
  documentId,
  addDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  getDocs,
  getDoc,
  setDoc,
  deleteDoc,
  writeBatch,
  limit,
  startAfter,
  where,
  Timestamp,
  runTransaction,
  arrayRemove,
  arrayUnion,
  deleteField,
} from 'firebase/firestore';
import {
  getAuth,
  EmailAuthProvider,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut as fbSignOut,
  setPersistence,
  browserLocalPersistence,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { recordManagerDeletionReport } from './lib/deletionReports';
import {
  buildBagSyncFieldsFromOrder,
  buildCompactServiceBreakdown,
  buildOrderServiceBreakdownFromLines,
  classifyServiceBucket,
  reconcileExclusiveWashLines,
  SERVICE_BUCKETS,
  washBucketFromHint,
} from './lib/orderBagDetails';
import { expandBagAliasSet } from './lib/darkStore';
import {
  getSharedActiveOrders,
  getSharedDarkStoreSlots,
  getSharedJuteBags,
  getSharedRecentOrders,
  getSharedRiders,
  getSharedStoreConfig,
  registerLiveCollectionsDb,
  subscribeSharedB2bProperties,
  subscribeSharedComplaints,
  subscribeSharedHostels,
  subscribeSharedJuteBags,
  subscribeSharedManagerIssues,
  subscribeSharedOutletShelf,
  subscribeSharedRiderShifts,
  subscribeSharedStoreConfig,
  subscribeSharedStoreTransfers,
} from './lib/liveCollections';
import {
  clearUnifiedSubscribersCache,
  loadUnifiedSubscribers,
  readUnifiedSubscribersCache,
} from './lib/subscribersCache';
import {
  clearPricesCatalogCache,
  loadPricesCatalogSwr,
} from './lib/pricesCatalogCache';
import { calculateB2cPrice, cleanName as cleanOrderServiceName, isActiveDispatchRider, isPlaceholderPhone, istDay, pickupDay, resolveActiveLegAndRider } from './lib/orders';
import { resolveActivatedArea } from './lib/puneAreas';

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyAZxbJBdvg25EI36UeoEYvRUVce6bctrjQ',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'andesuser-792d4.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'andesuser-792d4',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'andesuser-792d4.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '224322264432',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:224322264432:web:7e2c65e023bed1d81c83b5',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-Q1WE4HS7JG',
};

const app = initializeApp(firebaseConfig);
let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch {
  dbInstance = getFirestore(app);
}
export const db = dbInstance;
registerLiveCollectionsDb(db);
export const auth = getAuth(app);
export const functions = getFunctions(app, 'us-central1');

let _storageModPromise = null;
let _storageInstance = null;
async function loadStorageApi() {
  if (!_storageModPromise) {
    _storageModPromise = import('firebase/storage').then((mod) => {
      if (!_storageInstance) _storageInstance = mod.getStorage(app);
      return { ...mod, storage: _storageInstance };
    }).catch((err) => {
      _storageModPromise = null;
      throw err;
    });
  }
  return _storageModPromise;
}

/** Upload a B2B order photo (challan/clothes) to Firebase Storage (lazy-loads firebase/storage) */
export async function uploadB2bPhoto(file, folder = 'manager_b2b_photos') {
  if (!file) throw new Error('No file provided for upload.');
  const { storage, ref, uploadBytes, getDownloadURL } = await loadStorageApi();
  const safeName = file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
  const path = `${folder}/${Date.now()}_${safeName}`;
  const fileRef = ref(storage, path);
  const snap = await uploadBytes(fileRef, file, { contentType: file.type || 'image/jpeg' });
  const url = await getDownloadURL(snap.ref);
  return { url, path };
}

// Keep manager login across refreshes until explicit sign-out
setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.error('Auth persistence failed:', err);
});

const ALLOWED_EMAILS = [
  'andesnow1604@gmail.com',
  'ceo@andes.co.in',
];

function logMgrStaffActivity(action, details = '', roleOverride = '', metadata = null) {
  logManagerActivity(db, auth, {
    action,
    details,
    metadata,
    role: roleOverride,
  });
}

export const MGR_AUTH_ACK_PREFIX = 'andes_mgr_auth_ack_v1_';
export const MGR_FORCED_LOGOUT_KEY = 'andes_mgr_forced_logout_v1';

export function readMgrForcedLogoutNotice() {
  try { return sessionStorage.getItem(MGR_FORCED_LOGOUT_KEY) || ''; } catch { return ''; }
}

export function setMgrForcedLogoutNotice(msg) {
  try {
    if (msg) sessionStorage.setItem(MGR_FORCED_LOGOUT_KEY, msg);
    else sessionStorage.removeItem(MGR_FORCED_LOGOUT_KEY);
  } catch { /* ignore */ }
}

export function readMgrAuthAck(uid) {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`${MGR_AUTH_ACK_PREFIX}${uid}`);
    return raw === null ? null : Number(raw);
  } catch {
    return null;
  }
}

export function writeMgrAuthAck(uid, revokedAt = 0) {
  if (!uid) return;
  try { localStorage.setItem(`${MGR_AUTH_ACK_PREFIX}${uid}`, String(Number(revokedAt || 0))); } catch { /* ignore */ }
}

export function clearMgrAuthAck(uid) {
  if (!uid) return;
  try { localStorage.removeItem(`${MGR_AUTH_ACK_PREFIX}${uid}`); } catch { /* ignore */ }
}

export function mgrRevokeReasonMessage(reason) {
  if (reason === 'account_disabled') {
    return 'Your account has been disabled by an administrator. All active sessions were signed out.';
  }
  return 'Your password was changed or reset. For security, all active sessions were signed out. Please sign in with your new password.';
}

let isSigningInMgr = false;

export async function resolveStaffLoginEmail(rawEmail) {
  const clean = String(rawEmail || '').trim().toLowerCase();
  if (
    !clean
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)
    || clean.endsWith('@laundry.app')
    || ALLOWED_EMAILS.includes(clean)
    || MANAGER_EMAILS.includes(clean)
  ) {
    return { resolvedEmail: clean, isAlias: false };
  }
  try {
    const res = await httpsCallable(functions, 'resolveStaffLoginEmail', { timeout: 10000 })({ email: clean });
    const resolvedEmail = String(res?.data?.resolvedEmail || clean).trim().toLowerCase();
    const isAlias = Boolean(res?.data?.isAlias && resolvedEmail && resolvedEmail !== clean);
    return { resolvedEmail: resolvedEmail || clean, isAlias };
  } catch {
    return { resolvedEmail: clean, isAlias: false };
  }
}

export async function signIn(email, password) {
  isSigningInMgr = true;
  try {
    await setPersistence(auth, browserLocalPersistence).catch(() => {});
    const enteredEmail = String(email || '').trim().toLowerCase();
    const { resolvedEmail, isAlias } = await resolveStaffLoginEmail(enteredEmail);
    const cred = await signInWithEmailAndPassword(auth, resolvedEmail || enteredEmail, password);
    setMgrForcedLogoutNotice('');
    try {
      const snap = await getDoc(doc(db, 'b2b_managers', cred.user.uid));
      const revokedAt = snap.exists() ? Number(snap.data()?.session_revoked_at || 0) : 0;
      writeMgrAuthAck(cred.user.uid, revokedAt);
    } catch {
      // subscribeStaffSession will verify fresh ID token if ack was not written.
    }
    logMgrStaffActivity(
      'login',
      `Signed in to Manager Dashboard${isAlias && enteredEmail !== resolvedEmail ? ` (via alias ${enteredEmail})` : ''}`,
    );
    return cred;
  } finally {
    isSigningInMgr = false;
  }
}

export async function signOut(opts = {}) {
  const uid = opts?.uid || auth.currentUser?.uid || null;
  if (!opts?.forced) {
    setMgrForcedLogoutNotice('');
  }
  clearMgrAuthAck(uid);
  logMgrStaffActivity('logout', opts?.forced ? 'Signed out after session revocation' : 'Signed out of Manager Dashboard');
  return fbSignOut(auth);
}

export async function changeOwnPasswordSelf({ currentPassword, newPassword }) {
  const user = auth.currentUser;
  const email = user?.email || '';
  if (!user || !email) {
    throw new Error('Your session is not signed in with an email and password account.');
  }
  const cred = EmailAuthProvider.credential(email, currentPassword);
  await reauthenticateWithCredential(user, cred);
  await user.getIdToken(true);
  await httpsCallable(functions, 'changeOwnPassword', { timeout: 60000 })({
    newPassword,
    portal: 'manager',
  });
  logMgrStaffActivity('password_changed_self', 'Changed own password and signed out all active sessions');
  clearMgrAuthAck(user.uid);
  return true;
}

export function subscribeStaffSession(user, { onRevoked, onAccessChange } = {}) {
  if (!user?.uid) return () => {};
  const uid = user.uid;
  let active = true;
  let cachedClaims = null;
  let lastAccessKey = '';
  const staffRef = doc(db, 'b2b_managers', uid);

  const ensureClaims = async () => {
    if (cachedClaims !== null) return cachedClaims;
    try {
      const tokenRes = await user.getIdTokenResult();
      cachedClaims = tokenRes?.claims || {};
    } catch {
      cachedClaims = {};
    }
    return cachedClaims;
  };

  const checkDoc = async (d) => {
    if (!active || auth.currentUser?.uid !== uid) return;
    if (d.disabled === true) {
      onRevoked?.(mgrRevokeReasonMessage('account_disabled'));
      return;
    }
    const revokedAt = Number(d.session_revoked_at || 0);
    if (isSigningInMgr) {
      writeMgrAuthAck(uid, revokedAt);
      return;
    }
    const ack = readMgrAuthAck(uid);
    if (revokedAt > 0) {
      if (ack === null) {
        try {
          const fresh = await user.getIdTokenResult(true);
          cachedClaims = fresh?.claims || cachedClaims;
          writeMgrAuthAck(uid, revokedAt);
        } catch (err) {
          const code = String(err?.code || '');
          const isTrueRevocation =
            code === 'auth/user-token-expired'
            || code === 'auth/invalid-user-token'
            || code === 'auth/token-expired'
            || code === 'auth/user-disabled';
          if (isTrueRevocation) {
            onRevoked?.(mgrRevokeReasonMessage(code === 'auth/user-disabled' ? 'account_disabled' : d.session_revoke_reason));
            return;
          }
        }
      } else if (revokedAt > ack) {
        onRevoked?.(mgrRevokeReasonMessage(d.session_revoke_reason));
        return;
      }
    } else if (ack === null) {
      writeMgrAuthAck(uid, 0);
    }

    if (onAccessChange) {
      const claims = await ensureClaims();
      const nextAccess = resolveAccessFromStaffData(user, d, claims);
      if (active && nextAccess) {
        const key = JSON.stringify(nextAccess);
        if (key !== lastAccessKey) {
          lastAccessKey = key;
          onAccessChange(nextAccess);
        }
      }
    }
  };

  return onSnapshot(
    staffRef,
    (snap) => {
      if (!active || auth.currentUser?.uid !== uid) return;
      if (!snap.exists()) {
        if (isAllowedUser(user) || isManagerUser(user)) return;
        resolveManagerAccess(user).then((res) => {
          if (active && !res.allowed) {
            onRevoked?.('Your Manager Dashboard access was removed. All active sessions were signed out.');
          }
        }).catch(() => {});
        return;
      }
      checkDoc(snap.data() || {}).catch(() => {});
    },
    () => {
      // Ignore transient listener errors; visibility token check still validates the session.
    },
  );
}

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

// Shared manager login (temporary until each manager has their own account).
// Must match the managerB2bEntries / managerVerifications rules in Firestore.
const MANAGER_EMAILS = [
  'manager@andes.co.in',
];

export function isAllowedUser(user) {
  return user && ALLOWED_EMAILS.includes(user.email);
}

export function isManagerUser(user) {
  return user && MANAGER_EMAILS.includes(user.email);
}

const HARD_LOCKED_ADMIN_KEYS = [
  'canDelete',
  'canResetWorkerPins',
  'canGlobalAutoAssign',
  'canMassReassign',
  'canManageWallets',
  'canManageStaff',
  'canEditSecuritySettings',
  'canViewRiderPasswords',
];

function buildDefaultPermissions(role, adminPermissions = false) {
  const isDeveloper = role === 'developer';
  const isAdminRole = role === 'admin' || role === 'dashboardAdmin' || adminPermissions === true;
  if (isAdminRole) {
    return {
      canDelete: true,
      canExportData: true,
      canEditDarkStore: true,
      canEditDarkStoreOrders: true,
      canManageWallets: true,
      canEditFloorLayout: true,
      canManageBagQrs: true,
      canEditWorkerPolicies: true,
      canResetWorkerPins: true,
      canManageQueuePolicy: true,
      canManageRiders: true,
      canManageStaff: true,
      canGlobalAutoAssign: true,
      canMassReassign: true,
      canViewRiderPasswords: true,
      canEditSecuritySettings: true,
      canEditApiKeys: isDeveloper,
    };
  }
  if (isDeveloper) {
    return {
      canDelete: false,
      canExportData: true,
      canEditDarkStore: true,
      canEditDarkStoreOrders: true,
      canManageWallets: false,
      canEditFloorLayout: true,
      canManageBagQrs: true,
      canEditWorkerPolicies: false,
      canResetWorkerPins: false,
      canManageQueuePolicy: false,
      canManageRiders: true,
      canManageStaff: false,
      canGlobalAutoAssign: false,
      canMassReassign: false,
      canViewRiderPasswords: false,
      canEditSecuritySettings: false,
      canEditApiKeys: true,
    };
  }
  if (role === 'manager') {
    return {
      canDelete: false,
      canExportData: true,
      canEditDarkStore: true,
      canEditDarkStoreOrders: true,
      canManageWallets: false,
      canEditFloorLayout: true,
      canManageBagQrs: true,
      canEditWorkerPolicies: false,
      canResetWorkerPins: false,
      canManageQueuePolicy: false,
      canManageRiders: true,
      canManageStaff: false,
      canGlobalAutoAssign: false,
      canMassReassign: false,
      canViewRiderPasswords: false,
      canEditSecuritySettings: false,
      canEditApiKeys: false,
    };
  }
  if (role === 'ops') {
    return {
      canDelete: false,
      canExportData: false,
      canEditDarkStore: true,
      canEditDarkStoreOrders: true,
      canManageWallets: false,
      canEditFloorLayout: false,
      canManageBagQrs: true,
      canEditWorkerPolicies: false,
      canResetWorkerPins: false,
      canManageQueuePolicy: false,
      canManageRiders: false,
      canManageStaff: false,
      canGlobalAutoAssign: false,
      canMassReassign: false,
      canViewRiderPasswords: false,
      canEditSecuritySettings: false,
      canEditApiKeys: false,
    };
  }
  if (role === 'finance') {
    return {
      canDelete: false,
      canExportData: true,
      canEditDarkStore: false,
      canEditDarkStoreOrders: false,
      canManageWallets: false,
      canEditFloorLayout: false,
      canManageBagQrs: false,
      canEditWorkerPolicies: false,
      canResetWorkerPins: false,
      canManageQueuePolicy: false,
      canManageRiders: false,
      canManageStaff: false,
      canGlobalAutoAssign: false,
      canMassReassign: false,
      canViewRiderPasswords: false,
      canEditSecuritySettings: false,
      canEditApiKeys: false,
    };
  }
  return {
    canDelete: false,
    canExportData: false,
    canEditDarkStore: false,
    canEditDarkStoreOrders: false,
    canManageWallets: false,
    canEditFloorLayout: false,
    canManageBagQrs: false,
    canEditWorkerPolicies: false,
    canResetWorkerPins: false,
    canManageQueuePolicy: false,
    canManageRiders: false,
    canManageStaff: false,
    canGlobalAutoAssign: false,
    canMassReassign: false,
    canViewRiderPasswords: false,
    canEditSecuritySettings: false,
    canEditApiKeys: false,
  };
}

function mergePermissions(role, adminPermissions, rawPerms, claims = {}) {
  const defaults = buildDefaultPermissions(role, adminPermissions);
  const isAdminRole = role === 'admin' || role === 'dashboardAdmin' || adminPermissions === true;
  if (isAdminRole) {
    return defaults;
  }
  const src = rawPerms && typeof rawPerms === 'object' ? rawPerms : {};
  const pick = (key, fallback = defaults[key]) => {
    if (typeof src[key] === 'boolean') return src[key];
    if (typeof claims[key] === 'boolean') return claims[key];
    return fallback;
  };
  const canEditDarkStore = pick('canEditDarkStore');
  const darkStoreSubFallback = (key) => {
    if (typeof src[key] === 'boolean') return src[key];
    if (typeof claims[key] === 'boolean') return claims[key];
    return Boolean(canEditDarkStore && defaults[key]);
  };
  const merged = {
    canDelete: false,
    canExportData: pick('canExportData'),
    canEditDarkStore,
    canEditDarkStoreOrders: pick('canEditDarkStoreOrders'),
    canManageWallets: false,
    canEditFloorLayout: darkStoreSubFallback('canEditFloorLayout'),
    canManageBagQrs: darkStoreSubFallback('canManageBagQrs'),
    canEditWorkerPolicies: darkStoreSubFallback('canEditWorkerPolicies'),
    canResetWorkerPins: false,
    canManageQueuePolicy: pick('canManageQueuePolicy'),
    canManageRiders: pick('canManageRiders'),
    canManageStaff: false,
    canGlobalAutoAssign: false,
    canMassReassign: false,
    canViewRiderPasswords: false,
    canEditSecuritySettings: false,
    canEditApiKeys: role === 'developer',
  };
  // Explicitly strip all hard-locked admin keys for non-admin accounts even if stale Firestore perms exist.
  for (const k of HARD_LOCKED_ADMIN_KEYS) {
    merged[k] = false;
  }
  return merged;
}

function deniedAccess(role = '') {
  return {
    allowed: false,
    isAdmin: false,
    isDeveloper: false,
    role,
    storeId: 'kothrud-dark-store',
    storeType: 'dark_store',
    portals: [],
    allowedTabs: [],
    permissions: buildDefaultPermissions('client', false),
  };
}

function resolveAccessFromStaffData(user, d, claims = {}) {
  if (!user) return deniedAccess('');
  if (ALLOWED_EMAILS.includes(user.email)) {
    return {
      allowed: true,
      isAdmin: true,
      isDeveloper: false,
      role: 'admin',
      storeId: 'kothrud-dark-store',
      storeType: 'dark_store',
      portals: ['b2b', 'manager'],
      allowedTabs: null,
      permissions: buildDefaultPermissions('admin', true),
    };
  }
  if (MANAGER_EMAILS.includes(user.email)) {
    return {
      allowed: true,
      isAdmin: false,
      isDeveloper: false,
      role: 'manager',
      storeId: 'kothrud-dark-store',
      storeType: 'dark_store',
      portals: ['manager'],
      allowedTabs: null,
      permissions: buildDefaultPermissions('manager', false),
    };
  }
  if (!d || typeof d !== 'object') return null;
  if (d.disabled === true) return deniedAccess('disabled');
  const role = String(d.role || claims.staffRole || claims.role || '').trim();
  const isDeveloper = role === 'developer';
  const adminPermissions = role === 'admin' || role === 'dashboardAdmin' || Boolean(d.adminPermissions);
  const isFull = role === 'admin' || role === 'dashboardAdmin' || isDeveloper || adminPermissions;
  const portals = Array.isArray(d.portals)
    ? d.portals
    : (isFull || role === 'ops' ? ['b2b', 'manager'] : role === 'manager' ? ['manager'] : []);

  const hasManagerPortal = isFull || portals.includes('manager') || (!Array.isArray(d.portals) && (role === 'manager' || role === 'ops'));
  if (!hasManagerPortal) {
    return deniedAccess(role);
  }
  setManagerActivityContext({
    role: role || 'manager',
    name: d.name || user.displayName || '',
    email: d.email || user.email || '',
  });
  return {
    allowed: true,
    isAdmin: adminPermissions,
    isDeveloper,
    role: role || 'manager',
    storeId: d.storeId || claims.storeId || 'kothrud-dark-store',
    storeType: d.storeType || claims.storeType || 'dark_store',
    portals,
    allowedTabs: Array.isArray(d.allowedTabs) ? d.allowedTabs : null,
    permissions: mergePermissions(role, adminPermissions, d.permissions, claims),
  };
}

/**
 * Resolves access for both legacy hardcoded emails AND individual staff accounts
 * created via B2B Portal -> Staff Accounts (b2b_managers/{uid} + custom claims).
 */
export async function resolveManagerAccess(user) {
  const denied = deniedAccess;
  if (!user) return denied('');

  if (ALLOWED_EMAILS.includes(user.email)) {
    setManagerActivityContext({ role: 'admin', name: user.displayName || '', email: user.email || '' });
    return resolveAccessFromStaffData(user, null, {});
  }
  if (MANAGER_EMAILS.includes(user.email)) {
    setManagerActivityContext({ role: 'manager', name: user.displayName || 'Manager', email: user.email || '' });
    return resolveAccessFromStaffData(user, null, {});
  }

  let claims = {};
  try {
    const tokenRes = await user.getIdTokenResult();
    claims = tokenRes?.claims || {};
  } catch {
    claims = {};
  }

  // Always read b2b_managers/{uid} so disabled state, portals, and fine-grained permissions apply live.
  try {
    let snap;
    try {
      snap = await getDoc(doc(db, 'b2b_managers', user.uid));
    } catch (firstErr) {
      const code = String(firstErr?.code || '');
      if (code === 'permission-denied' || code === 'unauthenticated') {
        await user.getIdToken(true).catch(() => {});
        snap = await getDoc(doc(db, 'b2b_managers', user.uid));
      } else {
        throw firstErr;
      }
    }
    if (snap && snap.exists()) {
      return resolveAccessFromStaffData(user, snap.data() || {}, claims);
    }
  } catch {
    // fall through to claims fallback
  }

  if (claims.disabled === true) return denied('disabled');
  const claimRole = String(claims.role || '');
  const staffRole = String(claims.staffRole || claimRole);
  const claimPortals = Array.isArray(claims.portals) ? claims.portals : [];
  const isFullClaim = ['dashboardAdmin', 'admin', 'developer'].includes(claimRole) || ['admin', 'developer'].includes(staffRole);
  if (isFullClaim || claimPortals.includes('manager') || ['riderManager', 'manager', 'ops'].includes(claimRole)) {
    const adminPerm = ['dashboardAdmin', 'admin'].includes(claimRole) || (staffRole === 'developer' && Boolean(claims.adminPermissions));
    setManagerActivityContext({
      role: staffRole || 'manager',
      name: user.displayName || '',
      email: user.email || '',
    });
    return {
      allowed: true,
      isAdmin: adminPerm,
      isDeveloper: staffRole === 'developer' || claimRole === 'developer',
      role: staffRole,
      storeId: claims.storeId || 'kothrud-dark-store',
      storeType: claims.storeType || 'dark_store',
      portals: claimPortals.length ? claimPortals : ['manager'],
      allowedTabs: null,
      permissions: mergePermissions(staffRole, adminPerm, null, claims),
    };
  }
  return denied('');
}

/* ---- archived hand-typed records (read-only, kept for history) ---- */

function subscribeArchive(name, callback, onError, maxLimit = 150) {
  return onSnapshot(query(collection(db, name), orderBy('createdAt', 'desc'), limit(maxLimit)), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, onError);
}
export const subscribeB2bArchive = (cb, onError, maxLimit = 150) => subscribeArchive('b2bBatches', cb, onError, maxLimit);
export const subscribeB2cArchive = (cb, onError, maxLimit = 150) => subscribeArchive('b2cOrders', cb, onError, maxLimit);

/* ---- service categories & price catalog (single unified SWR cache — 1 read instead of 2) ---- */

let _serviceCategoriesCache = null;

async function fetchPricesFromFirestore() {
  const snap = await getDocs(collection(db, 'prices'));
  const map = {};
  snap.docs.forEach((d) => {
    const data = d.data();
    const name = String(data.serviceName || '').trim().toLowerCase();
    if (name) {
      const status = String(data.status || '').toLowerCase();
      const active = data.isActive !== false && status !== 'hidden' && status !== 'archived';
      if (map[name]?.active && !active) return;
      map[name] = {
        name: data.serviceName,
        category: data.category || '',
        price: Number(data.rateByPiece ?? data.rateByPair ?? data.pricePerPiece ?? data.price ?? data.rate ?? 0),
        pricePerKg: Number(data.rateByKg ?? data.originalRateByKg ?? data.pricePerKg ?? data.perKg ?? data.rate ?? data.price ?? 0),
        unit: data.unit || data.unitName || '',
        active,
      };
      if (Array.isArray(data.subServices)) {
        data.subServices.forEach((sub) => {
          if (!sub || typeof sub !== 'object') return;
          const subName = String(sub.serviceName || sub.name || '').trim();
          if (!subName) return;
          const subStatus = String(sub.status || '').toLowerCase();
          const subActive = active && sub.isActive !== false && subStatus !== 'hidden' && subStatus !== 'archived';
          const entry = {
            name: subName,
            category: data.category || '',
            price: Number(sub.rateByPiece ?? sub.rateByPair ?? sub.price ?? 0),
            pricePerKg: Number(sub.rateByKg ?? sub.originalRateByKg ?? sub.pricePerKg ?? 0),
            unit: sub.unit || data.unit || '',
            active: subActive,
          };
          const qualKey = `${name} (${subName.toLowerCase()})`;
          if (!(map[qualKey]?.active && !subActive)) map[qualKey] = entry;
          const bareKey = subName.toLowerCase();
          if (!(map[bareKey]?.active && !subActive)) map[bareKey] = entry;
        });
      }
    }
  });
  return map;
}

/** { 'kurta/kurti': 'Dry Cleaning', ... } derived from the single cached `prices` catalog fetch. */
export async function fetchServiceCategories() {
  if (_serviceCategoriesCache) return _serviceCategoriesCache;
  const catalog = await fetchPricesCatalog();
  const map = {};
  for (const [key, entry] of Object.entries(catalog || {})) {
    if (key && entry && typeof entry === 'object') {
      map[key] = entry.category || '';
    }
  }
  _serviceCategoriesCache = map;
  return map;
}

/** Full price catalog with rates, categories and units (true SWR: 5m fresh, 4h max stale, cleared on logout). */
export async function fetchPricesCatalog({ force = false } = {}) {
  return loadPricesCatalogSwr(fetchPricesFromFirestore, {
    force,
    onRevalidated: () => {
      _serviceCategoriesCache = null;
    },
  });
}

/* ---- date helpers: day = 'YYYY-MM-DD' in India time ---- */

const dayStart = (day) => new Date(`${day}T00:00:00+05:30`);
const dayAfter = (day, n = 1) => new Date(dayStart(day).getTime() + n * 86400000);
const tsRange = (field, from, to) => [
  where(field, '>=', Timestamp.fromDate(dayStart(from))),
  where(field, '<', Timestamp.fromDate(dayAfter(to))),
];

const actor = () => auth.currentUser?.email || '';
const makeEditId = () => `edt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const auditStamp = (reason = '', editId = '') => {
  const email = actor();
  const u = auth.currentUser;
  return {
    lastEditedBy: email,
    lastEditedByName: u?.displayName || (email ? email.split('@')[0] : 'manager'),
    lastEditedByUid: u?.uid || '',
    lastEditedByRole: 'manager',
    lastEditedVia: 'manager_dashboard',
    lastEditReason: String(reason || '').trim(),
    lastEditId: editId || makeEditId(),
    lastEditedAt: serverTimestamp(),
  };
};
const historyEntry = (action, reason = '', changes = [], editId = '') => ({
  at: new Date().toISOString(),
  by: actor(),
  portal: 'manager_dashboard',
  action,
  reason,
  changes,
  ...(editId ? { editId } : {}),
});

let _deliveryPolicyCache = null;
let _deliveryPolicyFetchedAt = 0;
export async function fetchDeliveryPolicy(forceRefresh = false) {
  if (!forceRefresh) {
    const shared = getSharedStoreConfig();
    if (shared?.delivery_fee_policy && typeof shared.delivery_fee_policy === 'object') {
      _deliveryPolicyCache = shared.delivery_fee_policy;
      _deliveryPolicyFetchedAt = Date.now();
      return _deliveryPolicyCache;
    }
    if (_deliveryPolicyCache && Date.now() - _deliveryPolicyFetchedAt < 5 * 60 * 1000) {
      return _deliveryPolicyCache;
    }
  }
  try {
    const snap = await getDoc(doc(db, 'store_settings', 'config'));
    const data = snap.exists() ? snap.data() : {};
    const pol = data?.delivery_fee_policy && typeof data.delivery_fee_policy === 'object'
      ? data.delivery_fee_policy
      : null;
    if (pol) {
      _deliveryPolicyCache = pol;
      _deliveryPolicyFetchedAt = Date.now();
      return pol;
    }
  } catch { /* fallback below */ }
  return _deliveryPolicyCache;
}

/* ---- B2C: rider orders (`cartdetails`) ---- */

// Pickup day lives in different fields per app version (see pickupDay()), so
// load by createdAt — every order has it — looking back up to 60 days before
// the range to capture advance bookings and active delayed orders, with a 2-day buffer ahead of `to`.
// Look back 21 days (down from 60) for 3x faster Manager Dashboard load while still capturing advance bookings & active delayed orders.
export const PICKUP_LOOKBACK_DAYS = 21;

export function subscribeB2cOrders(from, to, callback, onError) {
  const q = query(collection(db, 'cartdetails'),
    where('createdAt', '>=', Timestamp.fromDate(dayAfter(from, -PICKUP_LOOKBACK_DAYS))),
    where('createdAt', '<', Timestamp.fromDate(dayAfter(to, 2))));
  return onSnapshot(q, (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}

const verCol = collection(db, 'managerVerifications');

export function subscribeVerifications(from, to, callback, onError) {
  const toIstDay = (d) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const startDate = dayAfter(from, -PICKUP_LOOKBACK_DAYS);
  const endDate = dayAfter(to, 14);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    onError?.(new Error('Invalid date range for verifications subscription.'));
    return () => {};
  }
  const lookbackDay = toIstDay(startDate);
  const forwardDay = toIstDay(endDate);
  return onSnapshot(query(verCol, where('pickupDate', '>=', lookbackDay), where('pickupDate', '<=', forwardDay)), (snap) => {
    callback(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()])));
  }, onError);
}

/**
 * Live stream of the newest `pageSize` orders across all dates/statuses (ordered by `createdAt` desc).
 * Returns `{ orders, lastDoc, hasMore }` on every snapshot update.
 */
export function subscribeRecentB2cOrders(pageSize = 150, callback, onError) {
  const q = query(
    collection(db, 'cartdetails'),
    orderBy('createdAt', 'desc'),
    limit(pageSize),
  );
  return onSnapshot(
    q,
    (snap) => {
      const orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      callback({
        orders,
        lastDoc,
        hasMore: snap.docs.length >= pageSize,
      });
    },
    onError,
  );
}

/**
 * Fetches older historical B2C orders before `afterDoc` for paginated all-time browsing.
 */
export async function fetchOlderB2cOrders(afterDoc, pageSize = 150) {
  if (!afterDoc) return { orders: [], lastDoc: null, hasMore: false };
  const q = query(
    collection(db, 'cartdetails'),
    orderBy('createdAt', 'desc'),
    startAfter(afterDoc),
    limit(pageSize),
  );
  const snap = await getDocs(q);
  const orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
  return {
    orders,
    lastDoc,
    hasMore: snap.docs.length >= pageSize,
  };
}

/**
 * Live stream of the most recently updated manager verifications across all dates.
 */
export function subscribeRecentVerifications(pageSize = 250, callback, onError) {
  const q = query(verCol, orderBy('updatedAt', 'desc'), limit(pageSize));
  return onSnapshot(
    q,
    (snap) => callback(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]))),
    onError,
  );
}

/**
 * Hydrates verification documents for historical orders not in the recent live window.
 * Batches with `documentId() in [...]` (1 query per 30 IDs instead of 30 RPCs), falling back to `getDoc`.
 */
export async function fetchVerificationsByIds(orderIds = []) {
  const uniqueIds = [...new Set(orderIds.map((id) => String(id || '').trim()).filter((id) => id && !id.includes('/')))];
  if (!uniqueIds.length) return {};
  const out = {};
  const chunkSize = 30;
  const chunks = [];
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    chunks.push(uniqueIds.slice(i, i + chunkSize));
  }
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const snap = await getDocs(query(verCol, where(documentId(), 'in', chunk)));
      snap.docs.forEach((d) => { out[d.id] = d.data(); });
    } catch {
      const snaps = await Promise.all(
        chunk.map((id) => getDoc(doc(verCol, id)).catch(() => null)),
      );
      snaps.forEach((s) => {
        if (s?.exists()) out[s.id] = s.data();
      });
    }
  }));
  return out;
}

/**
 * Live listener on a single order (`cartdetails/{id}`) and its verification doc (`managerVerifications/{id}`),
 * used when opening the controls modal on any historical or live order.
 */
export function subscribeSingleB2cOrder(orderId, { onOrder, onVerification, onError } = {}) {
  const oid = String(orderId || '').trim();
  if (!oid || oid.includes('/') || oid === '.' || oid === '..') {
    onError?.(new Error('Invalid order ID.'));
    return () => {};
  }
  const unsubOrder = onSnapshot(
    doc(db, 'cartdetails', oid),
    (snap) => onOrder?.(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    onError,
  );
  const unsubVer = onSnapshot(
    doc(verCol, oid),
    (snap) => onVerification?.(snap.exists() ? snap.data() : null),
    onError,
  );
  return () => {
    try { unsubOrder?.(); } catch { /* ignore */ }
    try { unsubVer?.(); } catch { /* ignore */ }
  };
}

/**
 * Verify / correct / cancel / restore a B2C order.
 * When editing weight/clothes, also updates `cartdetails` with the corrected
 * measurements and recalculated price so customer/rider apps reflect it and
 * server triggers recalculate the official breakdown.
 */
export async function saveB2cVerification(row, action, { lines, reason = '', changes = [], calculatedTotal = null, addServices = [], pricesCatalog = {}, preservePricing = false } = {}) {
  const ref = doc(verCol, row.id);
  const cartRef = doc(db, 'cartdetails', row.id);
  const liveDeliveryPolicy = (action === 'edit' || action === 'verify')
    ? await fetchDeliveryPolicy().catch(() => null)
    : null;
  const shouldPreservePricing = Boolean(
    preservePricing ||
    (action === 'verify' && (!pricesCatalog || Object.keys(pricesCatalog).length === 0) && calculatedTotal === null && (!Array.isArray(addServices) || addServices.length === 0)),
  );

  let syncedCartData = null;
  let syncedVerData = null;
  let syncedClothes = 0;
  let syncedBreakdown = null;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() : {};
    // All reads must happen before any write in a Firestore transaction.
    const cartSnap = (action === 'edit' || action === 'verify') ? await tx.get(cartRef) : null;

    const status = action === 'cancel' ? 'cancelled' : action === 'restore' ? 'pending' : 'verified';
    const hasExplicitLines = Array.isArray(lines) && lines.length > 0;
    const rawBaseLines = hasExplicitLines ? lines : (cur.lines || row.rider || []);
    const mergedAddLines = Array.isArray(addServices) && addServices.length > 0
      ? addServices
          .filter((s) => s && String(s.name || '').trim() && !rawBaseLines.some((l) => String(l?.name || '').trim().toLowerCase() === String(s.name).trim().toLowerCase()))
          .map((s) => ({
            name: String(s.name).trim(),
            group: s.isKg ? 'wash_fold' : (s.group || 'other'),
            kg: s.isKg ? (Number(s.kg) || 0) : 0,
            qty: Number(s.qty) || (s.isKg ? 0 : 1),
            rate: Number(s.rate) || 0,
          }))
      : [];
    const activeLines = reconcileExclusiveWashLines([...rawBaseLines, ...mergedAddLines]);
    const isLinePerKg = (l) => Boolean(l?.isKg === true || l?.group === 'wash_fold' || l?.group === 'wash_iron');
    const totalKg = Math.round(activeLines.reduce((s, l) => s + (isLinePerKg(l) ? (Number(l.kg) || 0) : 0), 0) * 100) / 100;
    const totalClothes = activeLines.reduce((s, l) => s + (Number(l.qty) || 0), 0);
    const activeWashSet = new Set();
    activeLines.forEach((l) => {
      const wb = washBucketFromHint(l.group || l.label || l.name || '');
      if (wb) activeWashSet.add(wb);
    });
    const singleWashBucket = activeWashSet.size === 1 ? [...activeWashSet][0] : null;
    const activeWashLine = singleWashBucket
      ? activeLines.find((l) => washBucketFromHint(l.group || l.label || l.name || '') === singleWashBucket)
      : null;
    const compactBreakdown = buildCompactServiceBreakdown(
      buildOrderServiceBreakdownFromLines(
        activeLines.map((l) => ({ ...l, label: l.label || l.name })),
        { totalPieces: totalClothes, weightKg: totalKg, preferredWashBucket: singleWashBucket },
      ),
      singleWashBucket,
    );
    syncedClothes = totalClothes;
    syncedBreakdown = compactBreakdown;

    const verPayload = {
      source: 'b2c',
      orderId: row.id,
      pickupDate: cur.pickupDate || row.pickupDay || (cartSnap?.exists() ? pickupDay(cartSnap.data() || {}) : '') || istDay(new Date()),
      customer: row.customer,
      status,
      riderSig: row.riderSig,
      riderLines: row.rider,
      lines: activeLines,
      kg: totalKg,
      clothes: totalClothes,
      service_breakdown: compactBreakdown,
      history: [...(cur.history || []), historyEntry(action, reason || 'Updated by manager', changes)],
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
      ...(status === 'verified' ? { verifiedAt: cur.verifiedAt || serverTimestamp(), verifiedBy: cur.verifiedBy || actor() } : {}),
    };

    const cartDataPre = cartSnap?.exists() ? cartSnap.data() : null;
    const prevPaidAt = cur.payment?.paidAt
      || (cartDataPre?.paidAt && typeof cartDataPre.paidAt?.toDate === 'function' ? cartDataPre.paidAt.toDate().toISOString() : (typeof cartDataPre?.paidAt === 'string' ? cartDataPre.paidAt : undefined))
      || (cartDataPre?.paymentRecordedAt && typeof cartDataPre.paymentRecordedAt?.toDate === 'function' ? cartDataPre.paymentRecordedAt.toDate().toISOString() : (typeof cartDataPre?.paymentRecordedAt === 'string' ? cartDataPre.paymentRecordedAt : undefined))
      || cur.payment?.updatedAt;
    const wasPaidAlready = ['paid', 'completed', 'success', 'captured'].includes(String(cur.payment?.status || cartDataPre?.paymentStatus || '').toLowerCase())
      || cartDataPre?.paymentDoneOnDelivery === true
      || cartDataPre?.isPaid === true;
    const isPartDeliveredPre = Array.isArray(cartDataPre?.partialDeliveries) && cartDataPre.partialDeliveries.length > 0;
    const shouldSyncPaidToTotal = !shouldPreservePricing && wasPaidAlready && !isPartDeliveredPre;

    if (calculatedTotal !== null && calculatedTotal !== '' && Number.isFinite(Number(calculatedTotal)) && Number(calculatedTotal) >= 0) {
      const nextCalcAmt = Number(calculatedTotal);
      verPayload.payment = {
        ...(cur.payment || {}),
        amount: nextCalcAmt,
        ...(nextCalcAmt === 0
          ? { paidAmount: 0 }
          : (shouldSyncPaidToTotal ? { paidAmount: round2(nextCalcAmt) } : {})),
        ...(wasPaidAlready && prevPaidAt ? { paidAt: prevPaidAt } : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: actor(),
      };
    }

    tx.set(ref, verPayload, { merge: true });

    // When manager edits or verifies weights/lines, sync to cartdetails
    if (action === 'edit' || action === 'verify') {
      if (cartSnap && cartSnap.exists()) {
        const cartData = cartSnap.data();
        const existingPerKg = cartData.perKgDetails || {};
        const updatedPerKg = { ...existingPerKg };

        // Services the manager added from the price list go into extraServices, the same list the
        // rider app writes, so the bill (rates from `prices`) and the customer's order include them.
        let extraServices = Array.isArray(cartData.extraServices) ? [...cartData.extraServices] : [];
        const singleWashLabel = singleWashBucket === 'wash_and_iron'
          ? 'Wash & Iron'
          : (singleWashBucket === 'wash_and_fold' ? 'Wash & Fold' : null);
        const singleWashLane = singleWashBucket === 'wash_and_iron'
          ? 'wash_iron'
          : (singleWashBucket === 'wash_and_fold' ? 'wash_fold' : null);
        const opposingWashBucket =
          singleWashBucket === 'wash_and_iron'
            ? 'wash_and_fold'
            : singleWashBucket === 'wash_and_fold'
              ? 'wash_and_iron'
              : null;
        if (opposingWashBucket) {
          Object.keys(updatedPerKg).forEach((k) => {
            if (washBucketFromHint(k) === opposingWashBucket) delete updatedPerKg[k];
          });
          extraServices = extraServices.filter(
            (e) => washBucketFromHint(e?.name || e?.service || e?.serviceName || '') !== opposingWashBucket,
          );
        }

        const knownNames = new Set([
          ...extraServices.map((e) => String(e?.name || '').trim().toLowerCase()),
          ...Object.keys(typeof cartData.services === 'object' && cartData.services && !Array.isArray(cartData.services) ? cartData.services : {}).map((k) => k.trim().toLowerCase()),
        ]);
        const newNames = new Set();
        addServices.forEach((s) => {
          const nm = String(s.name || '').trim();
          if (!nm || knownNames.has(nm.toLowerCase())) return;
          newNames.add(nm);
          extraServices.push({
            name: nm,
            quantity: Number(s.qty) || 1,
            ...(s.isKg ? { weightKg: Number(s.kg) || 0 } : {}),
            addedAt: Timestamp.now(),
            addedBy: actor(),
            addedVia: 'manager_site',
          });
        });

        activeLines.forEach((l) => {
          if (l.name && isLinePerKg(l) && !(newNames.has(l.name) && !addServices.find((s) => s.name === l.name)?.isKg)) {
            updatedPerKg[l.name] = {
              ...(updatedPerKg[l.name] || {}),
              weight: Number(l.kg) || 0,
              count: Number(l.qty) || 0,
            };
          }
        });

        let updatedServicesField;
        if (opposingWashBucket && cartData.services) {
          if (Array.isArray(cartData.services)) {
            let replaced = false;
            updatedServicesField = [];
            cartData.services.forEach((item) => {
              if (typeof item === 'string') {
                if (washBucketFromHint(item) === opposingWashBucket) {
                  if (!replaced) { updatedServicesField.push(singleWashLabel); replaced = true; }
                } else {
                  updatedServicesField.push(item);
                }
              } else if (item && typeof item === 'object') {
                const nm = item.service || item.serviceName || item.name;
                if (nm && washBucketFromHint(nm) === opposingWashBucket) {
                  if (!replaced) {
                    updatedServicesField.push({
                      ...item,
                      service: singleWashLabel,
                      serviceName: singleWashLabel,
                      name: singleWashLabel,
                      weight: Number(activeWashLine?.kg ?? item.weight ?? 0),
                      quantity: Number(activeWashLine?.qty ?? item.quantity ?? 1),
                      pieces: Number(activeWashLine?.qty ?? item.pieces ?? 1),
                    });
                    replaced = true;
                  }
                } else {
                  updatedServicesField.push(item);
                }
              }
            });
          } else if (typeof cartData.services === 'object') {
            const nextMap = {};
            let hasActive = false;
            Object.entries(cartData.services).forEach(([k, v]) => {
              const wb = washBucketFromHint(k);
              if (wb === opposingWashBucket) return;
              if (wb === singleWashBucket) hasActive = true;
              nextMap[k] = v;
            });
            if (!hasActive && activeWashLine) {
              nextMap[`${singleWashLabel}_regular`] = Number(activeWashLine.kg) || 1;
            }
            updatedServicesField = nextMap;
          }
        }

        const calc = calculateB2cPrice(cartData, activeLines, pricesCatalog, liveDeliveryPolicy);
        const calcItems = Array.isArray(calc.items) ? calc.items : [];
        const isInstant = Boolean(cartData.ultraFastDelivery || cartData.isInstant);
        const suffix = isInstant ? 'instant' : 'regular';
        const origSvcMap = cartData.services && typeof cartData.services === 'object' && !Array.isArray(cartData.services) ? cartData.services : null;
        const resolveSvcKey = (l, ci) => {
          const rk = String(ci?.rawKey || l.rawKey || '').trim();
          const disp = cleanOrderServiceName(l.name || rk);
          if (origSvcMap && rk && Object.prototype.hasOwnProperty.call(origSvcMap, rk)) return rk;
          if (origSvcMap) {
            const dispLow = disp.toLowerCase();
            const foundKey = Object.keys(origSvcMap).find((k) => cleanOrderServiceName(k).toLowerCase() === dispLow);
            if (foundKey) return foundKey;
          }
          if (/_(regular|instant|premium|express|deal)$/i.test(rk)) return rk;
          return `${disp || 'Service'}_${suffix}`;
        };

        const nextServicesMap = {};
        const nextServicesList = [];
        const nextServiceUnits = {};
        const nextServiceRates = {};
        const nextServiceItemCosts = {};
        const nextServiceClothesCount = {};
        const nextPerKg = {};
        activeLines.forEach((l, idx) => {
          const ci = calcItems[idx];
          const isKgLine = ci ? Boolean(ci.isKg) : (l.group === 'wash_fold' || l.group === 'wash_iron');
          const disp = cleanOrderServiceName(l.name || l.rawKey || 'Service');
          const key = resolveSvcKey(l, ci);
          const qty = Number(l.qty) || 0;
          const kg = Number(l.kg) || 0;
          const rate = Number(ci?.rate ?? l.rate) || 0;
          const amt = Number(ci?.amount ?? Math.round((isKgLine ? kg : qty) * rate)) || 0;
          nextServicesMap[key] = isKgLine ? 1 : qty;
          nextServiceUnits[key] = isKgLine ? 'kg' : 'piece';
          nextServiceRates[key] = rate;
          nextServiceItemCosts[key] = amt;
          nextServiceClothesCount[key] = qty;
          if (isKgLine) {
            nextPerKg[disp] = { weight: kg, count: qty, rate, subtotal: amt };
          }
          nextServicesList.push({
            service: disp,
            serviceName: disp,
            name: disp,
            quantity: qty,
            pieces: qty,
            weight: isKgLine ? kg : 0,
            price: rate,
            rate,
            totalCost: amt,
            totalPrice: amt,
            unit: isKgLine ? 'kg' : 'piece',
          });
        });

        const hasManualTotal = calculatedTotal !== null && calculatedTotal !== '' && !isNaN(Number(calculatedTotal)) && Number(calculatedTotal) >= 0;
        const resolvedFinalTotal = shouldPreservePricing
          ? Number(cartData.totalCost ?? cartData.totalAmount ?? cartData.total ?? calc.total ?? 0)
          : (hasManualTotal ? Math.round(Number(calculatedTotal)) : calc.total);
        const existingBreakdown = cartData.breakdown && typeof cartData.breakdown === 'object' ? cartData.breakdown : {};
        const existingFees = existingBreakdown.fees && typeof existingBreakdown.fees === 'object' ? existingBreakdown.fees : {};
        const updatedBreakdown = shouldPreservePricing ? existingBreakdown : {
          ...existingBreakdown,
          perKg: {
            items: calc.perKgItems || [],
            weight: totalKg,
            subtotal: Math.round(calc.perKgSubtotal || 0),
            ...(calc.perKgRate > 0 ? { highestRate: calc.perKgRate } : {}),
          },
          perPiece: {
            items: calc.perPieceItems || [],
            subtotal: Math.round(calc.perPieceSubtotal || 0),
          },
          fees: {
            ...existingFees,
            convenienceFee: Math.round(calc.convenienceFee || 0),
            chargesSubtotal: Math.round(calc.deliveryFee || 0),
            walletAmountUsed: Math.round(calc.walletAmountUsed || 0),
            couponDiscount: Math.round(calc.couponDiscountApplied || 0),
            promotionDiscount: Math.round(calc.promotionDiscount || 0),
          },
          subtotal: Math.round(calc.subtotal || 0),
          total: resolvedFinalTotal,
          totalCost: resolvedFinalTotal,
          calculatedAt: new Date().toISOString(),
        };

        const updatedBagsArr = opposingWashBucket && Array.isArray(cartData.bags)
          ? cartData.bags.map((b) =>
              b && washBucketFromHint(b.service || b.lane || '') === opposingWashBucket
                ? { ...b, service: singleWashLabel, lane: singleWashLane }
                : b,
            )
          : undefined;
        let updatedAcceptedCats;
        if (Array.isArray(cartData.riderAcceptedCategories) && cartData.riderAcceptedCategories.length > 0) {
          const seenCats = new Set();
          updatedAcceptedCats = [];
          cartData.riderAcceptedCategories.forEach((c) => {
            const rawC = String(c || '').trim();
            if (!rawC) return;
            const wb = washBucketFromHint(rawC);
            const val = opposingWashBucket && wb === opposingWashBucket ? singleWashLabel : rawC;
            if (val && !seenCats.has(val.toLowerCase())) {
              seenCats.add(val.toLowerCase());
              updatedAcceptedCats.push(val);
            }
          });
          activeLines.forEach((l) => {
            const catLbl = l.group === 'wash_fold'
              ? 'Wash & Fold'
              : l.group === 'wash_iron'
                ? 'Wash & Iron'
                : l.group === 'iron'
                  ? 'Iron Only'
                  : l.group === 'dry_clean'
                    ? 'Dry Clean'
                    : l.group === 'shoes'
                      ? 'Shoes & Bags'
                      : cleanOrderServiceName(l.name || '');
            if (catLbl && !seenCats.has(catLbl.toLowerCase())) {
              seenCats.add(catLbl.toLowerCase());
              updatedAcceptedCats.push(catLbl);
            }
          });
        }

        const existingTopSvc = String(cartData.service || '').trim();
        const verEditId = makeEditId();
        const verReason = String(reason || '').trim() || `Verified/edited via Manager Dashboard (${action})`;
        const prevTot = Number(cartData.totalCost ?? cartData.totalAmount ?? cartData.total ?? 0);
        const prevDel = Number(cartData.deliveryFee ?? cartData.deliveryCharge ?? 0);
        const verDiff = Array.isArray(changes) && changes.length > 0 ? [...changes] : [];
        if (Math.abs(prevTot - resolvedFinalTotal) >= 0.01 && !verDiff.some((c) => c.field === 'totalCost')) {
          verDiff.push({ field: 'totalCost', label: 'Total Cost', from: prevTot, to: resolvedFinalTotal });
        }
        if (Math.abs(prevDel - Number(calc.deliveryFee || 0)) >= 0.01 && !verDiff.some((c) => c.field === 'deliveryFee')) {
          verDiff.push({ field: 'deliveryFee', label: 'Delivery Fee', from: prevDel, to: Number(calc.deliveryFee || 0) });
        }
        const cartPatch = {
          services: Array.isArray(cartData.services) ? nextServicesList : nextServicesMap,
          extraServices: [],
          serviceUnits: nextServiceUnits,
          ...(shouldPreservePricing ? {} : {
            serviceRates: nextServiceRates,
            serviceItemCosts: nextServiceItemCosts,
            breakdown: updatedBreakdown,
            deliveryFee: Math.round(calc.deliveryFee || 0),
            deliveryCharge: Math.round(calc.deliveryFee || 0),
            freeDeliveryApplied: Number(calc.deliveryFee || 0) <= 0,
            manualAmountOverride: Boolean(hasManualTotal && (resolvedFinalTotal === 0 || Math.abs(resolvedFinalTotal - Number(calc.total || 0)) >= 1)),
            total: resolvedFinalTotal,
            totalCost: resolvedFinalTotal,
            totalAmount: resolvedFinalTotal,
            amount: resolvedFinalTotal,
            finalAmount: resolvedFinalTotal,
            payableAmount: resolvedFinalTotal,
            calculatedAmount: resolvedFinalTotal,
            originalTotalCost: Math.max(0, Math.round((calc.subtotal || 0) + (calc.deliveryFee || 0) + (calc.convenienceFee || 0))),
            ...(hasManualTotal && resolvedFinalTotal === 0
              ? {
                  amountPaid: 0,
                  manualPaidAmount: 0,
                  amountDue: 0,
                  ...(cartData.partialBill && typeof cartData.partialBill === 'object'
                    ? { 'partialBill.laterAmount': 0, 'partialBill.total': 0 }
                    : {}),
                }
              : (shouldSyncPaidToTotal && resolvedFinalTotal > 0
                ? {
                    amountPaid: round2(resolvedFinalTotal),
                    manualPaidAmount: round2(resolvedFinalTotal),
                    amountDue: 0,
                    ...(cartData.partialBill && typeof cartData.partialBill === 'object'
                      ? { 'partialBill.laterAmount': 0, 'partialBill.total': round2(resolvedFinalTotal) }
                      : {}),
                  }
                : (Number(cartData.amountPaid || 0) > 0 || (Array.isArray(cartData.partialDeliveries) && cartData.partialDeliveries.length > 0)
                  ? (() => {
                      const pPaid = round2(Number(cartData.amountPaid || 0));
                      const nextDue = round2(Math.max(0, resolvedFinalTotal - pPaid));
                      return {
                        amountPaid: pPaid,
                        amountDue: nextDue,
                        ...(cartData.partialBill && typeof cartData.partialBill === 'object'
                          ? { 'partialBill.laterAmount': nextDue, 'partialBill.total': round2(resolvedFinalTotal) }
                          : {}),
                      };
                    })()
                  : {}))),
          }),
          serviceClothesCount: nextServiceClothesCount,
          totalItems: totalClothes,
          clothesWeightKg: totalKg,
          internalWeightKg: totalKg,
          riderRecordedWeightKg: totalKg,
          weight: totalKg,
          clothesCount: totalClothes,
          clothes: totalClothes,
          totalPieces: totalClothes,
          perKgDetails: nextPerKg,
          service_breakdown: compactBreakdown,
          servicesConfirmed: true,
          ...(updatedBagsArr ? { bags: updatedBagsArr } : {}),
          ...(updatedAcceptedCats ? { riderAcceptedCategories: updatedAcceptedCats } : {}),
          ...(singleWashLabel && (!existingTopSvc || washBucketFromHint(existingTopSvc))
            ? { service: singleWashLabel }
            : (!singleWashLabel && !existingTopSvc && activeLines[0]?.name
                ? { service: cleanOrderServiceName(activeLines[0].name) }
                : {})),
          weightUpdatedAt: serverTimestamp(),
          weightUpdatedBy: actor(),
          ...auditStamp(verReason, verEditId),
          updatedAt: serverTimestamp(),
        };

        tx.update(cartRef, cartPatch);
        syncedCartData = { ...cartData, ...cartPatch, id: row.id };
      }
    }
    syncedVerData = { ...cur, ...verPayload };
  });

  // Sync updated verification details (counts, kg, 4-category breakdown) onto linked jute bags
  if (action === 'edit' || action === 'verify') {
    try {
      const orderForSync = syncedCartData || {
        ...(row.order || {}),
        id: row.id,
        customerName: row.customer,
        userMobile: row.phone,
        service_breakdown: syncedBreakdown,
      };
      const verForSync = syncedVerData;
      const byOrderSnap = await getDocs(query(collection(db, 'jute_bags'), where('current_order_id', '==', row.id)));
      const bagDocsById = {};
      byOrderSnap.docs.forEach((d) => { bagDocsById[d.id] = { id: d.id, ...(d.data() || {}) }; });
      const refIds = [
        ...(Array.isArray(orderForSync?.juteBagIds) ? orderForSync.juteBagIds : []),
        ...(Array.isArray(orderForSync?.bags) ? orderForSync.bags.map((b) => b?.bagId || b?.bag_id) : []),
      ].filter(Boolean);
      const missingIds = [...new Set(refIds.map((x) => String(x).trim()).filter((id) => id && !bagDocsById[id]))];
      if (missingIds.length > 0) {
        const extraSnaps = await Promise.all(missingIds.map((bid) => getDoc(doc(db, 'jute_bags', bid)).catch(() => null)));
        extraSnaps.forEach((s) => {
          if (s?.exists() && String(s.data()?.current_order_id || '').trim() === String(row.id).trim()) {
            bagDocsById[s.id] = { id: s.id, ...(s.data() || {}) };
          }
        });
      }
      const activeBagList = Object.values(bagDocsById);
      if (activeBagList.length > 0) {
        const batch = writeBatch(db);
        const primaryBucket = SERVICE_BUCKETS.find(
          (b) => (syncedBreakdown?.[b.key]?.qty || 0) > 0 || (syncedBreakdown?.[b.key]?.kg || 0) > 0,
        );
        const activeWashBucketsInBreakdown = ['wash_and_iron', 'wash_and_fold'].filter(
          (k) => (syncedBreakdown?.[k]?.qty || 0) > 0 || (syncedBreakdown?.[k]?.kg || 0) > 0,
        );
        const onlyOneWashBucket = activeWashBucketsInBreakdown.length === 1 ? activeWashBucketsInBreakdown[0] : null;
        activeBagList.forEach((bagObj) => {
          const curBucket = classifyServiceBucket(bagObj.current_service || '');
          const curBucketActive = syncedBreakdown?.[curBucket]
            && ((syncedBreakdown[curBucket].qty || 0) > 0 || (syncedBreakdown[curBucket].kg || 0) > 0);
          const isStaleWashBag =
            onlyOneWashBucket !== null &&
            (curBucket === 'wash_and_fold' || curBucket === 'wash_and_iron') &&
            curBucket !== onlyOneWashBucket;
          const healToPrimary = (activeBagList.length === 1 && !curBucketActive && primaryBucket) || isStaleWashBag;
          const healedWashBucket = isStaleWashBag
            ? SERVICE_BUCKETS.find((b) => b.key === onlyOneWashBucket)
            : primaryBucket;
          const prefSvc = healToPrimary && healedWashBucket
            ? healedWashBucket.label
            : (bagObj.current_service || '');
          const prefLane = healToPrimary && healedWashBucket
            ? healedWashBucket.lane
            : (bagObj.service_lane || '');
          const fields = buildBagSyncFieldsFromOrder(orderForSync, verForSync, {
            bag: bagObj,
            bagId: bagObj.id,
            collectionName: 'cartdetails',
            preferredService: prefSvc,
            preferredLane: prefLane,
            explicitClothCount: activeBagList.length === 1 && syncedClothes > 0 ? syncedClothes : undefined,
          });
          batch.set(
            doc(db, 'jute_bags', bagObj.id),
            {
              ...fields,
              updated_at: serverTimestamp(),
              updated_by: actor(),
            },
            { merge: true },
          );
        });
        await batch.commit();
      }
    } catch (syncErr) {
      console.warn('saveB2cVerification bag sync skipped:', syncErr?.message || syncErr);
    }
  }
  logMgrStaffActivity('order_items_verified', `Verified/edited items on order ${row?.id || ''} (${action})${reason ? ` · ${reason}` : ''}`, '', { orderId: row?.id || '', action, reason });
}

/**
 * Store receipt for a picked-up B2C order: how many bags the store counted.
 * Kept next to the rider's count so a difference shows. Changing a count that
 * is already saved needs a reason; the old and new values stay in the history.
 */
export async function saveStoreReceipt(row, bags, reason = '') {
  const n = Math.round(Number(bags));
  if (!Number.isFinite(n) || n < 0 || n > 50) throw new Error('Enter the number of bags received (0 to 50).');
  const ref = doc(verCol, row.id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() : {};
    const prev = cur.storeReceipt || null;
    if (prev && Number(prev.bags) !== n && !String(reason).trim()) throw new Error('Enter why the count is being changed.');
    const picked = row.pickedBags || 0;
    const entry = prev
      ? historyEntry('receipt_changed', `${String(reason).trim() || 'Re-confirmed'} (store count ${prev.bags} → ${n})`,
        [{ field: 'storeReceipt.bags', from: prev.bags, to: n }])
      : historyEntry('receipt_confirmed', `Store received ${n} of ${picked} bag${picked === 1 ? '' : 's'}`);
    tx.set(ref, {
      source: 'b2c',
      orderId: row.id,
      pickupDate: cur.pickupDate || row.pickupDay,
      customer: cur.customer || row.customer,
      storeReceipt: { bags: n, pickedBags: picked, at: new Date().toISOString(), by: actor() },
      history: [...(cur.history || []), entry],
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
    }, { merge: true });
  });
  logMgrStaffActivity('store_receipt_confirmed', `Confirmed ${n} bag(s) received at store for order ${row.id}`, '', { orderId: row.id, bags: n });
}

/**
 * Marks / unmarks a B2C order as priority (adminSetOrderPriority callable):
 * the rider app shows it first, the customer gets a push and a pop-up.
 * Only open pickups and drops (server checks).
 */
export async function setB2cPriority(orderId, on, opts = {}) {
  const pickupByMs = Number(opts?.pickupByMs);
  const payload = {
    orderId,
    priority: Boolean(on),
    ...(on && Number.isFinite(pickupByMs) && pickupByMs > 0 ? { pickupByMs } : {}),
  };
  await httpsCallable(functions, 'adminSetOrderPriority')(payload);
  await setDoc(doc(verCol, orderId), {
    history: arrayUnion(historyEntry(on ? 'priority_on' : 'priority_off', on ? 'Marked priority' : 'Priority removed')),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  // Mirror priority pin onto any linked dark-store jute bags so Store Floor & Store App show it immediately.
  try {
    const bagSnap = await getDocs(query(collection(db, 'jute_bags'), where('current_order_id', '==', orderId)));
    if (!bagSnap.empty) {
      const batch = writeBatch(db);
      bagSnap.docs.forEach((d) => {
        batch.set(doc(db, 'jute_bags', d.id), {
          priority_pinned: Boolean(on),
          priority_pinned_at: on ? serverTimestamp() : null,
          updated_at: serverTimestamp(),
        }, { merge: true });
      });
      await batch.commit();
    }
  } catch (bagErr) {
    console.warn('setB2cPriority bag sync skipped:', bagErr?.message || bagErr);
  }
  logMgrStaffActivity('order_priority_updated', `${on ? 'Marked priority on' : 'Removed priority from'} order ${orderId}`, '', { orderId, priority: Boolean(on) });
}

/** Statuses where the pickup can still be moved / the delivery can be moved (mirrors the server). */
const RESCHEDULE_PICKUP_STATUSES = ['pending', 'in progress', 'pickup partner on the way', 'confirmed'];
const RESCHEDULE_DELIVERY_STATUSES = [
  'order picked up', 'picked up', 'reached laundry facility', 'ready for delivery',
  'delivery partner on the way', 'out for delivery', 'processing',
];

/** 'pickup' | 'delivery' | null: which stop of the order a manager can still move. */
export function rescheduleLegFor(orderStatus) {
  const s = String(orderStatus || 'pending').toLowerCase().trim().replace(/[_-]/g, ' ').replace(/\s+/g, ' ');
  if (RESCHEDULE_PICKUP_STATUSES.includes(s)) return 'pickup';
  if (RESCHEDULE_DELIVERY_STATUSES.includes(s)) return 'delivery';
  return null;
}

/**
 * Moves an order's pickup (before pickup) or delivery (after pickup) to `date`
 * (YYYY-MM-DD), keeping the time window unless `time` is given (managerRescheduleOrder
 * callable). The customer is asked to confirm and gets the usual WhatsApp; the rider
 * keeps the order. A pickup move shifts the delivery by the same days.
 */
export async function rescheduleB2cOrder(orderId, { leg, date, time = '', reason = '' }) {
  await httpsCallable(functions, 'managerRescheduleOrder')({ orderId, leg, date, time, reason });
  const text = `${leg === 'delivery' ? 'Delivery' : 'Pickup'} moved to ${date}${time ? ` (${time})` : ''}${reason ? ` — ${reason}` : ''}`;
  await setDoc(doc(verCol, orderId), {
    history: arrayUnion(historyEntry('reschedule', text)),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('order_rescheduled', `${orderId}: ${text}`, '', { orderId, leg, date, time, reason });
}

/**
 * Changes the channel an order came through (user_app | website | whatsapp | walk_in | other).
 * Writes cartdetails.leadSource, which the channel badge and filters read first; the previous
 * value is kept (leadSourceBefore) and the change is logged in the order's history.
 */
export async function setOrderChannel(orderId, channel, previous = '') {
  const batch = writeBatch(db);
  const editId = makeEditId();
  batch.update(doc(db, 'cartdetails', orderId), {
    leadSource: channel,
    leadSourceBefore: previous || deleteField(),
    leadSourceChangedBy: actor(),
    leadSourceChangedAt: serverTimestamp(),
    ...auditStamp(`Channel changed${previous ? ` from ${previous}` : ''} to ${channel}`, editId),
  });
  batch.set(doc(verCol, orderId), {
    history: arrayUnion(historyEntry('channel_change', `Channel changed${previous ? ` from ${previous}` : ''} to ${channel}`, [{ field: 'leadSource', label: 'Channel', from: previous || null, to: channel }], editId)),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  await batch.commit();
  logMgrStaffActivity('order_channel_changed', `Changed channel on ${orderId}${previous ? ` from ${previous}` : ''} to ${channel}`, '', { orderId, channel, previous });
}

const isPerksPassEntry = (entry) => {
  const kind = String(entry?.planKind || entry?.kind || '').trim().toLowerCase();
  const pid = String(entry?.planId || '').trim().toLowerCase();
  const label = String(entry?.planLabel || '').trim().toLowerCase();
  if (kind === 'perks') return true;
  if (pid.includes('premium_pass')) return false;
  return pid.includes('andes_pass') || label.includes('andes pass') || label.includes('andes_pass');
};

export { clearUnifiedSubscribersCache };

export function readCachedSubscribersAndPasses(opts = {}) {
  return readUnifiedSubscribersCache(opts)?.data ?? null;
}

/** Everyone who bought a monthly subscription or Andes Pass (managerSubscribers), strictly separated + unified 15m dedupe cache. */
export async function fetchSubscribersAndPasses({ light = false, force = false } = {}) {
  return loadUnifiedSubscribers(async ({ light: reqLight }) => {
    const res = await httpsCallable(functions, 'managerSubscribers')({ light: reqLight });
    const rawSubs = Array.isArray(res.data?.subscribers) ? res.data.subscribers : [];
    const rawPasses = Array.isArray(res.data?.passHolders) ? res.data.passHolders : [];
    const subscribers = rawSubs.filter((s) => !isPerksPassEntry(s));
    const passByUid = new Map();
    rawPasses.forEach((p) => {
      if (p?.uid) passByUid.set(p.uid, p);
    });
    // Defensive migration fallback if backend hasn't separated a legacy perks row yet
    rawSubs.filter(isPerksPassEntry).forEach((s) => {
      if (s?.uid && !passByUid.has(s.uid)) {
        passByUid.set(s.uid, {
          ...s,
          planLabel: s.planLabel || 'Andes Pass',
          legacyFromSubscription: true,
        });
      }
    });
    return {
      subscribers,
      passHolders: Array.from(passByUid.values()).sort((a, b) => (b.startMs ?? 0) - (a.startMs ?? 0)),
    };
  }, { light, force });
}

/** Everyone who bought a monthly laundry subscription (excludes Andes Pass perks). */
export async function fetchSubscribers({ light = false } = {}) {
  const { subscribers } = await fetchSubscribersAndPasses({ light });
  return subscribers;
}

/** Statuses a manager can set by hand (cancelling stays on the Cancel button). */
export const MANUAL_STATUSES = [
  'pending', 'pickup partner on the way', 'order picked up', 'reached laundry facility', 'processing',
  'ready for delivery', 'delivered',
];

/** Sets the order's status by hand (managerUpdateOrderStatus). Marking it delivered also finishes it. */
export async function changeOrderStatus(orderId, status, reason = '', extraMeta = null) {
  await httpsCallable(functions, 'managerUpdateOrderStatus')({ orderId, status, reason });
  const isDelivered = String(status || '').toLowerCase().trim() === 'delivered';
  const curEmail = auth.currentUser?.email || actor();
  const curName = auth.currentUser?.displayName || curEmail;
  const curUid = auth.currentUser?.uid || '';
  if (isDelivered) {
    const deliveredPatch = {
      lastEditedBy: curEmail,
      lastEditedByName: curName,
      lastEditedByRole: extraMeta?.actorRole || 'manager',
      lastEditedVia: 'manager_dashboard',
      lastEditedAt: serverTimestamp(),
      deliveredMarkedBy: curName,
      deliveredMarkedByEmail: curEmail,
      deliveredMarkedByUid: curUid,
      deliveredReason: extraMeta?.deliveredReason || 'manual_status_change',
      updatedAt: serverTimestamp(),
      ...(extraMeta?.orderPatch && typeof extraMeta.orderPatch === 'object' ? extraMeta.orderPatch : {}),
    };
    await setDoc(doc(db, 'cartdetails', orderId), deliveredPatch, { merge: true }).catch(() => {});
  }
  const outcomeSuffix = extraMeta?.paymentOutcomeLabel ? ` · Payment: ${extraMeta.paymentOutcomeLabel}` : '';
  await setDoc(doc(verCol, orderId), {
    history: arrayUnion(historyEntry('status_change', `Status set to "${status}"${reason ? ` — ${reason}` : ''}${outcomeSuffix}`)),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('order_status_changed', `Set order ${orderId} status to "${status}"${reason ? ` · ${reason}` : ''}${outcomeSuffix}`, '', { orderId, status, reason, ...(extraMeta?.paymentOutcome ? { paymentOutcome: extraMeta.paymentOutcome } : {}) });
}

import { formatAssignError } from './lib/errorGuidance';
export { formatAssignError };

/** Assigns (or reassigns) the order to a rider; the rider is notified, the old rider told. Enforces daily cap. */
export async function assignRiderToOrder(orderId, riderId, riderName = '', collectionName = 'cartdetails') {
  try {
    const res = await httpsCallable(functions, 'managerAssignOrder')({
      orderId,
      riderId,
      collection: collectionName || 'cartdetails',
    });
    if (collectionName === 'cartdetails') {
      await setDoc(doc(verCol, orderId), {
        history: arrayUnion(historyEntry('assign_rider', `Assigned to ${riderName || riderId}`)),
        updatedAt: serverTimestamp(),
        updatedBy: actor(),
      }, { merge: true }).catch(() => {});
    }
    logMgrStaffActivity('rider_assigned', `Assigned order ${orderId} to ${riderName || riderId}`, '', { orderId, riderId, riderName, collection: collectionName });
    return res?.data || {};
  } catch (err) {
    const wrapped = new Error(formatAssignError(err));
    wrapped.code = err?.code;
    wrapped.details = err?.details;
    throw wrapped;
  }
}

/** Unassigns an order from its current rider and returns it to the unassigned queue. */
export async function unassignRiderFromOrder(orderId, reason = '', collectionName = 'cartdetails') {
  const res = await httpsCallable(functions, 'managerUnassignOrder')({
    orderId,
    reason: String(reason || '').trim() || 'Unassigned by manager',
    collection: collectionName || 'cartdetails',
  });
  if (collectionName === 'cartdetails') {
    await setDoc(doc(verCol, orderId), {
      history: arrayUnion(historyEntry('unassign_rider', `Unassigned rider${reason ? ` — ${reason}` : ''}`)),
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
    }, { merge: true }).catch(() => {});
  }
  logMgrStaffActivity('rider_unassigned', `Unassigned rider from ${orderId}${reason ? ` · ${reason}` : ''}`, '', { orderId, reason, collection: collectionName });
  return res?.data || {};
}

/** Cancels an order with full actor attribution, clearing rider assignment and releasing any linked bags/slots. */
export async function cancelOrderAsManager(orderId, reason, collectionName = 'cartdetails', meta = {}) {
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId || cleanOrderId.includes('/') || cleanOrderId === '.' || cleanOrderId === '..') {
    throw new Error('Invalid order ID.');
  }
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) {
    throw new Error('Please provide a cancellation reason (at least 3 characters).');
  }
  const actorEmail = actor();
  const actorName = String(auth.currentUser?.displayName || actorEmail.split('@')[0] || '').trim();
  const actorRole = meta?.role
    ? String(meta.role).trim().toLowerCase()
    : (meta?.isDeveloper ? 'developer' : (meta?.isAdmin ? 'admin' : 'manager'));
  const targetCol = collectionName || 'cartdetails';
  if (targetCol === 'cartdetails') {
    const curSnap = await getDoc(doc(db, targetCol, cleanOrderId));
    if (curSnap.exists()) {
      const check = canCancelOrDeleteOrder(curSnap.data() || {});
      if (!check.allowed) {
        throw new Error(check.reason);
      }
    }
  }
  const res = await httpsCallable(functions, 'managerCancelOrder')({
    orderId: cleanOrderId,
    reason: cleanReason,
    collection: targetCol,
  });
  if (targetCol === 'cartdetails') {
    await setDoc(doc(verCol, cleanOrderId), {
      history: arrayUnion(historyEntry('cancel_order', `Order cancelled by ${actorRole} — ${cleanReason}`)),
      updatedAt: serverTimestamp(),
      updatedBy: actorEmail,
    }, { merge: true }).catch(() => {});
  }
  await setDoc(doc(db, targetCol, cleanOrderId), {
    zoneStatus: 'cancelled',
    cancelledByEmail: actorEmail,
    cancelledByName: actorName,
    cancelledByRole: actorRole,
    cancelledBySource: 'manager_dashboard',
    cancellationReason: cleanReason,
    cancelledAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }, { merge: true });
  logMgrStaffActivity('order_cancelled', `Cancelled order ${cleanOrderId} · Reason: ${cleanReason}`, '', { orderId: cleanOrderId, reason: cleanReason, collection: targetCol, role: actorRole });
  return res?.data || {};
}

/**
 * Fetches live audit trail records for a single order using single-field equality queries
 * (no composite Firestore indexes needed). Never throws if a collection query is blocked.
 */
export async function fetchOrderAuditEvents(orderId) {
  const cleanId = String(orderId || '').trim();
  if (!cleanId) return { bagEvents: [], staffEvents: [], errors: [] };
  const errors = [];
  const [bagSnap, prevBagSnap, staffSnap] = await Promise.all([
    getDocs(query(collection(db, 'bag_assignment_history'), where('order_id', '==', cleanId), limit(60))).catch((err) => { errors.push(err?.message || 'bag_history'); return null; }),
    getDocs(query(collection(db, 'bag_assignment_history'), where('previous_order_id', '==', cleanId), limit(40))).catch((err) => { errors.push(err?.message || 'prev_bag_history'); return null; }),
    getDocs(query(collection(db, 'b2b_admin_edits', '__staff_activity', 'entries'), where('metadata.orderId', '==', cleanId), limit(50))).catch((err) => { errors.push(err?.message || 'staff_activity'); return null; }),
  ]);
  const bagById = new Map();
  for (const d of [...(bagSnap?.docs || []), ...(prevBagSnap?.docs || [])]) {
    bagById.set(d.id, { id: d.id, ...(d.data() || {}) });
  }
  const evMs = (e) => {
    const t = e?.timestamp || e?.at || e?.createdAt;
    if (!t) return 0;
    if (typeof t?.toMillis === 'function') return t.toMillis();
    if (typeof t?.seconds === 'number' && Number.isFinite(t.seconds)) return t.seconds * 1000;
    const p = Date.parse(String(t));
    return Number.isNaN(p) ? 0 : p;
  };
  const bagEvents = [...bagById.values()].sort((a, b) => evMs(b) - evMs(a));
  const staffEvents = (staffSnap?.docs || [])
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => evMs(b) - evMs(a));
  return { bagEvents, staffEvents, errors };
}

/** Re-runs area-based auto assignment across all open orders. */
export async function adminReAutoAssignAll({ resetManualLocks = false } = {}) {
  const res = await httpsCallable(functions, 'adminReAutoAssignAll', { timeout: 120000 })({
    resetManualLocks: Boolean(resetManualLocks),
  });
  logMgrStaffActivity('re_auto_assign_all', `Triggered Re-Auto-Assign All (resetManualLocks: ${Boolean(resetManualLocks)})`, '', { resetManualLocks: Boolean(resetManualLocks) });
  return res?.data || {};
}

/** Moves all or selected open orders from one rider to another rider or auto-distributes by area. */
export async function adminMassReassignRider({
  fromRiderId,
  mode = 'auto_by_area',
  toRiderId = undefined,
  orderIds = undefined,
  markUnavailable = false,
} = {}) {
  const payload = {
    fromRiderId,
    mode,
    markUnavailable: Boolean(markUnavailable),
  };
  if (mode === 'to_rider' && toRiderId) payload.toRiderId = toRiderId;
  if (Array.isArray(orderIds) && orderIds.length > 0) payload.orderIds = orderIds;
  const res = await httpsCallable(functions, 'adminMassReassignRider', { timeout: 120000 })(payload);
  logMgrStaffActivity('rider_mass_reassigned', `Mass reassigned from ${fromRiderId} (${mode}${toRiderId ? ` → ${toRiderId}` : ''})`, '', payload);
  return res?.data || {};
}

/** Updates a rider's daily shift record (check-in / check-out / note / on-duty sync). */
export async function adminUpdateRiderShift({
  riderId,
  date,
  status = undefined,
  checkInAtMs = undefined,
  checkOutAtMs = undefined,
  note = undefined,
  syncOnDuty = undefined,
} = {}) {
  const payload = { riderId, date };
  if (status !== undefined) payload.status = status;
  if (checkInAtMs !== undefined) payload.checkInAtMs = checkInAtMs;
  if (checkOutAtMs !== undefined) payload.checkOutAtMs = checkOutAtMs;
  if (note !== undefined) payload.note = note;
  if (syncOnDuty !== undefined) payload.syncOnDuty = Boolean(syncOnDuty);
  const res = await httpsCallable(functions, 'adminUpdateRiderShift', { timeout: 60000 })(payload);
  logMgrStaffActivity('rider_shift_updated', `Updated shift for rider ${riderId} on ${date}${status ? ` → ${status}` : ''}`, '', payload);
  return res?.data || {};
}

/** Real-time subscription to `store_settings/config` (shared ref-counted channel). */
export function subscribeStoreConfig(callback, onError) {
  return subscribeSharedStoreConfig(callback, onError);
}

/** Real-time subscription to `rider_shifts` for a specific IST date ('YYYY-MM-DD'). */
export function subscribeRiderShifts(date, callback, onError) {
  const day = String(date || '').trim();
  if (!day) {
    callback({});
    return () => {};
  }
  return subscribeSharedRiderShifts(day, callback, onError);
}

/** Real-time subscription to today's past-days open orders alert doc (`alerts/past_days_open_orders_{date}`). */
export function subscribePastDaysAlert(date, callback, onError) {
  const day = String(date || '').trim();
  if (!day) {
    callback(null);
    return () => {};
  }
  return onSnapshot(
    doc(db, 'alerts', `past_days_open_orders_${day}`),
    (snap) => callback(snap.exists() ? { id: snap.id, ...(snap.data() || {}) } : null),
    (err) => {
      if (onError) onError(err);
    },
  );
}

/** One-shot count of open/assigned orders per rider today (reuses warm shared active orders = 0 reads). */
export async function fetchOpenRiderOrderCounts(max = 500) {
  const shared = getSharedActiveOrders();
  const docs = shared || (await getDocs(query(collection(db, 'cartdetails'), orderBy('createdAt', 'desc'), limit(max))).catch(() => null))?.docs?.map((d) => d.data() || {});
  const counts = {};
  if (!docs) return counts;
  for (const o of docs) {
    const { riderId } = resolveActiveLegAndRider(o);
    if (!ridOrEmpty(riderId)) continue;
    counts[riderId] = (counts[riderId] || 0) + 1;
  }
  return counts;
}
function ridOrEmpty(v) { return String(v || '').trim(); }

/**
 * Edits the pickup / delivery dates and time windows with no limits and no customer
 * confirmation (managerEditOrder). Send only what changed: { pickupDate, dropDate, pickupSlot, dropSlot }.
 */
export async function editOrderDetails(orderId, patch, summary = '') {
  await httpsCallable(functions, 'managerEditOrder')({ orderId, ...patch });
  await setDoc(doc(verCol, orderId), {
    history: arrayUnion(historyEntry('edit_details', summary || 'Order details edited')),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('order_edited', `Edited order ${orderId}${summary ? ` · ${summary}` : ''}`, '', { orderId, fields: Object.keys(patch || {}) });
}

/**
 * Marks an order as delayed with the date it will now be delivered (manager
 * note only: the customer's order and the rider are not touched). Pass
 * date = '' to clear the delay.
 */
export async function setB2cDelay(orderId, date, reason = '') {
  const clear = !date;
  await setDoc(doc(verCol, orderId), {
    managerDelay: clear ? deleteField() : { deliveryDate: date, reason, at: new Date().toISOString(), by: actor() },
    history: arrayUnion(historyEntry(clear ? 'delay_cleared' : 'delayed', clear ? 'Delay removed' : `Marked delayed — will be delivered on ${date}${reason ? ` (${reason})` : ''}`)),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('order_delay_updated', clear ? `Cleared delay note on ${orderId}` : `Set delay ETA ${date} on ${orderId}${reason ? ` · ${reason}` : ''}`, '', { orderId, date, cleared: clear });
}

/** Statuses from pickup until processing starts (mirrors the server). */
export const UPGRADABLE_STATUSES = ['order picked up', 'picked up', 'picked_up', 'reached laundry facility', 'reached_laundry'];

export const canUpgradeOrder = (orderStatus) =>
  UPGRADABLE_STATUSES.includes(String(orderStatus || '').toLowerCase().trim());

/**
 * Free service upgrade on a B2C order (managerUpgradeOrder callable): the
 * bill does not change; the customer gets a push and a pop-up.
 * op: 'add' | 'edit' | 'remove'. upgrade: { count, fromService, toService, itemType?, note? }
 */
export async function upgradeB2cOrder(orderId, op, { id, upgrade } = {}) {
  await httpsCallable(functions, 'managerUpgradeOrder')({ orderId, op, id, upgrade });
  const describe = (u) => u ? `${u.count}${u.itemType ? ` ${u.itemType}` : ''}: ${u.fromService} → ${u.toService}` : '';
  await setDoc(doc(verCol, orderId), {
    history: arrayUnion(historyEntry(`upgrade_${op}`, describe(upgrade) || 'Upgrade removed')),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('order_upgraded', `Upgrade (${op}) on order ${orderId}: ${describe(upgrade) || 'removed'}`, '', { orderId, op });
}

/**
 * Manager updates payment status, method, and amount on a B2C order.
 * Updates `cartdetails` and records audit history in `managerVerifications`.
 */
export async function updateB2cPayment(orderId, { status, method, amount, notes = '', settleDueOnly = false }) {
  const isPaid = status === 'paid' || status === 'completed';
  const nextPayStatus = isPaid ? 'completed' : status;
  const cartRef = doc(db, 'cartdetails', orderId);
  const verRef = doc(verCol, orderId);
  const editId = makeEditId();
  const safeNotes = String(notes ?? '').trim();
  const cleanNotes = safeNotes || (settleDueOnly ? `Remaining balance settled (${method})` : `Payment updated to ${status} (${method})`);
  let diffChanges = [];

  await runTransaction(db, async (tx) => {
    const cartSnap = await tx.get(cartRef);
    if (!cartSnap.exists()) {
      throw new Error(`Order ${orderId} does not exist in cartdetails.`);
    }
    const cartCur = cartSnap.data() || {};
    const verSnap = await tx.get(verRef);
    const verCur = verSnap.exists() ? verSnap.data() : {};
    const pMeta = getOrderPartialMeta(cartCur, { verification: verCur });
    const existingTotal = Number(cartCur.totalCost ?? cartCur.totalAmount ?? cartCur.total ?? pMeta.total ?? 0);
    const paidBefore = pMeta.amountPaid > 0 && !pMeta.isFullyPaid ? pMeta.amountPaid : Number(cartCur.amountPaid || 0);
    const dueBefore = pMeta.amountDue > 0 ? pMeta.amountDue : 0;

    diffChanges = [];
    const prevPayStatus = String(cartCur.paymentStatus || '');
    const wasPaidBefore = ['paid', 'completed', 'success', 'captured'].includes(prevPayStatus.toLowerCase()) || cartCur.paymentDoneOnDelivery === true || cartCur.isPaid === true;
    const hasPriorPaidTs = Boolean(cartCur.paidAt || cartCur.paymentRecordedAt || cartCur.deliveredAt || verCur.payment?.paidAt);
    if (prevPayStatus !== nextPayStatus) {
      diffChanges.push({ field: 'paymentStatus', label: 'Payment Status', from: prevPayStatus, to: nextPayStatus });
    }
    const prevMethod = String(cartCur.paymentMethod || '');
    if (prevMethod !== method) {
      diffChanges.push({ field: 'paymentMethod', label: 'Payment Method', from: prevMethod, to: method });
    }

    const hasExplicitAmount = !settleDueOnly && amount !== undefined && amount !== null && amount !== '' && Number.isFinite(Number(amount));
    const resolvedTotal = hasExplicitAmount ? Math.max(0, Number(amount)) : existingTotal;
    const stampPaidAtNow = isPaid && (!wasPaidBefore || !hasPriorPaidTs);
    const cartPatch = {
      paymentStatus: nextPayStatus,
      paymentMethod: method,
      paymentMethodOnDelivery: method,
      paymentDoneOnDelivery: isPaid,
      isPaid,
      ...(stampPaidAtNow ? { paidAt: serverTimestamp() } : {}),
      paymentUpdatedAt: serverTimestamp(),
      paymentUpdatedBy: actor(),
      ...auditStamp(cleanNotes, editId),
      updatedAt: serverTimestamp(),
    };
    if (isPaid) {
      const nextPaidVal = hasExplicitAmount
        ? round2(resolvedTotal)
        : round2(resolvedTotal > 0 ? resolvedTotal : (paidBefore + dueBefore));
      cartPatch.amountPaid = nextPaidVal;
      cartPatch.manualPaidAmount = nextPaidVal;
      cartPatch.amountDue = 0;
      if (cartCur.partialBill && typeof cartCur.partialBill === 'object') {
        cartPatch['partialBill.laterAmount'] = 0;
        cartPatch['partialBill.total'] = round2(resolvedTotal);
        cartPatch['partialBill.laterPaidAt'] = serverTimestamp();
      }
      if (dueBefore > 0) {
        diffChanges.push({ field: 'amountDue', label: 'Balance Settled', from: dueBefore, to: 0 });
      }
    } else if (hasExplicitAmount && resolvedTotal === 0) {
      cartPatch.amountPaid = 0;
      cartPatch.manualPaidAmount = 0;
      cartPatch.amountDue = 0;
      if (cartCur.partialBill && typeof cartCur.partialBill === 'object') {
        cartPatch['partialBill.laterAmount'] = 0;
        cartPatch['partialBill.total'] = 0;
      }
    } else if (hasExplicitAmount && (paidBefore > 0 || pMeta.hadPartialDeliveries)) {
      const nextDue = round2(Math.max(0, resolvedTotal - paidBefore));
      cartPatch.amountPaid = round2(paidBefore);
      cartPatch.amountDue = nextDue;
      if (cartCur.partialBill && typeof cartCur.partialBill === 'object') {
        cartPatch['partialBill.laterAmount'] = nextDue;
        cartPatch['partialBill.total'] = round2(resolvedTotal);
      }
    }
    if (hasExplicitAmount) {
      const nextAmt = Math.max(0, Number(amount));
      const prevAmt = Number(cartCur.totalCost ?? cartCur.totalAmount ?? cartCur.total ?? 0);
      const existingBd = cartCur.breakdown && typeof cartCur.breakdown === 'object' ? cartCur.breakdown : {};
      const bdSub = Number(existingBd.subtotal ?? ((Number(existingBd.perKg?.subtotal) || 0) + (Number(existingBd.perPiece?.subtotal) || 0))) || 0;
      const bdFees = existingBd.fees && typeof existingBd.fees === 'object' ? existingBd.fees : {};
      const subDiscount = Number(existingBd.subscription?.discount ?? cartCur.subscriptionDiscount) || 0;
      const promoDiscount = Number(bdFees.promotionDiscount ?? cartCur.promotionDiscount) || 0;
      const passDiscount = Number(bdFees.passSteamIroningDiscount ?? cartCur.passSteamIroningDiscount) || 0;
      const riderTip = Number(cartCur.riderTip ?? bdFees.riderTip) || 0;
      const expectedTotal = bdSub > 0
        ? Math.max(
            0,
            bdSub
              + (Number(bdFees.chargesSubtotal) || 0)
              + (Number(bdFees.convenienceFee) || 0)
              + riderTip
              - (Number(bdFees.walletAmountUsed) || 0)
              - (Number(bdFees.couponDiscount) || 0)
              - promoDiscount
              - passDiscount
              - subDiscount,
          )
        : nextAmt;
      cartPatch.total = nextAmt;
      cartPatch.totalCost = nextAmt;
      cartPatch.totalAmount = nextAmt;
      cartPatch.amount = nextAmt;
      cartPatch.finalAmount = nextAmt;
      cartPatch.payableAmount = nextAmt;
      cartPatch.calculatedAmount = nextAmt;
      cartPatch.manualAmountOverride = nextAmt === 0
        ? bdSub > 0
        : (bdSub > 0 ? Math.abs(nextAmt - expectedTotal) >= 1 : Math.abs(prevAmt - nextAmt) >= 0.01);
      if (Object.keys(existingBd).length > 0) {
        cartPatch.breakdown = {
          ...existingBd,
          total: Math.round(nextAmt),
          totalCost: Math.round(nextAmt),
        };
      }
      if (Math.abs(prevAmt - nextAmt) >= 0.01) {
        diffChanges.push({ field: 'totalCost', label: 'Total Cost', from: prevAmt, to: nextAmt });
      }
    }
    tx.update(cartRef, cartPatch);

    const nextVerAmount = settleDueOnly
      ? existingTotal
      : (hasExplicitAmount
        ? Math.max(0, Number(amount))
        : (verCur.payment?.amount !== undefined ? verCur.payment.amount : existingTotal));
    const resolvedPickupDay = verCur.pickupDate || pickupDay(cartCur) || istDay(new Date());
    const resolvedCustomer = verCur.customer || String(cartCur.customerName || cartCur.userName || cartCur.name || '').trim();
    const nextVerPaidAmount = isPaid
      ? (hasExplicitAmount ? round2(resolvedTotal) : round2(resolvedTotal > 0 ? resolvedTotal : (paidBefore + dueBefore)))
      : (hasExplicitAmount && resolvedTotal === 0 ? 0 : (paidBefore > 0 ? round2(paidBefore) : 0));
    const preservedVerPaidAt = verCur.payment?.paidAt || (cartCur.paidAt && typeof cartCur.paidAt?.toDate === 'function' ? cartCur.paidAt.toDate().toISOString() : (typeof cartCur.paidAt === 'string' ? cartCur.paidAt : undefined));
    tx.set(verRef, {
      ...verCur,
      source: 'b2c',
      orderId,
      pickupDate: resolvedPickupDay,
      ...(resolvedCustomer ? { customer: resolvedCustomer } : {}),
      payment: {
        ...(verCur.payment || {}),
        status,
        method,
        amount: nextVerAmount,
        paidAmount: nextVerPaidAmount,
        notes: safeNotes,
        ...(stampPaidAtNow
          ? { paidAt: new Date().toISOString() }
          : (preservedVerPaidAt ? { paidAt: preservedVerPaidAt } : {})),
        updatedAt: new Date().toISOString(),
        updatedBy: actor(),
      },
      history: [
        ...(verCur.history || []),
        historyEntry('update_payment', cleanNotes, diffChanges, editId),
      ],
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
    }, { merge: true });
  });
  logMgrStaffActivity('order_payment_updated', `Updated payment on ${orderId}: ${status} (${method})${amount !== undefined && amount !== '' ? ` ₹${amount}` : ''}`, '', { orderId, status, method, amount, editId, changes: diffChanges });
}

/**
 * Mark or unmark an order as a test order so it is excluded from revenue,
 * UPI & Payments, KPI counts, dispatch stats, delays, checklist, and reports.
 * Never writes assignmentFields() or serverOnlyOrderFields().
 */
export async function setOrderTestFlag(orderId, isTest, reason = '') {
  const cleanOrderId = String(orderId || '').trim();
  if (!cleanOrderId || cleanOrderId.includes('/')) {
    throw new Error('Invalid order ID.');
  }
  const flag = Boolean(isTest);
  const cleanReason = String(reason || '').trim() || (flag ? 'Marked as test order' : 'Restored to real orders');
  const cartRef = doc(db, 'cartdetails', cleanOrderId);
  const verRef = doc(verCol, cleanOrderId);
  const editId = makeEditId();

  await runTransaction(db, async (tx) => {
    const cartSnap = await tx.get(cartRef);
    if (!cartSnap.exists()) {
      throw new Error(`Order ${cleanOrderId} does not exist in cartdetails.`);
    }
    const cartCur = cartSnap.data() || {};
    const verSnap = await tx.get(verRef);
    const verCur = verSnap.exists() ? verSnap.data() : {};
    const resolvedPickupDay = verCur.pickupDate || pickupDay(cartCur) || istDay(new Date());
    const resolvedCustomer = verCur.customer || String(cartCur.customerName || cartCur.userName || cartCur.name || '').trim();

    tx.update(cartRef, {
      isTestOrder: flag,
      isTest: flag,
      testOrder: flag,
      testOrderMarkedAt: flag ? serverTimestamp() : deleteField(),
      testOrderMarkedBy: flag ? actor() : deleteField(),
      testOrderReason: flag ? cleanReason : deleteField(),
      ...auditStamp(cleanReason, editId),
      updatedAt: serverTimestamp(),
    });

    tx.set(verRef, {
      source: 'b2c',
      orderId: cleanOrderId,
      pickupDate: resolvedPickupDay,
      ...(resolvedCustomer ? { customer: resolvedCustomer } : {}),
      isTestOrder: flag,
      history: arrayUnion(historyEntry('test_order_flag', cleanReason, [{ field: 'isTestOrder', label: 'Test Order', from: Boolean(cartCur.isTestOrder || cartCur.isTest), to: flag }], editId)),
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
    }, { merge: true });
  });

  logMgrStaffActivity(
    'order_test_flag_updated',
    `${flag ? 'Marked' : 'Unmarked'} order ${cleanOrderId} as test order${reason ? ` · ${reason}` : ''}`,
    '',
    { orderId: cleanOrderId, isTestOrder: flag, reason: cleanReason, editId },
  );
}

let _activeRidersFetchCache = { at: 0, list: null, promise: null };

/**
 * Fetch active riders from `riders` collection for manager assignment.
 * Reuses the warm shared riders listener (0 reads) or a 60s cached query.
 */
export async function fetchActiveRiders() {
  const shared = getSharedRiders();
  if (shared?.activeRiders) return shared.activeRiders;
  if (_activeRidersFetchCache.list && Date.now() - _activeRidersFetchCache.at < 60000) {
    return _activeRidersFetchCache.list;
  }
  if (_activeRidersFetchCache.promise) return _activeRidersFetchCache.promise;
  _activeRidersFetchCache.promise = getDocs(collection(db, 'riders'))
    .then((snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ...data,
            name: data.name || data.riderName || 'Rider',
            phone: data.phone || data.mobile || '',
            onDuty: data.onDuty === true,
            isActive: data.isActive !== false,
            activeCount: Number(data.activeOrderCount) || 0,
          };
        })
        .filter((r) => isActiveDispatchRider(r))
        .sort((a, b) => {
          if (a.onDuty !== b.onDuty) return a.onDuty ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      _activeRidersFetchCache.list = list;
      _activeRidersFetchCache.at = Date.now();
      return list;
    })
    .catch((err) => {
      console.error('fetchActiveRiders error:', err);
      return _activeRidersFetchCache.list || [];
    })
    .finally(() => {
      _activeRidersFetchCache.promise = null;
    });
  return _activeRidersFetchCache.promise;
}

const ORDER_CHANNEL_META = {
  walk_in: {
    source: 'walk_in',
    leadSource: 'walk_in',
    orderSource: 'walk_in',
    orderChannel: 'Walk-in',
    selectionSource: 'outlet',
    isWalkIn: true,
    missedOnlineRecovery: false,
    defaultHasPickup: false,
    reasonLabel: 'Walk-in order created at store counter',
  },
  online_missed: {
    source: 'user_app',
    leadSource: 'user_app',
    orderSource: 'app_website',
    orderChannel: 'App / Website',
    selectionSource: 'app',
    isWalkIn: false,
    missedOnlineRecovery: true,
    defaultHasPickup: true,
    reasonLabel: 'App / Website order created manually',
  },
  phone_call: {
    source: 'call',
    leadSource: 'call',
    orderSource: 'call',
    orderChannel: 'Call',
    selectionSource: 'call',
    isWalkIn: false,
    missedOnlineRecovery: false,
    defaultHasPickup: true,
    reasonLabel: 'Phone call order created manually',
  },
  whatsapp: {
    source: 'whatsapp',
    leadSource: 'whatsapp',
    orderSource: 'whatsapp',
    orderChannel: 'WhatsApp',
    selectionSource: 'whatsapp',
    isWalkIn: false,
    missedOnlineRecovery: false,
    defaultHasPickup: true,
    reasonLabel: 'WhatsApp order created manually',
  },
};

const WORKER_BAG_CODE_PREFIX = (bag, bagId) => String(bag?.bagCode || bag?.short_code || bagId || '').trim().toUpperCase();

let subscribersSearchCache = { ts: 0, list: null, promise: null };

/**
 * Search existing customers & subscribers (by Name, Phone, Address, Email, or Subscription ID).
 * Combines live subscriber data (`managerSubscribers` + `users` queries) with dashboard orders.
 */
export async function searchCustomersAndSubscriptions(rawQuery, recentRows = []) {
  const qText = String(rawQuery || '').trim().toLowerCase();
  const digits = qText.replace(/\D/g, '');
  const now = Date.now();

  if (!subscribersSearchCache.list || now - subscribersSearchCache.ts > 120000) {
    if (!subscribersSearchCache.promise) {
      subscribersSearchCache.promise = (async () => {
        try {
          let subOk = false;
          let userOk = false;
          const cachedSubs = readUnifiedSubscribersCache({ requireFull: false })?.data;
          const [subList, userSnap] = await Promise.all([
            cachedSubs?.subscribers
              ? Promise.resolve(cachedSubs.subscribers).then((res) => { subOk = true; return res; })
              : fetchSubscribers({ light: true }).then((res) => { subOk = true; return res; }).catch(() => []),
            getDocs(query(collection(db, 'users'), limit(400))).then((res) => { userOk = true; return res; }).catch(() => null),
          ]);
          const merged = new Map();
          const upsert = (uid, data) => {
            if (!uid) return;
            const prev = merged.get(uid) || {};
            merged.set(uid, { ...prev, ...data, uid });
          };
          (userSnap?.docs || []).forEach((d) => {
            const u = d.data() || {};
            const plan = u.subscriptionPlan && typeof u.subscriptionPlan === 'object' ? u.subscriptionPlan : null;
            const rawEmail = String(u.primaryEmail || u.email || '').trim();
            upsert(d.id, {
              uid: d.id,
              name: String(u.name || u.fullName || u.userName || u.displayName || '').trim(),
              phone: String(u.mobile || u.phone || u.phoneNumber || u.mobileNumber || '').trim(),
              email: rawEmail.toLowerCase().endsWith('@laundry.app') ? '' : rawEmail,
              address: String(u.defaultAddress || u.address || [u.room, u.society || u.hostel].filter(Boolean).join(', ') || '').trim(),
              hasActiveSub: Boolean(u.subscriptionActive),
              subscriptionId: String(u.subscriptionId || u.subscriptionPlanId || plan?.planId || plan?.id || '').trim(),
              subscriptionPlanId: String(u.subscriptionPlanId || plan?.planId || plan?.id || '').trim(),
              subscriptionPlanLabel: String(plan?.label || plan?.name || u.subscriptionPlanLabel || u.subscriptionPlanId || '').trim(),
              subscriptionPlan: plan,
              subscriptionExpiryDate: u.subscriptionExpiryDate || u.subscriptionExpiry || null,
            });
          });
          (subList || []).forEach((s) => {
            const uid = String(s.uid || s.userId || s.id || '').trim();
            if (!uid) return;
            const plan = s.subscriptionPlan && typeof s.subscriptionPlan === 'object' ? s.subscriptionPlan : null;
            const rawAddr = Array.isArray(s.addresses) && s.addresses.length
              ? (typeof s.addresses[0] === 'string' ? s.addresses[0] : s.addresses[0]?.address || '')
              : (s.defaultAddress || s.address || '');
            upsert(uid, {
              uid,
              name: String(s.name || s.userName || '').trim(),
              phone: String(s.mobile || s.phone || s.phoneNumber || '').trim(),
              email: String(s.email || s.primaryEmail || '').trim(),
              address: String(rawAddr || '').trim(),
              hasActiveSub: Boolean(s.subscriptionActive ?? s.active ?? true),
              subscriptionId: String(s.subscriptionId || s.subscriptionPlanId || s.planId || plan?.planId || '').trim(),
              subscriptionPlanId: String(s.subscriptionPlanId || s.planId || plan?.planId || '').trim(),
              subscriptionPlanLabel: String(s.planLabel || s.subscriptionPlanLabel || plan?.label || plan?.name || s.subscriptionPlanId || '').trim(),
              subscriptionPlan: plan || (s.subscriptionPlanId ? { planId: s.subscriptionPlanId, label: s.planLabel || s.subscriptionPlanLabel || s.subscriptionPlanId } : null),
              subscriptionExpiryDate: s.subscriptionExpiryDate || s.expiryDate || null,
            });
          });
          if (subOk || userOk) {
            subscribersSearchCache.list = [...merged.values()];
            subscribersSearchCache.ts = Date.now();
          } else {
            subscribersSearchCache.list = null;
          }
        } finally {
          subscribersSearchCache.promise = null;
        }
      })();
    }
    await subscribersSearchCache.promise;
  }

  // Exact indexed lookup when query looks like a mobile number or UID and cache missed
  const resultsMap = new Map();
  const addCandidate = (c, sourceTag) => {
    const key = String(c.uid || `${c.phone || ''}_${c.name || ''}_${c.address || ''}`).trim().toLowerCase();
    if (!key) return;
    const prev = resultsMap.get(key);
    resultsMap.set(key, prev ? { ...c, ...prev, hasActiveSub: Boolean(prev.hasActiveSub || c.hasActiveSub), subscriptionId: prev.subscriptionId || c.subscriptionId || '', subscriptionPlanId: prev.subscriptionPlanId || c.subscriptionPlanId || '', subscriptionPlanLabel: prev.subscriptionPlanLabel || c.subscriptionPlanLabel || '' } : { ...c, sourceTag });
  };

  (subscribersSearchCache.list || []).forEach((c) => addCandidate(c, 'user'));
  (recentRows || []).forEach((r) => {
    const raw = r.order || r.raw || {};
    const name = String(r.customer || r.userName || raw.userName || raw.customerName || '').trim();
    const phone = String(r.phone || raw.userMobile || raw.phoneNumber || raw.phone || '').trim();
    const addr = String(r.area || r.address || raw.address || raw.location?.address || '').trim();
    const uid = String(r.userId || raw.userId || '').trim();
    if (!name && !phone) return;
    addCandidate({
      uid: uid || (!isPlaceholderPhone(phone) ? `order_${phone || name}` : `order_${r.id || `${name}_${addr}`}`),
      isRealUserId: Boolean(uid),
      name,
      phone,
      email: String(raw.userEmail || raw.email || '').trim(),
      address: addr,
      hasActiveSub: Boolean(r.isSubscription || raw.subscriptionOrder || raw.usesSubscription),
      subscriptionId: String(raw.subscriptionId || raw.subscriptionPlanId || '').trim(),
      subscriptionPlanId: String(raw.subscriptionPlanId || '').trim(),
      subscriptionPlanLabel: String(raw.subscriptionPlanLabel || raw.subscriptionPlan?.label || '').trim(),
      subscriptionPlan: raw.subscriptionPlan || null,
    }, 'order');
  });

  if (!qText && resultsMap.size > 0) {
    return [...resultsMap.values()]
      .filter((c) => c.hasActiveSub || c.name)
      .sort((a, b) => Number(Boolean(b.hasActiveSub)) - Number(Boolean(a.hasActiveSub)))
      .slice(0, 12);
  }

  const matches = [];
  for (const c of resultsMap.values()) {
    const hay = [
      c.name,
      c.phone,
      c.address,
      c.email,
      c.subscriptionId,
      c.subscriptionPlanId,
      c.subscriptionPlanLabel,
      c.uid,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const phoneDigits = String(c.phone || '').replace(/\D/g, '');
    const hit = hay.includes(qText) || (digits.length >= 4 && phoneDigits.includes(digits));
    if (hit) matches.push(c);
  }

  matches.sort((a, b) => {
    const aSub = a.hasActiveSub ? 1 : 0;
    const bSub = b.hasActiveSub ? 1 : 0;
    if (aSub !== bSub) return bSub - aSub;
    const aStart = String(a.name || '').toLowerCase().startsWith(qText) ? 1 : 0;
    const bStart = String(b.name || '').toLowerCase().startsWith(qText) ? 1 : 0;
    return bStart - aStart;
  });

  return matches.slice(0, 20);
}

/** Fetches Free / all jute bags + dark_store_slots (reuses warm shared live stores = 0 reads). */
export async function fetchCreateOrderBagContext() {
  const sharedBags = getSharedJuteBags();
  const sharedSlots = getSharedDarkStoreSlots();
  if (sharedBags?.bags && sharedSlots) {
    return { bags: sharedBags.bags, slots: sharedSlots };
  }
  const [bagSnap, slotSnap] = await Promise.all([
    sharedBags?.bags ? Promise.resolve(null) : getDocs(collection(db, 'jute_bags')).catch(() => null),
    sharedSlots ? Promise.resolve(null) : getDocs(collection(db, 'dark_store_slots')).catch(() => null),
  ]);
  const bags = sharedBags?.bags || (bagSnap?.docs || []).map((d) => ({ id: d.id, ...d.data() }));
  const slots = sharedSlots || (slotSnap?.docs || []).map((d) => ({ slotId: d.id, ...d.data() }));
  return { bags, slots };
}

/**
 * Unified B2C Manual Order Creation (Walk-in / Missed Online / Phone Call / WhatsApp)
 * with optional Phone Number, Subscription Backlinking, and atomic 1-step Jute Bag linking.
 */
const PLACEHOLDER_CUSTOMER_NAMES = new Set([
  'unknown',
  'unknown order',
  'unknown customer',
  'unnamed',
  'unnamed customer',
  'andes customer',
  'website customer',
  'regular customer',
  'customer',
  'walk-in',
  'walk in',
  'walk-in customer',
  'walkin',
  'user',
  'guest',
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
]);

export function validateCustomerName(raw) {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length < 2) {
    return 'Please enter a valid customer name (at least 2 characters).';
  }
  if (/^[0-9\s\-_.,/#+()]+$/.test(trimmed)) {
    return 'Customer name cannot be only numbers or symbols.';
  }
  if (PLACEHOLDER_CUSTOMER_NAMES.has(trimmed.toLowerCase())) {
    return "Please enter the customer's actual name, not a placeholder.";
  }
  return null;
}

export function validatePhoneNumber(raw, { required = false } = {}) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) {
    return required ? 'Please enter a valid 10-digit phone number.' : null;
  }
  const ten = digits.length > 10 ? digits.slice(-10) : digits;
  if (ten.length < 10) {
    return 'Phone number should be 10 digits (or leave it blank if unknown).';
  }
  if (/^(\d)\1{9}$/.test(ten) || /^0{6,}/.test(digits)) {
    return 'Enter a real phone number (placeholder numbers like 0000000000 are not allowed).';
  }
  return null;
}

/** Direct indexed lookup by 10-digit phone for Subscription & Andes Pass auto-detection (bypasses 400-doc cache). */
export async function lookupCustomerByPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const last10 = digits.slice(-10);
  const variants = [last10, `+91${last10}`, `91${last10}`, `0${last10}`];

  const [uMobile, uPhone, passSnap, cartSnap] = await Promise.all([
    getDocs(query(collection(db, 'users'), where('mobile', 'in', variants), limit(5))).catch(() => null),
    getDocs(query(collection(db, 'users'), where('phone', 'in', variants), limit(5))).catch(() => null),
    getDocs(query(collection(db, 'andes_pass_memberships'), where('phone', 'in', variants), limit(5))).catch(() => null),
    getDocs(query(collection(db, 'cartdetails'), where('userMobile', 'in', variants), limit(5))).catch(() => null),
  ]);

  const userDoc = uMobile?.docs?.[0] || uPhone?.docs?.[0] || null;
  const u = userDoc ? (userDoc.data() || {}) : null;
  const uid = userDoc ? userDoc.id : '';

  let passDoc = passSnap?.docs?.[0]?.data?.() || null;
  if (!passDoc && uid) {
    const byUid = await getDoc(doc(db, 'andes_pass_memberships', uid)).catch(() => null);
    if (byUid?.exists()) passDoc = byUid.data() || null;
  }
  const toMsVal = (v) => {
    if (!v) return 0;
    if (typeof v?.toMillis === 'function') return v.toMillis();
    if (typeof v?.seconds === 'number' && Number.isFinite(v.seconds)) return v.seconds * 1000;
    if (typeof v?._seconds === 'number' && Number.isFinite(v._seconds)) return v._seconds * 1000;
    if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
    const p = Date.parse(String(v));
    return Number.isNaN(p) ? 0 : p;
  };
  const latestOrder = cartSnap?.docs?.map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => toMsVal(b.orderTimestamp || b.createdAt) - toMsVal(a.orderTimestamp || a.createdAt))[0] || null;

  if (!u && !passDoc && !latestOrder) return null;

  const nowMs = Date.now();
  const subExpiryMs = toMsVal(u?.subscriptionExpiryDate || u?.subscriptionExpiry);
  const hasActiveSub = Boolean(u?.subscriptionActive === true && (!subExpiryMs || subExpiryMs > nowMs));
  const passExpiryMs = toMsVal(passDoc?.expiresAt || passDoc?.expiryDate || u?.passExpiryDate);
  const hasActivePass = Boolean(
    (passDoc?.active === true && (!passExpiryMs || passExpiryMs > nowMs)) ||
    (u?.passActive === true && (!passExpiryMs || passExpiryMs > nowMs))
  );
  const plan = u?.subscriptionPlan && typeof u.subscriptionPlan === 'object' ? u.subscriptionPlan : null;

  return {
    uid: uid || String(latestOrder?.userId || ''),
    isRealUserId: Boolean(uid),
    name: String(u?.name || u?.fullName || u?.displayName || latestOrder?.userName || latestOrder?.customerName || '').trim(),
    phone: `+91${last10}`,
    address: String(u?.defaultAddress || u?.address || latestOrder?.address || '').trim(),
    area: String(latestOrder?.areaKey || latestOrder?.area || '').trim(),
    latitude: latestOrder?.location?.latitude ?? null,
    longitude: latestOrder?.location?.longitude ?? null,
    hasActiveSub,
    subscriptionId: String(u?.subscriptionId || u?.subscriptionPlanId || plan?.planId || '').trim(),
    subscriptionPlanId: String(u?.subscriptionPlanId || plan?.planId || '').trim(),
    subscriptionPlanLabel: String(plan?.label || plan?.name || u?.subscriptionPlanLabel || u?.subscriptionPlanId || '').trim(),
    subscriptionPlan: plan,
    hasActivePass,
    passPlanId: String(passDoc?.planId || u?.passPlanId || 'andes_pass').trim(),
    passPlanLabel: String(passDoc?.planLabel || passDoc?.name || u?.passPlanLabel || 'Andes Pass').trim(),
  };
}

/**
 * Updates services/items/weights/bags/notes on an active order without touching
 * assignmentFields() or serverOnlyOrderFields().
 */
export async function updateOrderServicesAndItems(orderId, {
  lines = [],
  notes = null,
  customerPatch = null,
  newBags = [],
  pricesCatalog = {},
  calculatedTotal = null,
} = {}) {
  const orderRef = doc(db, 'cartdetails', orderId);
  const orderSnap = await getDoc(orderRef);
  if (!orderSnap.exists()) throw new Error('Order not found.');
  const orderData = orderSnap.data() || {};
  const isInstant = Boolean(orderData.ultraFastDelivery || orderData.isInstant);
  const suffix = isInstant ? 'instant' : 'regular';

  const cleanLines = reconcileExclusiveWashLines(
    (lines || [])
      .filter((l) => String(l?.name || '').trim())
      .map((l) => ({
        name: cleanOrderServiceName(l.name),
        rawKey: String(l.rawKey || l.name).trim(),
        group: l.group || 'other',
        unit: String(l.unit || '').toLowerCase() === 'kg' || l.isKg === true || l.group === 'wash_fold' || l.group === 'wash_iron' ? 'kg' : 'piece',
        isKg: String(l.unit || '').toLowerCase() === 'kg' || l.isKg === true || l.group === 'wash_fold' || l.group === 'wash_iron',
        kg: Math.round((Number(l.kg) || 0) * 100) / 100,
        qty: Math.max(0, Math.round(Number(l.qty) || 0)),
        rate: Number(l.rate) || 0,
      })),
  );

  const calc = calculateB2cPrice(orderData, cleanLines, pricesCatalog);
  const calcItems = Array.isArray(calc.items) ? calc.items : [];
  const origSvcMap = orderData.services && typeof orderData.services === 'object' && !Array.isArray(orderData.services) ? orderData.services : null;
  const resolveSvcKey = (l, ci) => {
    const rk = String(ci?.rawKey || l.rawKey || '').trim();
    const disp = cleanOrderServiceName(l.name || rk);
    if (origSvcMap && rk && Object.prototype.hasOwnProperty.call(origSvcMap, rk)) return rk;
    if (origSvcMap) {
      const dispLow = disp.toLowerCase();
      const foundKey = Object.keys(origSvcMap).find((k) => cleanOrderServiceName(k).toLowerCase() === dispLow);
      if (foundKey) return foundKey;
    }
    if (/_(regular|instant|premium|express|deal)$/i.test(rk)) return rk;
    return `${disp || 'Service'}_${suffix}`;
  };

  const servicesMap = {};
  const servicesList = [];
  const serviceUnits = {};
  const serviceRates = {};
  const serviceItemCosts = {};
  const serviceClothesCount = {};
  const perKgDetails = {};
  let totalKg = 0;
  let totalClothes = 0;

  cleanLines.forEach((l, idx) => {
    const ci = calcItems[idx];
    const isKg = ci ? Boolean(ci.isKg) : l.unit === 'kg';
    const disp = cleanOrderServiceName(l.name || l.rawKey || 'Service');
    const key = resolveSvcKey(l, ci);
    const rate = Number(ci?.rate ?? l.rate) || 0;
    const lineCost = Number(ci?.amount ?? Math.round((isKg ? l.kg : l.qty) * rate * 100) / 100) || 0;
    servicesMap[key] = isKg ? 1 : l.qty;
    serviceUnits[key] = isKg ? 'kg' : 'piece';
    serviceRates[key] = rate;
    serviceItemCosts[key] = lineCost;
    serviceClothesCount[key] = l.qty;
    if (isKg) {
      perKgDetails[disp] = { weight: l.kg, count: l.qty, rate, subtotal: lineCost };
      totalKg += l.kg;
    }
    totalClothes += l.qty;
    servicesList.push({
      service: disp,
      serviceName: disp,
      name: disp,
      quantity: l.qty,
      pieces: l.qty,
      weight: isKg ? l.kg : 0,
      price: rate,
      rate,
      totalCost: lineCost,
      totalPrice: lineCost,
      unit: isKg ? 'kg' : 'piece',
    });
  });
  totalKg = Math.round(totalKg * 100) / 100;
  const hasManualTotal = calculatedTotal !== null && calculatedTotal !== '' && !isNaN(Number(calculatedTotal)) && Number(calculatedTotal) >= 0;
  const finalTotal = hasManualTotal ? Math.round(Number(calculatedTotal)) : calc.total;
  const existingBreakdown = orderData.breakdown && typeof orderData.breakdown === 'object' ? orderData.breakdown : {};
  const existingFees = existingBreakdown.fees && typeof existingBreakdown.fees === 'object' ? existingBreakdown.fees : {};
  const updatedBreakdown = {
    ...existingBreakdown,
    perKg: {
      items: calc.perKgItems || [],
      weight: totalKg,
      subtotal: Math.round(calc.perKgSubtotal || 0),
      ...(calc.perKgRate > 0 ? { highestRate: calc.perKgRate } : {}),
    },
    perPiece: {
      items: calc.perPieceItems || [],
      subtotal: Math.round(calc.perPieceSubtotal || 0),
    },
    fees: {
      ...existingFees,
      convenienceFee: Math.round(calc.convenienceFee || 0),
      chargesSubtotal: Math.round(calc.deliveryFee || 0),
      walletAmountUsed: Math.round(calc.walletAmountUsed || 0),
      couponDiscount: Math.round(calc.couponDiscountApplied || 0),
      promotionDiscount: Math.round(calc.promotionDiscount || 0),
    },
    subtotal: Math.round(calc.subtotal || 0),
    total: finalTotal,
    totalCost: finalTotal,
    calculatedAt: new Date().toISOString(),
  };

  const activeWashSet = new Set();
  cleanLines.forEach((l) => {
    const wb = washBucketFromHint(l.group || l.name || '');
    if (wb) activeWashSet.add(wb);
  });
  const singleWashBucket = activeWashSet.size === 1 ? [...activeWashSet][0] : null;
  const compactBreakdown = buildCompactServiceBreakdown(
    buildOrderServiceBreakdownFromLines(
      cleanLines.map((l) => ({ ...l, label: l.name })),
      { totalPieces: totalClothes, weightKg: totalKg, preferredWashBucket: singleWashBucket },
    ),
    singleWashBucket,
  );

  let nextAcceptedCats;
  if (Array.isArray(orderData.riderAcceptedCategories) && orderData.riderAcceptedCategories.length > 0) {
    const seenCats = new Set();
    nextAcceptedCats = [];
    const oppBucket = singleWashBucket === 'wash_and_iron' ? 'wash_and_fold' : (singleWashBucket === 'wash_and_fold' ? 'wash_and_iron' : null);
    const singleLbl = singleWashBucket === 'wash_and_iron' ? 'Wash & Iron' : (singleWashBucket === 'wash_and_fold' ? 'Wash & Fold' : null);
    orderData.riderAcceptedCategories.forEach((c) => {
      const rawC = String(c || '').trim();
      if (!rawC) return;
      const wb = washBucketFromHint(rawC);
      const val = oppBucket && wb === oppBucket ? singleLbl : rawC;
      if (val && !seenCats.has(val.toLowerCase())) {
        seenCats.add(val.toLowerCase());
        nextAcceptedCats.push(val);
      }
    });
    cleanLines.forEach((l) => {
      const catLbl = l.group === 'wash_fold'
        ? 'Wash & Fold'
        : l.group === 'wash_iron'
          ? 'Wash & Iron'
          : l.group === 'iron'
            ? 'Iron Only'
            : l.group === 'dry_clean'
              ? 'Dry Clean'
              : l.group === 'shoes'
                ? 'Shoes & Bags'
                : cleanOrderServiceName(l.name || '');
      if (catLbl && !seenCats.has(catLbl.toLowerCase())) {
        seenCats.add(catLbl.toLowerCase());
        nextAcceptedCats.push(catLbl);
      }
    });
  }

  const existingBags = Array.isArray(orderData.bags) ? [...orderData.bags] : [];
  const existingBagIds = new Set(
    [
      ...(Array.isArray(orderData.juteBagIds) ? orderData.juteBagIds : []),
      ...existingBags.map((b) => b?.bagId || b?.bag_id || ''),
    ].map((x) => String(x || '').trim()).filter(Boolean),
  );
  const addedBagEntries = [];
  (newBags || []).forEach((nb) => {
    const bId = String(nb.bagId || nb.id || '').trim();
    if (!bId || existingBagIds.has(bId)) return;
    existingBagIds.add(bId);
    const entry = {
      bagId: bId,
      bag_id: bId,
      bagCode: String(nb.bagCode || nb.short_code || bId).trim().toUpperCase(),
      service: String(nb.service || cleanLines[0]?.name || 'Laundry').trim(),
      lane: String(nb.lane || (singleWashBucket === 'wash_and_iron' ? 'wash_iron' : (singleWashBucket === 'wash_and_fold' ? 'wash_fold' : 'dry_clean'))).trim(),
      slotId: String(nb.slotId || '').trim() || null,
      clothCount: nb.clothCount ? Number(nb.clothCount) : null,
      linkedAt: new Date().toISOString(),
    };
    existingBags.push(entry);
    addedBagEntries.push(entry);
  });

  const existingTopSvc = String(orderData.service || '').trim();
  const patch = {
    services: Array.isArray(orderData.services) ? servicesList : servicesMap,
    extraServices: [],
    serviceUnits,
    serviceRates,
    serviceItemCosts,
    serviceClothesCount,
    totalItems: totalClothes,
    perKgDetails,
    service_breakdown: compactBreakdown,
    breakdown: updatedBreakdown,
    ...(nextAcceptedCats ? { riderAcceptedCategories: nextAcceptedCats } : {}),
    service: singleWashBucket
      ? (singleWashBucket === 'wash_and_iron' ? 'Wash & Iron' : 'Wash & Fold')
      : (cleanLines[0]?.name || (!washBucketFromHint(existingTopSvc) ? existingTopSvc : '') || 'Laundry'),
    clothesCount: totalClothes,
    clothes: totalClothes,
    totalPieces: totalClothes,
    clothesWeightKg: totalKg,
    internalWeightKg: totalKg,
    riderRecordedWeightKg: totalKg,
    weight: totalKg,
    total: finalTotal,
    totalCost: finalTotal,
    totalAmount: finalTotal,
    amount: finalTotal,
    finalAmount: finalTotal,
    payableAmount: finalTotal,
    calculatedAmount: finalTotal,
    ...(hasManualTotal ? {
      manualAmountOverride: Boolean(finalTotal === 0 || Math.abs(finalTotal - Number(calc.total || 0)) >= 1),
      ...(finalTotal === 0 ? { amountPaid: 0, manualPaidAmount: 0, amountDue: 0 } : {}),
    } : {}),
    originalTotalCost: Math.max(0, Math.round((calc.subtotal || 0) + (calc.deliveryFee || 0) + (calc.convenienceFee || 0))),
    servicesConfirmed: true,
    updatedAt: serverTimestamp(),
    ...(addedBagEntries.length ? {
      juteBagIds: [...existingBagIds],
      bags: existingBags,
      bagFlow: 'per-order-v2',
    } : {}),
  };

  if (notes !== null && notes !== undefined) {
    const cleanNotes = String(notes).trim();
    patch.notes = cleanNotes;
    patch.specialInstructions = cleanNotes;
    patch.managerNote = cleanNotes;
  }
  if (customerPatch && typeof customerPatch === 'object') {
    if (customerPatch.customerName) {
      const nameErr = validateCustomerName(customerPatch.customerName);
      if (nameErr) throw new Error(nameErr);
      patch.userName = customerPatch.customerName.trim();
      patch.customerName = customerPatch.customerName.trim();
      patch.name = customerPatch.customerName.trim();
    }
    if (typeof customerPatch.customerPhone === 'string') {
      const p = customerPatch.customerPhone.replace(/\D/g, '');
      patch.userMobile = p;
      patch.customerNumber = p;
      patch.phoneNumber = p;
    }
    if (typeof customerPatch.address === 'string' && customerPatch.address.trim()) {
      patch.address = customerPatch.address.trim();
      patch.location = {
        ...(orderData.location && typeof orderData.location === 'object' ? orderData.location : {}),
        address: customerPatch.address.trim(),
        userEnteredAddress: customerPatch.address.trim(),
        ...(customerPatch.area ? { area: customerPatch.area } : {}),
      };
    }
    if (typeof customerPatch.area === 'string' && customerPatch.area.trim()) {
      patch.area = customerPatch.area.trim();
      patch.areaKey = customerPatch.area.trim();
    }
    if (customerPatch.dropDate) patch.dropDate = customerPatch.dropDate;
    if (customerPatch.dropSlot) {
      patch.dropSlot = customerPatch.dropSlot;
      patch.deliveryTime = customerPatch.dropSlot;
    }
  }

  const batch = writeBatch(db);
  batch.update(orderRef, patch);
  const verSyncPayload = {
    source: 'b2c',
    orderId,
    pickupDate: pickupDay(orderData) || istDay(new Date()),
    lines: cleanLines,
    kg: totalKg,
    clothes: totalClothes,
    service_breakdown: compactBreakdown,
    status: 'verified',
    history: arrayUnion(historyEntry('edit_services', `Updated ${cleanLines.length} service(s)${addedBagEntries.length ? ` · +${addedBagEntries.length} bag(s)` : ''}`)),
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  };
  if (hasManualTotal) {
    verSyncPayload.payment = {
      amount: finalTotal,
      ...(finalTotal === 0 ? { paidAmount: 0 } : {}),
      updatedAt: new Date().toISOString(),
      updatedBy: actor(),
    };
  }
  batch.set(doc(verCol, orderId), verSyncPayload, { merge: true });

  const orderStatus = String(orderData.status || '').toLowerCase();
  const isStorePickupOrder = Boolean(orderData.isStorePickup === true || orderData.deliverySelected === false);
  const bagStage = orderStatus.includes('ready')
    ? (isStorePickupOrder ? 'awaiting_store_pickup' : 'ready_for_dispatch')
    : 'at_store_intake';
  const normAddedBags = addedBagEntries.map((lb) => ({
    ...lb,
    slotId: lb.slotId ? String(lb.slotId).trim().toUpperCase() : '',
  }));
  const addBagSnaps = normAddedBags.length
    ? await Promise.all(normAddedBags.map((lb) => getDoc(doc(db, 'jute_bags', lb.bagId)).catch(() => null)))
    : [];
  const addPrevSlots = {};
  addBagSnaps.forEach((snap, idx) => {
    const lb = normAddedBags[idx];
    if (!snap?.exists()) return;
    const bData = snap.data() || {};
    addPrevSlots[lb.bagId] = String(bData.slot_id || '').trim().toUpperCase();
    const st = String(bData.status || '').toLowerCase().trim();
    const freeSet = new Set(['unassigned', 'free', 'available', 'returned', 'retired', '']);
    if (bData.current_order_id && bData.current_order_id !== orderId && !freeSet.has(st)) {
      throw new Error(`Bag ${lb.bagCode || lb.bagId} is already active on Order #${bData.order_global_number || bData.current_order_id}.`);
    }
  });
  const addSlotIds = [...new Set([...normAddedBags.map((b) => b.slotId), ...Object.values(addPrevSlots)].filter(Boolean))];
  const addSlotData = {};
  if (addSlotIds.length > 0) {
    const snaps = await Promise.all(addSlotIds.map((sid) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)));
    snaps.forEach((s) => { if (s?.exists()) addSlotData[s.id.toUpperCase()] = s.data() || {}; });
    const pending = {};
    normAddedBags.forEach((lb) => { if (lb.slotId) pending[lb.slotId] = (pending[lb.slotId] || 0) + 1; });
    for (const [sid, count] of Object.entries(pending)) {
      if (sid === 'CR1' || sid === 'CR2') continue;
      const curIds = Array.isArray(addSlotData[sid]?.bagIds) ? addSlotData[sid].bagIds : [];
      if (curIds.length + count > 3) {
        throw new Error(`Rack slot ${sid} cannot hold more than 3 bags (${curIds.length}/3, adding ${count}).`);
      }
    }
  }
  const addRmBySlot = {};
  const addInsBySlot = {};
  normAddedBags.forEach((lb) => {
    const prevSlot = addPrevSlots[lb.bagId] || '';
    if (prevSlot && prevSlot !== lb.slotId) {
      if (!addRmBySlot[prevSlot]) addRmBySlot[prevSlot] = [];
      addRmBySlot[prevSlot].push(lb.bagId);
    }
    if (lb.slotId) {
      if (!addInsBySlot[lb.slotId]) addInsBySlot[lb.slotId] = [];
      addInsBySlot[lb.slotId].push(lb.bagId);
    }
    batch.set(doc(db, 'jute_bags', lb.bagId), {
      status: 'at_store',
      bag_stage: bagStage,
      is_store_pickup: isStorePickupOrder,
      current_order_id: orderId,
      current_collection: 'cartdetails',
      order_global_number: orderData.globalOrderNumber || null,
      current_customer_name: patch.userName || orderData.userName || 'Customer',
      current_customer_phone: patch.userMobile || orderData.userMobile || null,
      area_zone: patch.area || orderData.area || orderData.address || '',
      current_service: lb.service,
      service_lane: lb.lane,
      slot_id: lb.slotId || null,
      cloth_count: lb.clothCount,
      service_breakdown: compactBreakdown,
      order_total_pieces: totalClothes,
      order_total_kg: totalKg,
      awaiting_crate_return: false,
      conflict_flag: false,
      conflict_status: null,
      conflict_reason: null,
      conflict_slot_id: null,
      conflict_order_id: null,
      updated_at: serverTimestamp(),
      updated_by: actor(),
    }, { merge: true });
  });
  [...new Set([...Object.keys(addRmBySlot), ...Object.keys(addInsBySlot)])].forEach((sid) => {
    const isCrate = sid === 'CR1' || sid === 'CR2';
    const curIds = Array.isArray(addSlotData[sid]?.bagIds) ? addSlotData[sid].bagIds : [];
    const rmSet = new Set(addRmBySlot[sid] || []);
    const nextIds = [...new Set([...curIds.filter((id) => !rmSet.has(id)), ...(addInsBySlot[sid] || [])])];
    batch.set(doc(db, 'dark_store_slots', sid), {
      slotId: sid,
      ...(isCrate ? { rackCode: sid, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
      bagIds: nextIds,
      usedUnits: nextIds.length,
      updatedAt: serverTimestamp(),
    }, { merge: true });
  });

  await batch.commit();

  // Also sync existing linked bags with updated breakdown/counts
  const existingSnap = await getDocs(query(collection(db, 'jute_bags'), where('current_order_id', '==', orderId))).catch(() => null);
  if (existingSnap?.docs?.length) {
    const syncBatch = writeBatch(db);
    existingSnap.docs.forEach((d) => {
      syncBatch.set(d.ref, {
        service_breakdown: compactBreakdown,
        order_total_pieces: totalClothes,
        order_total_kg: totalKg,
        updated_at: serverTimestamp(),
      }, { merge: true });
    });
    await syncBatch.commit().catch(() => {});
  }

  logMgrStaffActivity('order_services_updated', `Updated services on ${orderId}: ${cleanLines.map((l) => l.name).join(', ')}`, '', { orderId, count: cleanLines.length, addedBags: addedBagEntries.length });
  return { orderId, totalCost: finalTotal, clothesCount: totalClothes, totalKg, addedBags: addedBagEntries.length };
}

export async function ensureCustomerAccount({ name, phone, address = '', area = '', latitude = null, longitude = null }) {
  const fn = httpsCallable(functions, 'staffEnsureCustomerAccount');
  const res = await fn({
    name,
    phone,
    address,
    area,
    latitude,
    longitude,
  });
  return res.data;
}

export async function createWalkInOrder({
  customerName,
  customerPhone = '',
  address = '',
  areaZone = '',
  storeId = '',
  locationCoords = null,
  userId = '',
  autoCreateAccount = false,
  orderChannelType = 'walk_in',
  initialOrderStatus = '',
  subscriptionLinked = false,
  subscriptionId = '',
  subscriptionPlanId = '',
  subscriptionPlanLabel = '',
  subscriptionPlan = null,
  passCovered = false,
  passApplied = false,
  passPlanId = '',
  passPlanLabel = 'Andes Pass',
  lines = [],
  deliverySelected = false,
  isStorePickup = false,
  isEmployeeOrder = false,
  employeeName = '',
  dropDate = null,
  dropSlot = null,
  walkInRequestedTime = null,
  assignedRider = null,
  linkedBags = [],
  payment = { status: 'pending', method: 'cod', amount: 0, notes: '' },
}) {
  const ch = ORDER_CHANNEL_META[orderChannelType] || ORDER_CHANNEL_META.walk_in;
  const cleanPhone = String(customerPhone || '').replace(/\D/g, '');
  const phoneErr = validatePhoneNumber(cleanPhone, { required: false });
  if (phoneErr) {
    throw new Error(phoneErr);
  }
  const trimmedName = String(customerName || '').trim();
  const nameErr = validateCustomerName(trimmedName);
  if (nameErr) {
    throw new Error(nameErr);
  }
  const trimmedAddress = String(address || '').trim();
  const cleanStoreId = String(storeId || '').trim();
  const seenBagIds = new Set();
  const cleanBags = Array.isArray(linkedBags)
    ? linkedBags.filter((b) => {
        if (!b) return false;
        const bid = String(b.bagId || b.id || '').trim();
        if (!bid || seenBagIds.has(bid)) return false;
        seenBagIds.add(bid);
        return true;
      })
    : [];

  const orderId = ch.isWalkIn
    ? `walkin_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
    : `manual_${ch.source}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const cartRef = doc(db, 'cartdetails', orderId);
  const verRef = doc(verCol, orderId);

  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

  const resolvedOrderStatus = initialOrderStatus === 'reached store'
    ? 'reached laundry facility'
    : (initialOrderStatus || (cleanBags.length > 0 || ch.isWalkIn ? 'reached laundry facility' : 'pending'));

  const cleanLines = reconcileExclusiveWashLines(
    (lines || []).map((l) => {
      const grp = l.group || 'other';
      const isKg = grp === 'wash_fold' || grp === 'wash_iron';
      const rawQty = Number(l.qty);
      return {
        name: l.name || 'Service',
        group: grp,
        kg: Math.round((Number(l.kg) || 0) * 100) / 100,
        qty: isKg
          ? Math.max(0, Number.isFinite(rawQty) ? Math.round(rawQty) : 0)
          : Math.max(1, Number.isFinite(rawQty) && rawQty > 0 ? Math.round(rawQty) : 1),
        rate: Number(l.rate) || 0,
      };
    }),
  );

  const totalKg = Math.round(cleanLines.reduce((s, l) => s + (Number(l.kg) || 0), 0) * 100) / 100;
  const totalClothes = cleanLines.reduce((s, l) => s + (Number(l.qty) || 0), 0);
  const finalPrice = Number(payment.amount) || 0;
  const isPaid = payment.status === 'paid';
  const primaryServiceName = cleanLines[0]?.name || 'Wash & Fold';
  const primaryGroup = cleanLines[0]?.group || 'wash_fold';
  const defaultLane = primaryGroup === 'dry_clean'
    ? 'dry_clean'
    : primaryGroup === 'wash_iron'
      ? 'wash_iron'
      : primaryGroup === 'iron'
        ? 'iron_only'
        : primaryGroup === 'shoes'
          ? 'shoes'
          : 'wash_fold';
  const activeWashSet = new Set();
  cleanLines.forEach((l) => {
    const wb = washBucketFromHint(l.group || l.name || '');
    if (wb) activeWashSet.add(wb);
  });
  const singleWashBucket = activeWashSet.size === 1 ? [...activeWashSet][0] : null;
  const activeWashLane = singleWashBucket === 'wash_and_iron'
    ? 'wash_iron'
    : (singleWashBucket === 'wash_and_fold' ? 'wash_fold' : null);
  const activeWashLabel = activeWashLane === 'wash_iron' ? 'Wash & Iron' : (activeWashLane === 'wash_fold' ? 'Wash & Fold' : null);
  const compactBreakdown = buildCompactServiceBreakdown(
    buildOrderServiceBreakdownFromLines(
      cleanLines.map((l) => ({ ...l, label: l.name })),
      {
        fallbackBucket:
          defaultLane === 'dry_clean'
            ? 'dry_clean'
            : defaultLane === 'iron_only'
              ? 'only_iron'
              : defaultLane === 'wash_iron'
                ? 'wash_and_iron'
                : 'wash_and_fold',
        totalPieces: totalClothes,
        weightKg: totalKg,
        preferredWashBucket: singleWashBucket,
      },
    ),
    singleWashBucket,
  );

  const perKgDetails = {};
  const serviceItems = cleanLines.map((l) => {
    const isKg = l.group === 'wash_fold' || l.group === 'wash_iron';
    if (isKg) {
      perKgDetails[l.name] = { weight: Number(l.kg) || 0, count: Number(l.qty) || 0 };
    }
    const qtyVal = isKg ? (Number(l.qty) || 0) : (Number(l.qty) || 1);
    return {
      service: l.name,
      serviceName: l.name,
      name: l.name,
      quantity: qtyVal,
      pieces: qtyVal,
      weight: Number(l.kg) || 0,
      price: Number(l.rate) || 0,
    };
  });

  const isSubLinked = Boolean(subscriptionLinked || String(subscriptionId || subscriptionPlanId || '').trim());
  const resolvedSubId = String(subscriptionId || subscriptionPlanId || '').trim();
  const resolvedSubPlanId = String(subscriptionPlanId || subscriptionId || '').trim();
  const resolvedSubLabel = String(subscriptionPlanLabel || resolvedSubPlanId || '').trim();
  let cleanUid = String(userId || '').trim();

  const linkedBagEntries = cleanBags.map((b) => {
    const bId = String(b.bagId || b.id).trim();
    const bCode = WORKER_BAG_CODE_PREFIX(b, bId);
    const parsedCount = b.clothCount !== '' && b.clothCount !== null && b.clothCount !== undefined
      ? Math.max(0, Math.round(Number(b.clothCount) || 0))
      : (cleanBags.length === 1 && totalClothes > 0 ? totalClothes : null);
    let bagService = String(b.service || primaryServiceName).trim();
    let bagLane = String(b.lane || defaultLane).trim();
    if (activeWashLane && (bagLane === 'wash_fold' || bagLane === 'wash_iron') && bagLane !== activeWashLane) {
      bagLane = activeWashLane;
      bagService = activeWashLabel || primaryServiceName;
    }
    return {
      bagId: bId,
      bag_id: bId,
      bagCode: bCode,
      service: bagService,
      lane: bagLane,
      slotId: String(b.slotId || '').trim() || null,
      clothCount: parsedCount,
      linkedAt: new Date().toISOString(),
    };
  });

  const defaultAddrLabel = trimmedAddress || (ch.isWalkIn ? 'Store Walk-in' : '');
  const pinLat = Number(locationCoords?.latitude);
  const pinLng = Number(locationCoords?.longitude);
  const hasCoords = Number.isFinite(pinLat) && Number.isFinite(pinLng) && !(pinLat === 0 && pinLng === 0);
  const resolvedArea = String(areaZone || '').trim() || resolveActivatedArea({
    text: defaultAddrLabel,
    lat: hasCoords ? pinLat : null,
    lng: hasCoords ? pinLng : null,
    allowStoreHqFallback: false,
  }) || '';
  const cleanNotes = String(payment.notes || '').trim();
  const nowIso = new Date().toISOString();
  const actorEmail = actor();

  // Leave globalOrderNumber unset so AssignCartGlobalOrderNumber assigns the next sequential #37xx number.
  const cartPayload = {
    id: orderId,
    ...(cleanStoreId ? { storeId: cleanStoreId } : {}),
    ...(cleanUid ? { userId: cleanUid } : {}),
    userName: trimmedName,
    customerName: trimmedName,
    name: trimmedName,
    userMobile: cleanPhone,
    customerNumber: cleanPhone,
    phoneNumber: cleanPhone,
    noPhoneRecorded: !cleanPhone,
    location: {
      address: defaultAddrLabel,
      userEnteredAddress: defaultAddrLabel,
      selectionSource: hasCoords ? (locationCoords?.selectionSource || 'map_pin') : ch.selectionSource,
      ...(resolvedArea ? { area: resolvedArea } : {}),
      ...(hasCoords ? { latitude: pinLat, longitude: pinLng, isManual: false } : {}),
    },
    address: defaultAddrLabel,
    ...(resolvedArea ? { area: resolvedArea, areaKey: resolvedArea, areaZone: resolvedArea } : {}),
    ...(cleanNotes ? { notes: cleanNotes, specialInstructions: cleanNotes, managerNote: cleanNotes } : {}),
    leadSource: ch.leadSource,
    orderSource: ch.orderSource,
    orderChannel: ch.orderChannel,
    source: ch.source,
    channel: ch.source,
    service: primaryServiceName,
    isInstant: false,
    services: serviceItems,
    perKgDetails,
    service_breakdown: compactBreakdown,
    clothesCount: totalClothes,
    clothes: totalClothes,
    totalPieces: totalClothes,
    clothesWeightKg: totalKg,
    internalWeightKg: totalKg,
    riderRecordedWeightKg: totalKg,
    weight: totalKg,
    totalCost: finalPrice,
    totalAmount: finalPrice,
    amount: finalPrice,
    finalAmount: finalPrice,
    originalTotalCost: finalPrice,
    breakdownReady: !(finalPrice <= 0 && !isSubLinked && !isEmployeeOrder && cleanLines.some((l) => (l.group === 'wash_fold' || l.group === 'wash_iron') && Number(l.kg) <= 0)),
    ...(finalPrice <= 0 && !isSubLinked && !isEmployeeOrder && cleanLines.some((l) => (l.group === 'wash_fold' || l.group === 'wash_iron') && Number(l.kg) <= 0)
      ? { breakdown: { weightPending: true, subtotal: 0, total: 0 } }
      : {}),
    servicesConfirmed: true,
    pickupDate: today,
    scheduledPickupDate: today,
    orderDate: today,
    createdAt: serverTimestamp(),
    orderTimestamp: Date.now(),
    updatedAt: serverTimestamp(),
    paymentStatus: isPaid ? 'completed' : 'pending',
    paymentMethod: payment.method === 'cash' || payment.method === 'cod' || !payment.method ? 'upi' : payment.method,
    paymentMethodOnDelivery: payment.method === 'cash' || payment.method === 'cod' || !payment.method ? 'upi' : payment.method,
    paymentDoneOnDelivery: isPaid,
    hasPickup: resolvedOrderStatus === 'pending' && ch.defaultHasPickup,
    isWalkIn: ch.isWalkIn,
    isStorePickup: Boolean(isStorePickup),
    isEmployeeOrder: Boolean(isEmployeeOrder),
    employeeName: isEmployeeOrder ? String(employeeName || '').trim() : '',
    ...(isEmployeeOrder ? { priorityTier: 'low' } : {}),
    missedOnlineRecovery: ch.missedOnlineRecovery,
    deliverySelected: Boolean(deliverySelected && !isStorePickup),
    status: resolvedOrderStatus,
    zoneStatus: resolvedOrderStatus,
    createdManuallyAt: nowIso,
    createdManuallyBy: actorEmail,
    ...auditStamp(ch.reasonLabel || 'Walk-in / manual order created'),
    ...(isSubLinked ? {
      subscriptionOrder: true,
      usesSubscription: true,
      isSubscriptionOrder: true,
      ...(resolvedSubId ? { subscriptionId: resolvedSubId } : {}),
      ...(resolvedSubPlanId ? { subscriptionPlanId: resolvedSubPlanId } : {}),
      ...(resolvedSubLabel ? { subscriptionPlanLabel: resolvedSubLabel } : {}),
      ...(subscriptionPlan ? { subscriptionPlan } : {}),
      passCovered: Boolean(passCovered),
    } : {}),
    ...(passApplied ? {
      passApplied: true,
      passPlanId: String(passPlanId || 'andes_pass').trim(),
      activePassLabel: String(passPlanLabel || 'Andes Pass').trim(),
    } : {}),
    ...(linkedBagEntries.length > 0 ? {
      juteBagIds: linkedBagEntries.map((b) => b.bagId),
      bags: linkedBagEntries,
      bagFlow: 'per-order-v2',
    } : {}),
    ...((deliverySelected || dropDate || walkInRequestedTime) ? {
      dropDate: dropDate || today,
      dropDay: dropDate || today,
      dropSlot: dropSlot || '18:00 - 22:00',
      deliveryTime: dropSlot || '18:00 - 22:00',
      ...(walkInRequestedTime ? { walkInRequestedTime } : {}),
    } : {}),
    riderId: null,
    riderName: null,
    pickupRiderId: null,
    deliveryRiderId: null,
    needsManualAssignment: false,
  };

  const verPayload = {
    source: 'b2c',
    orderId,
    ...(cleanStoreId ? { storeId: cleanStoreId } : {}),
    pickupDate: today,
    customer: trimmedName,
    status: 'verified',
    lines: cleanLines,
    kg: totalKg,
    clothes: totalClothes,
    service_breakdown: compactBreakdown,
    leadSource: ch.leadSource,
    orderChannel: ch.orderChannel,
    isWalkIn: ch.isWalkIn,
    ...(isSubLinked ? { subscriptionOrder: true, subscriptionId: resolvedSubId, subscriptionPlanId: resolvedSubPlanId } : {}),
    verifiedAt: serverTimestamp(),
    verifiedBy: actorEmail,
    payment: {
      status: isPaid ? 'paid' : 'unpaid',
      method: payment.method === 'cash' || payment.method === 'cod' || !payment.method ? 'upi' : payment.method,
      ...((finalPrice <= 0 && !isSubLinked && !isEmployeeOrder && cleanLines.some((l) => (l.group === 'wash_fold' || l.group === 'wash_iron') && Number(l.kg) <= 0))
        ? {}
        : { amount: finalPrice }),
      notes: String(payment.notes || '').trim() || ch.reasonLabel,
      updatedAt: nowIso,
      updatedBy: actorEmail,
    },
    history: [{
      action: 'create',
      at: nowIso,
      by: actorEmail,
      reason: `${ch.reasonLabel}${linkedBagEntries.length ? ` · Linked bags: ${linkedBagEntries.map((b) => b.bagCode).join(', ')}` : ''}`,
    }],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: actorEmail,
  };

  // Pre-read chosen bags (prevent hijacking active bags) & slots (enforce 3/3 non-crate capacity)
  const liveBagSlotById = {};
  if (linkedBagEntries.length > 0) {
    const bagSnaps = await Promise.all(
      linkedBagEntries.map((lb) => getDoc(doc(db, 'jute_bags', lb.bagId)).catch(() => null)),
    );
    bagSnaps.forEach((snap, idx) => {
      const lb = linkedBagEntries[idx];
      if (!snap?.exists()) return;
      const bData = { id: snap.id, ...snap.data() };
      liveBagSlotById[lb.bagId] = String(bData.slot_id || '').trim().toUpperCase();
      const st = String(bData.status || '').toLowerCase().trim();
      const freeSet = new Set(['unassigned', 'free', 'available', 'returned', 'retired', '']);
      if (bData.current_order_id && !freeSet.has(st)) {
        throw new Error(`Bag ${lb.bagCode || lb.bagId} is already in use on Order #${bData.order_global_number || bData.current_order_id}. Free it first.`);
      }
    });
  }

  const normalizedLinkedBags = linkedBagEntries.map((lb) => ({
    ...lb,
    slotId: lb.slotId ? String(lb.slotId).trim().toUpperCase() : '',
  }));
  const uniqueTargetSlots = [...new Set(normalizedLinkedBags.map((b) => b.slotId).filter(Boolean))];
  const uniqueOldSlots = [...new Set(Object.values(liveBagSlotById).filter(Boolean))];
  const allSlotIdsToRead = [...new Set([...uniqueTargetSlots, ...uniqueOldSlots])];
  const slotDataById = {};
  if (allSlotIdsToRead.length > 0) {
    const slotSnaps = await Promise.all(
      allSlotIdsToRead.map((sid) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
    );
    slotSnaps.forEach((s) => {
      if (s?.exists()) slotDataById[s.id.toUpperCase()] = s.data() || {};
    });
    const pendingPerSlot = {};
    normalizedLinkedBags.forEach((lb) => {
      if (!lb.slotId) return;
      pendingPerSlot[lb.slotId] = (pendingPerSlot[lb.slotId] || 0) + 1;
    });
    for (const [sid, addingCount] of Object.entries(pendingPerSlot)) {
      if (sid === 'CR1' || sid === 'CR2') continue;
      const curIds = Array.isArray(slotDataById[sid]?.bagIds) ? slotDataById[sid].bagIds : [];
      const curSet = new Set(curIds.map((x) => String(x || '').trim()));
      const newAdditions = normalizedLinkedBags.filter((lb) => lb.slotId === sid && !curSet.has(lb.bagId)).length;
      if (curIds.length + newAdditions > 3) {
        throw new Error(`Rack slot ${sid} cannot hold more than 3 bags (currently ${curIds.length}/3, adding ${newAdditions || addingCount}).`);
      }
    }
  }

  // Auto-create / link customer account only after bag/slot validation passes (prevents orphan user docs).
  if (ch.isWalkIn && autoCreateAccount && !cleanUid && cleanPhone.length >= 10) {
    try {
      const pinLatCheck = Number(locationCoords?.latitude);
      const pinLngCheck = Number(locationCoords?.longitude);
      const acc = await ensureCustomerAccount({
        name: trimmedName,
        phone: cleanPhone,
        address: trimmedAddress,
        area: String(areaZone || '').trim(),
        latitude: Number.isFinite(pinLatCheck) ? pinLatCheck : null,
        longitude: Number.isFinite(pinLngCheck) ? pinLngCheck : null,
      });
      if (acc?.uid) {
        cleanUid = acc.uid;
        cartPayload.userId = cleanUid;
      }
    } catch (err) {
      console.warn('Auto-create customer account skipped:', err?.message || err);
    }
  }

  const batch = writeBatch(db);
  batch.set(cartRef, cartPayload);
  batch.set(verRef, verPayload);

  // Prevent Rider App watchReadyBags from pulling counter self-pickup bags onto delivery routes.
  const isStorePickupWalkIn = Boolean(cartPayload.isStorePickup === true || cartPayload.deliverySelected === false);
  const bagStageOnLink = resolvedOrderStatus === 'ready for delivery'
    ? (isStorePickupWalkIn ? 'awaiting_store_pickup' : 'ready_for_dispatch')
    : 'at_store_intake';
  const isSingleBag = normalizedLinkedBags.length === 1;

  const slotRemovedBags = {};
  const slotAddedBags = {};
  normalizedLinkedBags.forEach((lb) => {
    const prevSlot = liveBagSlotById[lb.bagId] || '';
    const nextSlot = lb.slotId || '';
    const bagPatch = {
      status: 'at_store',
      bag_stage: bagStageOnLink,
      is_store_pickup: isStorePickupWalkIn,
      assigned_at: serverTimestamp(),
      assigned_by: actorEmail,
      current_order_id: orderId,
      current_collection: 'cartdetails',
      order_global_number: null,
      order_number: null,
      globalOrderNumber: null,
      current_customer_name: trimmedName,
      current_customer_phone: cleanPhone || null,
      area_zone: resolvedArea || defaultAddrLabel || '',
      ...(hasCoords ? { area_lat: pinLat, area_lng: pinLng } : {}),
      current_service: lb.service,
      service_lane: lb.lane,
      slot_id: nextSlot || null,
      cloth_count: lb.clothCount,
      cloth_count_verified: lb.clothCount,
      verified_cloth_count: lb.clothCount,
      order_total_pieces: totalClothes,
      order_total_kg: totalKg,
      ...(isSingleBag ? { weight_kg: totalKg } : {}),
      service_breakdown: compactBreakdown,
      order_source: ch.source,
      subscription_order: isSubLinked,
      awaiting_crate_return: false,
      conflict_flag: false,
      conflict_status: null,
      conflict_reason: null,
      conflict_slot_id: null,
      conflict_order_id: null,
      conflict_order_number: null,
      conflict_customer_name: null,
      conflict_previous_order_id: null,
      conflict_detected_at: null,
      delivery_rack_override: false,
      delivery_rack_override_rack: null,
      delivery_rack_override_reason: null,
      updated_at: serverTimestamp(),
      updated_by: actorEmail,
    };
    batch.set(doc(db, 'jute_bags', lb.bagId), bagPatch, { merge: true });
    if (prevSlot && prevSlot !== nextSlot) {
      if (!slotRemovedBags[prevSlot]) slotRemovedBags[prevSlot] = [];
      for (const al of expandBagAliasSet([lb.bagId, lb.bagCode])) {
        slotRemovedBags[prevSlot].push(al);
      }
    }
    if (nextSlot) {
      if (!slotAddedBags[nextSlot]) slotAddedBags[nextSlot] = [];
      slotAddedBags[nextSlot].push(lb.bagId);
    }
  });

  const touchedSlotIds = [...new Set([...Object.keys(slotRemovedBags), ...Object.keys(slotAddedBags)])];
  touchedSlotIds.forEach((sid) => {
    const isCrate = sid === 'CR1' || sid === 'CR2';
    const curIds = Array.isArray(slotDataById[sid]?.bagIds) ? slotDataById[sid].bagIds : [];
    const rmSet = new Set(slotRemovedBags[sid] || []);
    const addArr = slotAddedBags[sid] || [];
    const nextIds = [...new Set([...curIds.filter((id) => !rmSet.has(id)), ...addArr])];
    batch.set(
      doc(db, 'dark_store_slots', sid),
      {
        slotId: sid,
        ...(isCrate ? { rackCode: sid, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
        bagIds: nextIds,
        usedUnits: nextIds.length,
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  });

  await batch.commit();

  // Assign rider via canonical Cloud Function so pickupRiderId vs deliveryRiderId, cap & push match.
  // Walk-in orders NEVER get assigned to a rider.
  let riderAssignWarning = null;
  if (!ch.isWalkIn && assignedRider?.id) {
    try {
      await assignRiderToOrder(orderId, assignedRider.id, assignedRider.name || '', 'cartdetails');
    } catch (err) {
      riderAssignWarning = err?.message || 'Rider assignment failed after order creation.';
      console.warn('Order created, rider assign warning:', riderAssignWarning);
    }
  }

  // Fire-and-forget audit logs
  if (linkedBagEntries.length > 0) {
    Promise.all(
      linkedBagEntries.map((lb) =>
        addDoc(collection(db, 'bag_assignment_history'), {
          event: 'create_and_link_order',
          action: 'create_and_link_order',
          bag_id: lb.bagId,
          bag_code: lb.bagCode,
          order_id: orderId,
          slot_id: lb.slotId || null,
          service_lane: lb.lane,
          service: lb.service,
          cloth_count: lb.clothCount,
          order_channel: ch.source,
          by: actorEmail,
          actor_id: actorEmail,
          portal: 'manager',
          at: serverTimestamp(),
          timestamp: serverTimestamp(),
        }).catch(() => {}),
      ),
    ).catch(() => {});
  }

  logMgrStaffActivity(
    'order_created',
    `Created ${ch.orderChannel} order (${trimmedName})${isSubLinked ? ` [Sub: ${resolvedSubId || resolvedSubPlanId}]` : ''}${linkedBagEntries.length ? ` · Linked bags: ${linkedBagEntries.map((b) => b.bagCode).join(', ')}` : ''}`,
    '',
    { orderId, channel: ch.source, customerName: trimmedName },
  );

  return { id: orderId, globalOrderNumber: null, linkedBags: linkedBagEntries, ...(riderAssignWarning ? { riderAssignWarning } : {}) };
}

export const createManualOrder = createWalkInOrder;

/* ---- B2B: manager-entered batches (`managerB2bEntries`) ---- */

const b2bEntryCol = collection(db, 'managerB2bEntries');
const slug = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

export function subscribeB2bEntries(from, to, callback, onError) {
  return onSnapshot(query(b2bEntryCol, where('date', '>=', from), where('date', '<=', to)), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.client || '').localeCompare(String(b.client || '')) || String(a.batchNo || '').localeCompare(String(b.batchNo || ''))));
  }, onError);
}

/** Creates an entry. Id = date + client + batch, so the same batch can't be entered twice. */
export async function addB2bEntry(entry) {
  const id = `${entry.date}__${slug(entry.client)}__${slug(entry.batchNo || '1')}`;
  const ref = doc(b2bEntryCol, id);
  await runTransaction(db, async (tx) => {
    if ((await tx.get(ref)).exists()) {
      throw new Error(`${entry.client} batch ${entry.batchNo || '1'} is already entered for this date.`);
    }
    tx.set(ref, {
      ...entry,
      source: 'b2b',
      status: 'pending',
      history: [historyEntry('create')],
      createdAt: serverTimestamp(),
      createdBy: actor(),
      updatedAt: serverTimestamp(),
    });
  });
  logMgrStaffActivity('b2b_entry_created', `Added B2B entry for ${entry.client} (${entry.date}, batch ${entry.batchNo || '1'})`, '', { id, client: entry.client, date: entry.date });
}

/** action: 'verify' | 'edit' | 'cancel' | 'restore'. `patch` only for edits. */
export async function updateB2bEntry(id, action, { patch = {}, reason = '', changes = [] } = {}) {
  const ref = doc(b2bEntryCol, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('This entry no longer exists.');
    const cur = snap.data();

    let status = cur.status || 'verified';
    if (action === 'cancel') status = 'cancelled';
    else if (action === 'verify') status = 'verified';
    else if (action === 'restore') status = 'pending';
    else if (patch.status) status = patch.status;

    const newDate = patch.date || cur.date;
    const newClient = patch.client || cur.client;
    const newBatchNo = patch.batchNo !== undefined ? String(patch.batchNo).trim() : (cur.batchNo || '1');
    const newId = `${newDate}__${slug(newClient)}__${slug(newBatchNo)}`;

    const updatedData = {
      ...cur,
      ...patch,
      client: newClient,
      date: newDate,
      batchNo: newBatchNo,
      status,
      history: [...(cur.history || []), historyEntry(action, reason || 'Updated by manager', changes)],
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
      ...(status === 'verified' ? { verifiedAt: cur.verifiedAt || serverTimestamp(), verifiedBy: cur.verifiedBy || actor() } : {}),
    };

    if (newId !== id) {
      const newRef = doc(b2bEntryCol, newId);
      if ((await tx.get(newRef)).exists()) {
        throw new Error(`${newClient} batch ${newBatchNo} already exists for ${newDate}.`);
      }
      tx.set(newRef, updatedData);
      tx.delete(ref);
    } else {
      tx.set(ref, updatedData, { merge: true });
    }
  });
  logMgrStaffActivity('b2b_entry_updated', `B2B entry ${id} (${action})${reason ? ` · ${reason}` : ''}`, '', { id, action, reason });
}

/** Permanently deletes a B2B entry and archives a deletion report (unless skipReport is true). */
export async function deleteB2bEntry(id, { skipReport = false, reason = '' } = {}) {
  const ref = doc(b2bEntryCol, id);
  const snap = await getDoc(ref).catch(() => null);
  const data = snap?.exists() ? snap.data() : {};
  await deleteDoc(ref);
  if (skipReport) return;
  const amt = Number(data.amount ?? data.totalAmount ?? data.price);
  await recordManagerDeletionReport(db, auth, {
    category: 'b2b_entry_delete',
    actionLabel: `Deleted B2B entry — ${data.client || data.hostelName || id}`,
    reason: String(reason || '').trim(),
    totalAmount: Number.isFinite(amt) && amt > 0 ? amt : null,
    records: [{
      id,
      title: data.client || data.hostelName || id,
      date: data.date || '',
      collection: 'managerB2bEntries',
      amount: Number.isFinite(amt) ? amt : '',
      status: data.status || 'deleted',
      details: `${data.clothesCount ?? data.clothes ?? 0} clothes · ${data.kg ?? data.weight ?? 0} kg${data.notes ? ` · ${data.notes}` : ''}`,
      restorePayload: { ...data },
    }],
  }).catch(() => {});
}

/* ---- store-app B2B orders for the same day (reference only, never totalled) ---- */

export async function fetchStoreB2bReference(from, to) {
  const snap = await getDocs(query(collection(db, 'hostels_orders'), ...tsRange('createdAt', from, to)));
  const byClient = {};
  snap.docs.forEach((d) => {
    const o = d.data();
    const name = String(o.hostelName || o.hostel || o.location?.hostel || 'Unknown').trim();
    const r = byClient[name] || (byClient[name] = { client: name, orders: 0, clothes: 0, kg: 0 });
    r.orders += 1;
    r.clothes += Number(o.clothesCount) || 0;
    r.kg += Number(o.clothesWeightKg ?? o.weight) || 0;
  });
  return Object.values(byClient).sort((a, b) => a.client.localeCompare(b.client));
}

/* ---- B2B properties added by admin (`b2bProperties`): name, area, location ---- */

export function subscribeB2bProperties(callback) {
  return subscribeSharedB2bProperties(callback);
}

/* ---- hostel names from b2b_partner ---- */

export function subscribeHostels(callback) {
  return subscribeSharedHostels(callback);
}

/* ---- daily inventory log: one doc per day, id = YYYY-MM-DD ---- */

const inventoryCol = collection(db, 'inventoryLogs');

export function subscribeInventoryLogs(callback, onError) {
  const q = query(inventoryCol, orderBy('date', 'desc'), limit(60));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, onError);
}

export async function getInventoryLog(date) {
  const snap = await getDoc(doc(db, 'inventoryLogs', date));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function saveInventoryLog(date, data) {
  const { id: _id, createdAt, updatedAt: _updatedAt, ...rest } = data;
  await setDoc(doc(db, 'inventoryLogs', date), {
    ...rest,
    date,
    createdAt: createdAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: auth.currentUser?.email || '',
  }, { merge: true });
  logMgrStaffActivity('inventory_saved', `Saved daily inventory log for ${date}`, '', { date });
}

export async function deleteInventoryLog(date) {
  const ref = doc(db, 'inventoryLogs', date);
  const snap = await getDoc(ref).catch(() => null);
  const data = snap?.exists() ? snap.data() : {};
  await deleteDoc(ref);
  await recordManagerDeletionReport(db, auth, {
    category: 'inventory_delete',
    actionLabel: `Deleted inventory log (${date})`,
    records: [{
      id: date,
      title: `Inventory Log ${date}`,
      date,
      collection: 'inventoryLogs',
      status: 'deleted',
      details: data.notes || `Updated by ${data.updatedBy || 'manager'}`,
    }],
  }).catch(() => {});
}

export async function clearAllInventoryLogs() {
  const snap = await getDocs(inventoryCol);
  const records = snap.docs.map((d) => {
    const data = d.data() || {};
    return {
      id: d.id,
      title: `Inventory Log ${data.date || d.id}`,
      date: data.date || d.id,
      collection: 'inventoryLogs',
      status: 'deleted',
      details: data.notes || `Updated by ${data.updatedBy || 'manager'}`,
    };
  });
  for (let i = 0; i < snap.docs.length; i += 450) {
    const batch = writeBatch(db);
    snap.docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  if (records.length > 0) {
    await recordManagerDeletionReport(db, auth, {
      category: 'inventory_delete',
      actionLabel: `Cleared all ${records.length} inventory log${records.length === 1 ? '' : 's'}`,
      records,
      autoOpen: true,
    }).catch(() => {});
  }
}


/* ---- jute bags: one doc per physical bag in `jute_bags`, id = bag id ---- */

const BAG_IN_USE = ['assigned', 'at_store', 'out_for_delivery'];

export const bagInUse = (bag) => BAG_IN_USE.includes(String(bag.status || '').toLowerCase().trim());

export function subscribeJuteBags(callback, onError) {
    return subscribeSharedJuteBags((payload) => callback(payload?.bags || []), onError);
}

function bagHistory(tx, bagId, event, orderId = null) {
    tx.set(doc(collection(db, 'bag_assignment_history')), {
        bag_id: bagId,
        order_id: orderId,
        event,
        stage: 'manager',
        reason: 'manager_dashboard',
        actor_id: auth.currentUser?.uid || '',
        actor_app: 'manager_dashboard',
        timestamp: serverTimestamp(),
    });
}

/** Creates a new, unassigned bag. Fails if the id already exists. */
export async function addJuteBag(rawId) {
    const bagId = String(rawId || '').trim().replace(/\//g, '');
    if (!bagId) throw new Error('Enter a bag ID.');
    const ref = doc(db, 'jute_bags', bagId);
    await runTransaction(db, async (tx) => {
        if ((await tx.get(ref)).exists()) throw new Error(`Bag "${bagId}" already exists.`);
        tx.set(ref, {
            bag_id: bagId,
            status: 'unassigned',
            current_order_id: null,
            current_customer_name: null,
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
        });
        bagHistory(tx, bagId, 'created');
    });
    logMgrStaffActivity('jute_bag_created', `Created new jute bag ${bagId}`, '', { bagId });
    return bagId;
}

/** Frees a bag, clears slot occupancy & conflict flags, and removes all alias references from its order. */
export async function unassignJuteBag(bagId) {
    const cleanBagId = String(bagId || '').trim();
    if (!cleanBagId || cleanBagId.includes('/') || cleanBagId === '.' || cleanBagId === '..') {
        throw new Error('Invalid bag ID.');
    }
    const ref = doc(db, 'jute_bags', cleanBagId);
    await runTransaction(db, async (tx) => {
        // All reads must happen before any writes in Firestore transactions.
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error(`Bag "${cleanBagId}" no longer exists.`);
        const bData = snap.data() || {};
        const orderId = bData.current_order_id || null;
        const slotIds = Array.from(
            new Set([bData.slot_id, bData.conflict_slot_id].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)),
        );
        const orders = [];
        const preferredCols = bData.current_collection
          ? [bData.current_collection]
          : ['cartdetails', 'hostels_orders'];
        const conflictOrderId = String(bData.conflict_order_id || '').trim();
        const [primaryOrderSnaps, conflictOrderSnaps, rawSlotSnaps] = await Promise.all([
            orderId
                ? Promise.all(preferredCols.map((c) => {
                    const oRef = doc(db, c, orderId);
                    return tx.get(oRef).then((s) => (s.exists() ? [oRef, s.data()] : null));
                }))
                : Promise.resolve([]),
            conflictOrderId && conflictOrderId !== orderId
                ? Promise.all(['cartdetails', 'hostels_orders'].map((c) => {
                    const cRef = doc(db, c, conflictOrderId);
                    return tx.get(cRef).then((s) => (s.exists() ? [cRef, s.data()] : null));
                }))
                : Promise.resolve([]),
            Promise.all(slotIds.map((sid) => {
                const sRef = doc(db, 'dark_store_slots', sid);
                return tx.get(sRef).then((s) => (s.exists() ? [sRef, s.data()] : null));
            })),
        ]);
        primaryOrderSnaps.filter(Boolean).forEach((entry) => orders.push(entry));
        if (orderId && primaryOrderSnaps.every((x) => !x) && preferredCols.length === 1) {
            const fallbackCol = preferredCols[0] === 'cartdetails' ? 'hostels_orders' : 'cartdetails';
            const fRef = doc(db, fallbackCol, orderId);
            const fSnap = await tx.get(fRef);
            if (fSnap.exists()) orders.push([fRef, fSnap.data()]);
        }
        conflictOrderSnaps.filter(Boolean).forEach((entry) => orders.push(entry));
        const slotSnaps = rawSlotSnaps.filter(Boolean);

        const aliases = Array.from(expandBagAliasSet([cleanBagId, bData.short_code, bData.pending_short_code, ...(Array.isArray(bData.legacy_ids) ? bData.legacy_ids : [])]));
        const upperSet = new Set(aliases.map((a) => String(a).trim().toUpperCase()));
        for (const [oRef, data] of orders) {
            const patch = {
                juteBagIds: arrayRemove(...aliases),
                deliveryJuteBagIds: arrayRemove(...aliases),
                readyBagIds: arrayRemove(...aliases),
                receivedJuteBagIds: arrayRemove(...aliases),
                conflictBagIds: arrayRemove(...aliases),
                updatedAt: serverTimestamp(),
            };
            if (Array.isArray(data.bags)) {
                patch.bags = data.bags.filter((b) => {
                    const id = String(b?.bagId ?? b?.bag_id ?? b?.id ?? '').trim().toUpperCase();
                    return !id || !upperSet.has(id);
                });
            }
            tx.update(oRef, patch);
        }
        for (const [sRef, sData] of slotSnaps) {
            const nextIds = (Array.isArray(sData.bagIds) ? sData.bagIds : []).filter((x) => !upperSet.has(String(x || '').trim().toUpperCase()));
            tx.update(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() });
        }
        tx.update(ref, {
            status: 'unassigned',
            bag_stage: null,
            service_lane: null,
            slot_id: null,
            current_order_id: null,
            current_collection: null,
            current_customer_name: null,
            current_customer_phone: null,
            current_service: null,
            order_global_number: null,
            order_number: null,
            globalOrderNumber: null,
            area_zone: null,
            cloth_count: null,
            cloth_count_verified: null,
            verified_cloth_count: null,
            weight_kg: null,
            order_total_kg: null,
            order_total_pieces: null,
            service_breakdown: null,
            split_note: '',
            is_store_pickup: false,
            priority_pinned: false,
            priority_pin_note: null,
            assigned_worker_id: null,
            assigned_worker_name: null,
            assigned_worker_role: null,
            assigned_worker_at: null,
            delivery_rack_override: false,
            delivery_rack_override_rack: null,
            delivery_rack_override_reason: null,
            bag_notes: [],
            latest_bag_note: null,
            latest_bag_note_at: null,
            latest_bag_note_by: null,
            conflict_flag: false,
            conflict_status: null,
            conflict_reason: null,
            conflict_slot_id: null,
            conflict_order_id: null,
            conflict_order_number: null,
            conflict_customer_name: null,
            conflict_previous_order_id: null,
            conflict_detected_at: null,
            awaiting_crate_return: true,
            updated_at: serverTimestamp(),
        });
        bagHistory(tx, bagId, 'unassigned', orderId);
    });
    logMgrStaffActivity('bag_unassigned', `Unassigned jute bag ${bagId}`, '', { bagId });
}

/** Deletes a bag. Only unassigned bags can be deleted. */
export async function deleteJuteBag(bagId) {
    const cleanBagId = String(bagId || '').trim();
    if (!cleanBagId || cleanBagId.includes('/') || cleanBagId === '.' || cleanBagId === '..') {
        throw new Error('Invalid bag ID.');
    }
    const ref = doc(db, 'jute_bags', cleanBagId);
    let bagData = null;
    await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        bagData = snap.data() || {};
        if (bagInUse(bagData)) throw new Error(`Bag "${cleanBagId}" is in use. Unassign it first.`);
        const slotIds = Array.from(
            new Set([bagData.slot_id, bagData.conflict_slot_id].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)),
        );
        const slotSnaps = (await Promise.all(
            slotIds.map((sid) => {
                const sRef = doc(db, 'dark_store_slots', sid);
                return tx.get(sRef).then((s) => (s.exists() ? [sRef, s.data()] : null));
            }),
        )).filter(Boolean);
        const aliases = expandBagAliasSet([cleanBagId, bagData.short_code, bagData.pending_short_code, ...(Array.isArray(bagData.legacy_ids) ? bagData.legacy_ids : [])]);
        const upperSet = new Set(Array.from(aliases).map((a) => String(a).trim().toUpperCase()));
        for (const [sRef, sData] of slotSnaps) {
            const nextIds = (Array.isArray(sData.bagIds) ? sData.bagIds : []).filter((x) => !upperSet.has(String(x || '').trim().toUpperCase()));
            tx.update(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() });
        }
        tx.delete(ref);
        bagHistory(tx, cleanBagId, 'deleted');
    });
    if (bagData) {
        await recordManagerDeletionReport(db, auth, {
            category: 'jute_bag_delete',
            actionLabel: `Deleted jute bag ${bagId}`,
            records: [{
                id: bagId,
                title: `Jute Bag ${bagId}`,
                collection: 'jute_bags',
                status: bagData.status || 'unassigned',
                details: 'Deleted from manager dashboard',
            }],
        }).catch(() => {});
    }
}

/* ---- Manager Issues: Operations issue tracking for B2B and B2C ---- */

const managerIssuesCol = collection(db, 'manager_issues');

/** Subscribe to live updates of manager issues (shared ref-counted channel). */
export function subscribeManagerIssues(callback, onError) {
  return subscribeSharedManagerIssues(callback, onError);
}

/** Subscribe to live updates of customer complaints (`normal_complaint`, shared ref-counted channel). */
export function subscribeCustomerComplaints(callback, onError, maxLimit = 500) {
  if (maxLimit === 500) {
    return subscribeSharedComplaints(callback, onError);
  }
  const q = query(collection(db, 'normal_complaint'), limit(maxLimit));
  const toMs = (v) => {
    if (!v) return 0;
    if (typeof v?.toMillis === 'function') return v.toMillis();
    if (typeof v?.toDate === 'function') return v.toDate().getTime();
    if (typeof v?.seconds === 'number') return v.seconds * 1000;
    const p = Date.parse(v);
    return Number.isNaN(p) ? 0 : p;
  };
  return onSnapshot(q, (snap) => {
    const list = snap.docs
      .map((d) => {
        const data = d.data() || {};
        const ms = toMs(data.createdAt) || toMs(data.updatedAt) || toMs(data.timestamp) || 0;
        return {
          id: d.id,
          ...data,
          createdAtDate: ms ? new Date(ms) : new Date(0),
          createdAtMs: ms,
        };
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    callback(list);
  }, onError);
}

/** Add a new manager issue (B2B or B2C) */
export async function addManagerIssue(issue) {
  const id = `issue_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const ref = doc(managerIssuesCol, id);
  const dateStr = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

  const issueDoc = {
    ...issue,
    id,
    date: issue.date || dateStr,
    status: issue.status || 'pending', // 'pending' | 'checking' | 'resolved'
    severity: issue.severity || 'normal', // 'normal' | 'high' | 'critical'
    scope: issue.scope || 'b2c', // 'b2b' | 'b2c'
    reportedBy: actor(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(ref, issueDoc);
  logMgrStaffActivity('issue_created', `Created ops issue "${issue.title || issue.type || id}" (${issueDoc.scope})`, '', { issueId: id, scope: issueDoc.scope, severity: issueDoc.severity });
  return id;
}

/** Update an existing manager issue */
export async function updateManagerIssue(id, patch = {}) {
  const ref = doc(managerIssuesCol, id);
  await setDoc(ref, {
    ...patch,
    updatedAt: serverTimestamp(),
    lastUpdatedBy: actor(),
  }, { merge: true });
  logMgrStaffActivity('issue_updated', `Updated ops issue ${id}${patch.status ? ` → ${patch.status}` : ''}`, '', { issueId: id, fields: Object.keys(patch || {}) });
}

/** Delete a manager issue and archive a deletion report (unless skipReport is true) */
export async function deleteManagerIssue(id, { skipReport = false, reason = '' } = {}) {
  const ref = doc(managerIssuesCol, id);
  const snap = await getDoc(ref).catch(() => null);
  const data = snap?.exists() ? snap.data() : {};
  await deleteDoc(ref);
  if (skipReport) return;
  await recordManagerDeletionReport(db, auth, {
    category: 'manager_issue_delete',
    actionLabel: `Deleted Ops Issue — ${data.title || data.subject || id}`,
    reason: String(reason || '').trim(),
    records: [{
      id,
      title: data.title || data.subject || id,
      date: data.date || '',
      collection: 'manager_issues',
      status: data.status || 'deleted',
      details: `${data.scope || 'b2c'} · ${data.severity || 'normal'}${data.description ? ` · ${data.description}` : ''}`,
      restorePayload: { ...data },
    }],
  }).catch(() => {});
}

/** Upload issue proof photo to Firebase Storage */
export async function uploadIssuePhoto(file) {
  return uploadB2bPhoto(file, 'manager_issue_photos');
}

/* ---- Customer Profile Drawer (one-shot reads, zero persistent listeners) ---- */

/**
 * Fetches a customer's order history from `cartdetails` (one-shot getDocs).
 * Prefers `userId` (uses the existing composite index on userId + createdAt desc),
 * falling back to `userMobile` for walk-in orders without a userId.
 */
export async function fetchCustomerOrders({ userId = '', phone = '', max = 30 } = {}) {
  const uid = String(userId || '').trim();
  const mob = String(phone || '').trim();
  const toMs = (o) => {
    const t = o?.createdAt || o?.orderTimestamp || o?.updatedAt;
    if (!t) return 0;
    if (typeof t.toMillis === 'function') return t.toMillis();
    if (typeof t.toDate === 'function') return t.toDate().getTime();
    if (typeof t === 'number') return t;
    const p = Date.parse(t);
    return Number.isFinite(p) ? p : 0;
  };

  if (uid) {
    try {
      const q = query(
        collection(db, 'cartdetails'),
        where('userId', '==', uid),
        orderBy('createdAt', 'desc'),
        limit(max + 1),
      );
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return { orders: docs.slice(0, max), hasMore: docs.length > max };
    } catch (err) {
      // Fallback if composite index is unavailable in a dev environment
      console.warn('fetchCustomerOrders indexed query failed, falling back:', err);
      const q = query(collection(db, 'cartdetails'), where('userId', '==', uid), limit(max));
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b) - toMs(a));
      return { orders: docs, hasMore: false };
    }
  }

  if (mob && !isPlaceholderPhone(mob)) {
    const q = query(collection(db, 'cartdetails'), where('userMobile', '==', mob), limit(max));
    const snap = await getDocs(q);
    const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b) - toMs(a));
    return { orders: docs, hasMore: false };
  }

  return { orders: [], hasMore: false };
}

export async function fetchOrderById(orderId) {
  const id = String(orderId || '').trim();
  if (!id || id.includes('/') || id === '.' || id === '..') return null;
  const snap = await getDoc(doc(db, 'cartdetails', id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** One-shot read of `users/{userId}` (1 single Firestore read) to compare profile identity vs order names. */
export async function fetchUserProfile(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return { profile: null, error: null };
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return { profile: null, error: null };
    const u = snap.data() || {};
    const names = [...new Set(
      [u.name, u.fullName, u.userName, u.displayName]
        .map((s) => String(s || '').trim())
        .filter(Boolean),
    )];
    const rawEmail = String(u.primaryEmail || u.email || '').trim();
    const email = rawEmail.toLowerCase().endsWith('@laundry.app') ? '' : rawEmail;
    const plan = u.subscriptionPlan && typeof u.subscriptionPlan === 'object' ? u.subscriptionPlan : null;
    const rawAddr = String(u.defaultAddress || u.address || '').trim();
    const removedPhoto =
      u.profilePhotoRemoved === true ||
      (Object.prototype.hasOwnProperty.call(u, 'profilePhotoUrl') && !String(u.profilePhotoUrl || '').trim());
    const rawPhoto = removedPhoto
      ? ''
      : [u.profilePhotoUrl, u.photoURL, u.photoUrl, u.profileImage, u.profilePicture, u.avatarUrl]
          .map((s) => String(s || '').trim())
          .find((s) => /^https?:\/\//i.test(s)) || '';
    return {
      profile: {
        uid,
        name: names[0] || '',
        altNames: names.slice(1),
        mobile: String(u.mobile || u.phone || u.phoneNumber || u.mobileNumber || '').trim(),
        email,
        studentEmail: String(u.studentEmail || '').trim(),
        defaultAddress: rawAddr,
        profilePhotoUrl: rawPhoto,
        society: String(u.society || u.hostel || u.hostelName || '').trim(),
        room: String(u.room || u.roomNo || u.flatNo || '').trim(),
        subscriptionActive: Boolean(u.subscriptionActive),
        subscriptionRevoked: Boolean(u.subscriptionRevoked),
        subscriptionPlan: plan,
        subscriptionPlanId: String(u.subscriptionPlanId || plan?.planId || plan?.id || '').trim(),
        subscriptionPlanLabel: String(plan?.label || plan?.name || u.subscriptionPlanLabel || '').trim(),
        subscriptionPlanKind: String(plan?.kind || '').trim(),
        subscriptionPlanKg: plan?.kg ?? u.subscriptionPlanKg ?? null,
        subscriptionPlanPieces: plan?.pieces ?? u.subscriptionPlanPieces ?? null,
        subscriptionUsedPieces: u.subscriptionUsedPieces || u.subscriptionPiecesUsed || null,
        subscriptionUsedPickups: Number(u.subscriptionUsedPickups ?? u.subscriptionPickupsUsed ?? 0) || 0,
        subscriptionFreePickups: Number(plan?.freePickups ?? plan?.freeDeliveries ?? u.subscriptionFreePickups ?? 0) || 0,
        subscriptionAmount: Number(u.subscriptionAmount ?? plan?.price ?? 0) || 0,
        subscriptionStartDate: u.subscriptionStartDate || null,
        subscriptionExpiryDate: u.subscriptionExpiryDate || u.subscriptionExpiry || null,
        subscriptionUsedKg: Number(u.subscriptionUsedKg) || 0,
        subscriptionGrantNote: String(u.subscriptionGrantNote || '').trim(),
        isEmployeeBenefit: Boolean(
          u.isEmployeeBenefit
          || u.subscriptionPlanId === 'soc_employee_benefit'
          || String(u.subscriptionPlanId || '').toLowerCase().startsWith('emp_')
          || plan?.isEmployeeBenefit
          || plan?.unlimited,
        ),
        passActive: Boolean(u.passActive) && !u.passRevoked,
        passRevoked: Boolean(u.passRevoked),
        passPlanId: String(u.passPlanId || u.andesPass?.planId || '').trim(),
        passLabel: String(u.passLabel || u.andesPass?.label || (u.passActive ? 'Andes Pass' : '')).trim(),
        passStartDate: u.passStartDate || u.andesPass?.startDate || null,
        passExpiryDate: u.passExpiryDate || u.andesPass?.expiryDate || null,
        passFreeDeliveryThreshold: Number(u.passFreeDeliveryThreshold ?? u.andesPass?.freeDeliveryThreshold ?? 149) || 149,
        passSteamIronPrice: Number(u.passSteamIronPrice ?? u.andesPass?.steamIronPrice ?? 10) || 10,
        passInheritedFromEmployeeBenefit: Boolean(u.passInheritedFromEmployeeBenefit || u.andesPass?.inheritedFromEmployeeBenefit),
      },
      error: null,
    };
  } catch (err) {
    return { profile: null, error: err?.code || err?.message || 'Could not load profile.' };
  }
}

/** Collect rider/store photos from an order doc, falling back to Storage listAll only when doc fields are empty. */
export async function fetchOrderPhotoUrls(order) {
  if (!order) return [];
  const items = [];
  const seen = new Set();
  const add = (url, tag) => {
    const s = String(url || '').trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    items.push({ url: s, tag });
  };
  (Array.isArray(order.photoUrls) ? order.photoUrls : []).forEach((u) => add(u, 'Rider / Order'));
  (Array.isArray(order.rewashPhotoUrls) ? order.rewashPhotoUrls : []).forEach((u) => add(u, 'Rewash'));
  (Array.isArray(order.imageUrls) ? order.imageUrls : []).forEach((u) => add(u, 'Pickup Photo'));
  if (items.length > 0 || !order.id) return items;

  const rawName = String(order.userName || order.customerName || '').trim();
  const safeFolder = rawName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'unknown_user';
  const prefixes = [`order_photos/${order.id}`, `order_photos/${safeFolder}/${order.id}`];
  for (const prefix of prefixes) {
    try {
      const { storage, ref, listAll, getDownloadURL } = await loadStorageApi();
      const listed = await listAll(ref(storage, prefix));
      if (listed.items.length > 0) {
        const urls = await Promise.all(listed.items.slice(0, 12).map((item) => getDownloadURL(item)));
        urls.forEach((u) => add(u, 'Storage Photo'));
        if (items.length > 0) break;
      }
    } catch {
      // ignore missing/blocked folder
    }
  }
  return items;
}

/** One-shot read of `wallets/{userId}` (1 single Firestore read). */
export async function fetchCustomerWalletSummary(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return { wallet: null, error: null };
  try {
    const snap = await getDoc(doc(db, 'wallets', uid));
    return { wallet: snap.exists() ? { id: snap.id, ...snap.data() } : null, error: null };
  } catch (err) {
    return { wallet: null, error: err?.code || err?.message || 'Could not load wallet.' };
  }
}

const FULL_DB_CACHE_TTL_MS = 90000;
const _recentOrdersCache = { list: null, ts: 0, promise: null };
const _recentB2bCache = { list: null, ts: 0, promise: null };
const _ridersSearchCache = { list: null, ts: 0, promise: null };
const _bagsSearchCache = { list: null, ts: 0, promise: null };

export function clearFirebaseSearchCaches() {
  _recentOrdersCache.list = null; _recentOrdersCache.ts = 0; _recentOrdersCache.promise = null;
  _recentB2bCache.list = null; _recentB2bCache.ts = 0; _recentB2bCache.promise = null;
  _ridersSearchCache.list = null; _ridersSearchCache.ts = 0; _ridersSearchCache.promise = null;
  _bagsSearchCache.list = null; _bagsSearchCache.ts = 0; _bagsSearchCache.promise = null;
  _activeRidersFetchCache.list = null; _activeRidersFetchCache.at = 0; _activeRidersFetchCache.promise = null;
  subscribersSearchCache.list = null; subscribersSearchCache.ts = 0; subscribersSearchCache.promise = null;
  _deliveryPolicyCache = null; _deliveryPolicyFetchedAt = 0;
  _serviceCategoriesCache = null;
  clearPricesCatalogCache();
}

async function getRecentOrdersCache() {
  const shared = getSharedRecentOrders();
  if (Array.isArray(shared) && shared.length >= 150) return shared;
  const now = Date.now();
  if (_recentOrdersCache.list && now - _recentOrdersCache.ts < FULL_DB_CACHE_TTL_MS) {
    return _recentOrdersCache.list;
  }
  if (!_recentOrdersCache.promise) {
    _recentOrdersCache.promise = getDocs(
      query(collection(db, 'cartdetails'), orderBy('createdAt', 'desc'), limit(500)),
    )
      .then((snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        _recentOrdersCache.list = list;
        _recentOrdersCache.ts = Date.now();
        return list;
      })
      .catch(() => _recentOrdersCache.list || [])
      .finally(() => { _recentOrdersCache.promise = null; });
  }
  return _recentOrdersCache.promise;
}

async function getRecentB2bCache() {
  const now = Date.now();
  if (_recentB2bCache.list && now - _recentB2bCache.ts < FULL_DB_CACHE_TTL_MS) {
    return _recentB2bCache.list;
  }
  if (!_recentB2bCache.promise) {
    _recentB2bCache.promise = Promise.all([
      getDocs(query(collection(db, 'managerB2bEntries'), orderBy('createdAt', 'desc'), limit(250))).catch(() => null),
      getDocs(query(collection(db, 'hostels_orders'), orderBy('createdAt', 'desc'), limit(200))).catch(() => null),
    ])
      .then(([mgrSnap, hostelSnap]) => {
        const list = [];
        (mgrSnap?.docs || []).forEach((d) => list.push({ id: d.id, _source: 'managerB2bEntries', ...d.data() }));
        (hostelSnap?.docs || []).forEach((d) => list.push({ id: d.id, _source: 'hostels_orders', ...d.data() }));
        _recentB2bCache.list = list;
        _recentB2bCache.ts = Date.now();
        return list;
      })
      .catch(() => _recentB2bCache.list || [])
      .finally(() => { _recentB2bCache.promise = null; });
  }
  return _recentB2bCache.promise;
}

async function getRidersCache() {
  const shared = getSharedRiders();
  if (shared?.activeRiders) return shared.activeRiders;
  const now = Date.now();
  if (_ridersSearchCache.list && now - _ridersSearchCache.ts < FULL_DB_CACHE_TTL_MS) {
    return _ridersSearchCache.list;
  }
  if (!_ridersSearchCache.promise) {
    _ridersSearchCache.promise = fetchActiveRiders()
      .then((list) => {
        _ridersSearchCache.list = list || [];
        _ridersSearchCache.ts = Date.now();
        return _ridersSearchCache.list;
      })
      .catch(() => _ridersSearchCache.list || [])
      .finally(() => { _ridersSearchCache.promise = null; });
  }
  return _ridersSearchCache.promise;
}

async function getBagsCache() {
  const shared = getSharedJuteBags();
  if (shared?.bags) return shared.bags;
  const now = Date.now();
  if (_bagsSearchCache.list && now - _bagsSearchCache.ts < FULL_DB_CACHE_TTL_MS) {
    return _bagsSearchCache.list;
  }
  if (!_bagsSearchCache.promise) {
    _bagsSearchCache.promise = getDocs(collection(db, 'jute_bags'))
      .then((snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        _bagsSearchCache.list = list;
        _bagsSearchCache.ts = Date.now();
        return list;
      })
      .catch(() => _bagsSearchCache.list || [])
      .finally(() => { _bagsSearchCache.promise = null; });
  }
  return _bagsSearchCache.promise;
}

function orderSearchHaystack(o) {
  const addr = typeof o?.deliveryAddress === 'string'
    ? o.deliveryAddress
    : (o?.deliveryAddress?.address || o?.deliveryAddress?.addressLine || '');
  const svcKeys = o?.services && typeof o.services === 'object' ? Object.keys(o.services).join(' ') : '';
  const bagBits = [
    o?.bagCode,
    o?.juteBagCode,
    ...(Array.isArray(o?.bagCodes) ? o.bagCodes : []),
    ...(Array.isArray(o?.assignedBags) ? o.assignedBags.map((b) => (typeof b === 'string' ? b : b?.bagCode || b?.code || '')) : []),
  ].filter(Boolean).join(' ');
  return [
    o?.id,
    o?.globalOrderNumber != null ? `${o.globalOrderNumber} #${o.globalOrderNumber}` : '',
    o?.userName, o?.customerName, o?.name,
    o?.userMobile, o?.phoneNumber, o?.mobile, o?.phone,
    addr, o?.address, o?.location?.address, o?.location?.userEnteredAddress, o?.formattedAddress,
    o?.area, o?.areaKey, o?.areaZone, o?.society, o?.hostel,
    o?.riderName, o?.pickupRiderName, o?.deliveryRiderName,
    o?.status, o?.paymentId, o?.merchantTransactionId, o?.transactionId, o?.razorpayPaymentId, o?.zohoPaymentId,
    o?.channel, o?.leadSource, o?.orderSource,
    svcKeys,
    bagBits,
  ].filter(Boolean).join(' ').toLowerCase();
}

function matchesAllTokens(haystack, tokens) {
  if (!tokens.length) return false;
  return tokens.every((t) => haystack.includes(t));
}

/**
 * Automatic whole-database lookup for B2C orders across:
 * 1) Exact indexed queries (Order #globalOrderNumber, 10-digit phone + users fallback, doc ID, jute bag code)
 * 2) Lazy 90s cached scan of the 500 most recent orders across ALL dates for partial text/name/area/service/payment queries.
 */
export async function searchOrdersInDatabase(rawQuery) {
  const raw = String(rawQuery || '').trim();
  const cleaned = raw.replace(/^#/, '');
  if (!cleaned) return { orders: [], verifications: {} };

  const found = new Map();
  const digits = cleaned.replace(/\D/g, '');
  const tokens = cleaned.toLowerCase().split(/\s+/).map((t) => t.replace(/^#/, '')).filter(Boolean);
  const jobs = [];

  // 1. Short numeric query -> globalOrderNumber (e.g. 3278)
  if (/^\d{1,7}$/.test(cleaned)) {
    const numVal = Number(cleaned);
    jobs.push(
      getDocs(query(collection(db, 'cartdetails'), where('globalOrderNumber', '==', numVal), limit(15)))
        .then((snap) => snap.docs.forEach((d) => found.set(d.id, { id: d.id, ...d.data() })))
        .catch(() => null),
    );
  }

  // 2. 10-digit phone number (with or without +91) -> cartdetails + users fallback
  if (digits.length >= 10 && digits.length <= 13) {
    const ten = digits.slice(-10);
    const variants = [...new Set([ten, `+91${ten}`, `91${ten}`, cleaned])].slice(0, 4);
    jobs.push(
      Promise.all([
        getDocs(query(collection(db, 'cartdetails'), where('userMobile', 'in', variants), limit(25))).catch(() => null),
        getDocs(query(collection(db, 'cartdetails'), where('phoneNumber', 'in', variants), limit(25))).catch(() => null),
        getDocs(query(collection(db, 'users'), where('mobile', 'in', variants), limit(5))).catch(() => null),
        getDocs(query(collection(db, 'users'), where('phoneNumber', 'in', variants), limit(5))).catch(() => null),
      ]).then(async ([mSnap, pSnap, uMSnap, uPSnap]) => {
        mSnap?.docs?.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
        pSnap?.docs?.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
        const uids = new Set();
        uMSnap?.docs?.forEach((d) => uids.add(d.id));
        uPSnap?.docs?.forEach((d) => uids.add(d.id));
        if (uids.size > 0) {
          const uOrders = await Promise.all(
            [...uids].slice(0, 3).map((uid) =>
              getDocs(query(collection(db, 'cartdetails'), where('userId', '==', uid), limit(20))).catch(() => null),
            ),
          );
          uOrders.forEach((s) => s?.docs?.forEach((d) => found.set(d.id, { id: d.id, ...d.data() })));
        }
      }),
    );
  }

  // 3. Exact Firestore document ID (12+ alphanumeric chars)
  if (cleaned.length >= 12 && /^[a-zA-Z0-9_-]+$/.test(cleaned)) {
    jobs.push(
      getDoc(doc(db, 'cartdetails', cleaned))
        .then((docSnap) => { if (docSnap?.exists()) found.set(docSnap.id, { id: docSnap.id, ...docSnap.data() }); })
        .catch(() => null),
    );
  }

  // 4. Jute bag code lookup (e.g. A-12, BAG05) -> fetch linked order
  if (/^[a-zA-Z]{1,4}-?\d{1,6}$/.test(cleaned)) {
    const codeUpper = cleaned.toUpperCase();
    jobs.push(
      getBagsCache().then(async (bags) => {
        const hits = bags.filter((b) => {
          const bc = String(b.bagCode || b.bag_code || b.code || b.id || '').toUpperCase();
          return bc === codeUpper || bc.replace(/-/g, '') === codeUpper.replace(/-/g, '');
        });
        const orderIds = [...new Set(hits.map((b) => b.current_order_id || b.currentOrderId).filter(Boolean))].slice(0, 5);
        const oSnaps = await Promise.all(orderIds.map((oid) => getDoc(doc(db, 'cartdetails', oid)).catch(() => null)));
        oSnaps.forEach((s) => { if (s?.exists()) found.set(s.id, { id: s.id, ...s.data() }); });
      }),
    );
  }

  // 5. Partial / text / multi-word search across 90s-cached 500 most recent orders (all dates)
  if (cleaned.length >= 2 && tokens.length > 0) {
    jobs.push(
      getRecentOrdersCache().then((list) => {
        for (const o of list) {
          if (found.has(o.id)) continue;
          if (matchesAllTokens(orderSearchHaystack(o), tokens)) {
            found.set(o.id, o);
            if (found.size >= 60) break;
          }
        }
      }),
    );
  }

  await Promise.all(jobs);

  const orders = [...found.values()].sort((a, b) => {
    const ms = (o) => (o?.createdAt?.toMillis ? o.createdAt.toMillis() : 0);
    return ms(b) - ms(a);
  });

  // Fetch matching verification docs in parallel (1 read per matched order, capped at 15)
  const verifications = {};
  if (orders.length > 0) {
    const vSnaps = await Promise.all(
      orders.slice(0, 15).map((o) => getDoc(doc(verCol, o.id)).catch(() => null)),
    );
    vSnaps.forEach((s) => { if (s?.exists()) verifications[s.id] = s.data(); });
  }

  return { orders, verifications };
}

/**
 * Global "Search Everything" across Orders (full DB), B2B entries/properties,
 * Customers & Subscribers, Riders, and Jute Bags using cached + indexed queries.
 */
export async function searchEverythingInManager(rawQuery, { b2cRows = [], b2bEntries = [] } = {}) {
  const cleaned = String(rawQuery || '').trim().replace(/^#/, '');
  const tokens = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
  if (!cleaned || tokens.length === 0) {
    return { orders: [], b2b: [], customers: [], riders: [], bags: [] };
  }

  const [orderRes, customerRes, b2bCached, ridersList, bagsList] = await Promise.all([
    searchOrdersInDatabase(rawQuery).catch(() => ({ orders: [], verifications: {} })),
    searchCustomersAndSubscriptions(rawQuery, b2cRows).catch(() => []),
    getRecentB2bCache().catch(() => []),
    getRidersCache().catch(() => []),
    getBagsCache().catch(() => []),
  ]);

  // Orders (deduped, max 20)
  const orders = (orderRes.orders || []).slice(0, 20);

  // B2B entries (live prop entries + cached DB entries, deduped, max 20)
  const b2bMap = new Map();
  [...(b2bEntries || []), ...(b2bCached || [])].forEach((e) => {
    if (!e?.id || b2bMap.has(e.id)) return;
    const hay = [
      e.id, e.client, e.clientName, e.hostel, e.propertyName, e.area,
      e.date, e.note, e.notes, e.status, e.batchNo,
    ].filter(Boolean).join(' ').toLowerCase();
    if (matchesAllTokens(hay, tokens)) b2bMap.set(e.id, e);
  });
  const b2b = [...b2bMap.values()].slice(0, 20);

  // Customers & subscribers (max 20)
  const customers = (Array.isArray(customerRes) ? customerRes : []).slice(0, 20);

  // Riders (max 20)
  const riders = (ridersList || []).filter((r) => {
    const hay = [r.id, r.name, r.fullName, r.phone, r.mobile, r.phoneNumber, r.area, r.status, r.email]
      .filter(Boolean).join(' ').toLowerCase();
    return matchesAllTokens(hay, tokens);
  }).slice(0, 20);

  // Jute Bags (max 20)
  const bags = (bagsList || []).filter((b) => {
    const hay = [
      b.id, b.bagCode, b.bag_code, b.code, b.label, b.status,
      b.rack, b.current_rack, b.current_order_id, b.currentOrderId,
      b.customer_name, b.customerName, b.area,
    ].filter(Boolean).join(' ').toLowerCase();
    return matchesAllTokens(hay, tokens);
  }).slice(0, 20);

  return { orders, b2b, customers, riders, bags };
}

/** Full wallet audit (normalized legacy + current transactions, ledger mismatch check, and top-level gateway payments). */
export async function fetchCustomerWalletTransactions(userId, max = 100) {
  const uid = String(userId || '').trim();
  if (!uid) return { transactions: [], ledgerAudit: null, paymentRecords: [], error: null };
  try {
    const res = await httpsCallable(functions, 'adminWalletHistory', { timeout: 60000 })({ uid });
    const data = res?.data || {};
    return {
      transactions: (data.transactions || []).slice(0, max),
      ledgerAudit: data.ledgerAudit || null,
      paymentRecords: data.paymentRecords || [],
      error: null,
    };
  } catch (cfErr) {
    // Fallback to direct Firestore read (without orderBy so legacy docs without timestamp aren't dropped)
    try {
      const snap = await getDocs(query(collection(db, 'wallets', uid, 'transactions'), limit(max)));
      const list = snap.docs.map((d) => {
        const t = d.data() || {};
        const rawAmt = Number(t.amount) || 0;
        const type = String(t.type || '').toLowerCase();
        return {
          id: d.id,
          ...t,
          amount: Math.abs(rawAmt),
          rawAmount: rawAmt,
          hadNegativeAmountBug: type === 'debit' && rawAmt < 0,
          timestampMs: t.timestamp?.toMillis ? t.timestamp.toMillis() : (t.createdAt?.toMillis ? t.createdAt.toMillis() : null),
        };
      });
      list.sort((a, b) => (Number(b.timestampMs) || 0) - (Number(a.timestampMs) || 0));
      return { transactions: list, ledgerAudit: null, paymentRecords: [], error: null };
    } catch (err) {
      return {
        transactions: [],
        ledgerAudit: null,
        paymentRecords: [],
        error: err?.code || cfErr?.message || 'Could not load wallet transactions.',
      };
    }
  }
}

/* ============================================================================
   Multi-Store Facility Layer (`store_locations`, `store_transfers`, `outlet_shelf_slots`)
   NOTE: Never use `stores` for physical facilities — that collection is used by
   the Store Mobile App for login accounts & FCM tokens.
   ============================================================================ */

export const DEFAULT_STORES = [
  {
    id: 'kothrud-dark-store',
    name: 'Kothrud',
    label: 'Kothrud · Dark Store',
    shortLabel: 'Kothrud',
    storeType: 'dark_store',
    area: 'Kothrud',
    address: 'Kothrud, Pune',
    active: true,
  },
  {
    id: 'bhugaon-outlet',
    name: 'Bhugaon',
    label: 'Bhugaon · Outlet',
    shortLabel: 'Bhugaon',
    storeType: 'outlet',
    area: 'Bhugaon',
    address: 'Bhugaon, Pune',
    shelfCount: 20,
    status: 'coming_soon',
    isComingSoon: true,
    launchDateLabel: '15 Jan 2027',
    active: true,
  },
];

function mergeStoresList(docs = []) {
  const byId = new Map();
  DEFAULT_STORES.forEach((s) => byId.set(s.id, { ...s }));
  docs.forEach((raw) => {
    const id = String(raw?.id || '').trim();
    if (!id) return;
    const base = byId.get(id) || {};
    const storeType = raw.storeType || base.storeType || 'dark_store';
    const name = raw.name || base.name || id;
    const typeLabel = storeType === 'outlet' ? 'Outlet' : 'Dark Store';
    byId.set(id, {
      ...base,
      ...raw,
      id,
      name,
      storeType,
      shortLabel: raw.shortLabel || base.shortLabel || name,
      label: raw.label || base.label || `${name} · ${typeLabel}`,
      active: raw.active !== false,
    });
  });
  return [...byId.values()].filter((s) => s.active !== false);
}

/** Subscribes to physical store facility documents in `store_locations`. */
export function subscribeStores(cb) {
  const safeCb = typeof cb === 'function' ? cb : () => {};
  try {
    return onSnapshot(
      collection(db, 'store_locations'),
      (snap) => {
        const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        safeCb(mergeStoresList(docs));
      },
      () => {
        safeCb(DEFAULT_STORES.map((s) => ({ ...s })));
      },
    );
  } catch {
    safeCb(DEFAULT_STORES.map((s) => ({ ...s })));
    return () => {};
  }
}

/** Subscribes to inter-store transfer batches (`store_transfers`, shared ref-counted channel). */
export function subscribeStoreTransfers(storeId, cb) {
  const safeCb = typeof cb === 'function' ? cb : () => {};
  return subscribeSharedStoreTransfers(storeId, safeCb, () => safeCb([]));
}

export async function createStoreTransferBatch(payload = {}) {
  const nowMs = Date.now();
  const data = {
    fromStoreId: payload.fromStoreId || 'bhugaon-outlet',
    toStoreId: payload.toStoreId || 'kothrud-dark-store',
    direction: payload.direction || 'outbound_to_kothrud',
    status: payload.status || 'draft',
    bagCodes: Array.isArray(payload.bagCodes) ? payload.bagCodes : [],
    orderIds: Array.isArray(payload.orderIds) ? payload.orderIds : [],
    notes: String(payload.notes || '').trim(),
    ...payload,
    createdAt: serverTimestamp(),
    createdAtMs: nowMs,
    updatedAt: serverTimestamp(),
    createdBy: actor(),
  };
  const refDoc = await addDoc(collection(db, 'store_transfers'), data);
  logMgrStaffActivity('store_transfer_created', `Created transfer batch ${refDoc.id}`, '', {
    fromStoreId: data.fromStoreId,
    toStoreId: data.toStoreId,
    status: data.status,
  });
  return { id: refDoc.id, ...data };
}

export async function updateStoreTransferBatch(id, patch = {}) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('Transfer batch ID is required.');
  await setDoc(
    doc(db, 'store_transfers', cleanId),
    {
      ...patch,
      updatedAt: serverTimestamp(),
      updatedBy: actor(),
    },
    { merge: true },
  );
  logMgrStaffActivity('store_transfer_updated', `Updated transfer batch ${cleanId}`, '', {
    status: patch.status,
  });
  return { id: cleanId, ...patch };
}

export const OUTLET_SHELF_SLOTS = Array.from({ length: 20 }, (_, i) => `S-${String(i + 1).padStart(2, '0')}`);

/** Subscribes to `outlet_shelf_slots` for an outlet (shared ref-counted channel). */
export function subscribeOutletShelf(storeId, cb) {
  const safeCb = typeof cb === 'function' ? cb : () => {};
  return subscribeSharedOutletShelf(storeId, safeCb, () => {});
}

export async function upsertOutletShelfSlot(storeId, slotId, patch = {}) {
  const cleanStore = String(storeId || 'bhugaon-outlet').trim();
  const cleanSlot = String(slotId || '').trim().toUpperCase();
  if (!cleanSlot) throw new Error('Shelf slot ID is required.');
  const docId = `${cleanStore}__${cleanSlot}`;
  const payload = {
    ...patch,
    storeId: cleanStore,
    slotId: cleanSlot,
    updatedAt: serverTimestamp(),
    updatedBy: actor(),
  };
  await setDoc(doc(db, 'outlet_shelf_slots', docId), payload, { merge: true });
  return { id: docId, ...payload };
}

/** Masks personal phone numbers for non-admin staff (e.g. "+91 •••• ••1234"). */
export function maskPhone(raw, showRaw = false) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (showRaw) return str;
  const digits = str.replace(/\D/g, '');
  if (digits.length < 4) return '+91 •••• ••••';
  const last4 = digits.slice(-4);
  return `+91 •••• ••${last4}`;
}
