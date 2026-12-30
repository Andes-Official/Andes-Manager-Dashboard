import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { DEFAULT_QR_PRINT_DIMS, normalizeQrPrintDims, QR_PRINT_MAX_MM, QR_PRINT_MIN_MM } from './darkStore';

function sanitizeStoredQrPrintDims(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_QR_PRINT_DIMS };
  const w = Number(raw.widthMm);
  const h = Number(raw.heightMm);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return { ...DEFAULT_QR_PRINT_DIMS };
  // Legacy oversized saved profiles (e.g. 100x100 mm) reset cleanly to the 60x60 mm thermal default.
  if (w < QR_PRINT_MIN_MM || w > QR_PRINT_MAX_MM || h < QR_PRINT_MIN_MM || h > QR_PRINT_MAX_MM) {
    return { ...DEFAULT_QR_PRINT_DIMS };
  }
  return normalizeQrPrintDims(raw);
}

const STORAGE_PREFIX = 'andes_qr_print_dims_v1_';
const EVENT_NAME = 'andes:qr-print-dims-updated';

export const QR_PRINT_PRESETS = [
  { label: '45 × 45 mm', widthMm: 45, heightMm: 45, marginMm: 1 },
  { label: '50 × 50 mm', widthMm: 50, heightMm: 50, marginMm: 1 },
  { label: '60 × 60 mm (Default)', widthMm: 60, heightMm: 60, marginMm: 1 },
  { label: '70 × 70 mm', widthMm: 70, heightMm: 70, marginMm: 1 },
  { label: '80 × 80 mm', widthMm: 80, heightMm: 80, marginMm: 1 },
];

export function readCachedQrPrintDims(uid) {
  if (!uid) return { ...DEFAULT_QR_PRINT_DIMS };
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${uid}`);
    if (!raw) return { ...DEFAULT_QR_PRINT_DIMS };
    return sanitizeStoredQrPrintDims(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_QR_PRINT_DIMS };
  }
}

function writeCachedQrPrintDims(uid, dims) {
  if (!uid) return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(dims));
  } catch {
    // ignore storage errors
  }
}

export async function loadProfileQrPrintDims(uid) {
  const targetUid = uid || auth.currentUser?.uid;
  if (!targetUid) return { ...DEFAULT_QR_PRINT_DIMS };

  try {
    const snap = await getDoc(doc(db, 'staff_preferences', targetUid));
    if (snap.exists()) {
      const saved = snap.data()?.qrPrintDimensions;
      if (saved && typeof saved === 'object') {
        const normalized = sanitizeStoredQrPrintDims(saved);
        writeCachedQrPrintDims(targetUid, normalized);
        return normalized;
      }
    }
  } catch {
    // fall back to local per-UID cache or default
  }

  return readCachedQrPrintDims(targetUid);
}

export async function saveProfileQrPrintDims(rawDims, uid) {
  const targetUid = uid || auth.currentUser?.uid;
  const dims = normalizeQrPrintDims(rawDims);

  if (targetUid) {
    writeCachedQrPrintDims(targetUid, dims);
    await setDoc(
      doc(db, 'staff_preferences', targetUid),
      {
        qrPrintDimensions: dims,
        updatedAt: serverTimestamp(),
        updatedByEmail: auth.currentUser?.email || '',
      },
      { merge: true },
    );
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(EVENT_NAME, {
        detail: { uid: targetUid || null, dims },
      }),
    );
  }
  return dims;
}

export function subscribeQrPrintDimsEvent(uid, callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = (e) => {
    const detail = e?.detail;
    if (!detail?.dims) return;
    if (uid && detail.uid && detail.uid !== uid) return;
    callback(normalizeQrPrintDims(detail.dims));
  };
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}
