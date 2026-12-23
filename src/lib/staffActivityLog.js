import { collection, doc, setDoc } from 'firebase/firestore';

let managerActorContext = { role: 'manager', name: '', email: '' };

export function setManagerActivityContext({ role = 'manager', name = '', email = '' } = {}) {
  managerActorContext = {
    role: String(role || 'manager').trim(),
    name: String(name || '').trim(),
    email: String(email || '').trim(),
  };
}

function shortDevice() {
  try {
    const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
    const browser = /Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser';
    const os = /Windows/.test(ua)
      ? 'Windows'
      : /Mac OS/.test(ua)
        ? 'macOS'
        : /Android/.test(ua)
          ? 'Android'
          : /iPhone|iPad/.test(ua)
            ? 'iOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Device';
    return `${browser} on ${os}`;
  } catch {
    return 'Web';
  }
}

/**
 * Logs a Manager Dashboard action to the unified `b2b_admin_edits/__staff_activity/entries`
 * collection (zero Cloud Function cost), matching Admin Portal & Store App schema.
 */
export function logManagerActivity(db, auth, {
  action,
  details = '',
  metadata = null,
  role = '',
  emailOverride = '',
  nameOverride = '',
  uidOverride = '',
}) {
  try {
    const u = auth?.currentUser;
    const email = emailOverride || u?.email || managerActorContext.email || '';
    const uid = uidOverride || u?.uid || '';
    if (!email && !uid) return;
    const now = Date.now();
    const id = `act_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const entry = {
      id,
      action: String(action || 'activity'),
      portal: 'manager',
      by: email || uid,
      byUid: uid,
      byName: nameOverride || managerActorContext.name || u?.displayName || email.split('@')[0] || '',
      byRole: String(role || managerActorContext.role || 'manager'),
      details: String(details || '').slice(0, 300),
      device: shortDevice(),
      atMs: now,
      ...(metadata ? { metadata } : {}),
    };
    setDoc(doc(collection(db, 'b2b_admin_edits', '__staff_activity', 'entries'), id), entry).catch(() => {});
  } catch {
    // Never break the user action if audit logging fails
  }
}
