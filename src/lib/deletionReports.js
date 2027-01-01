import { collection, doc, getDocs, limit, orderBy, query, setDoc } from 'firebase/firestore';
import { logManagerActivity } from './staffActivityLog';

const LOCAL_KEY = 'andes_deletion_reports_v1';
const SESSION_CACHE_KEY = 'andes_mgr_deletion_reports_session_v1';
const MAX_LOCAL_REPORTS = 80;
const MAX_STORED_RECORDS = 500;

export const DELETION_CATEGORIES = {
  b2b_entry_delete: { label: 'B2B Entry Deleted', bg: '#eef2ff', fg: '#3730a3' },
  inventory_delete: { label: 'Inventory Deleted', bg: '#ecfeff', fg: '#155e75' },
  jute_bag_delete: { label: 'Jute Bag Deleted', bg: '#f0fdfa', fg: '#115e59' },
  manager_issue_delete: { label: 'Ops Issue Deleted', bg: '#fdf2f8', fg: '#9d174d' },
  wallet_clear: { label: 'Wallet Clear', bg: '#fef2f2', fg: '#b91c1c' },
  wallet_deduct: { label: 'Wallet Deduction', bg: '#fffbeb', fg: '#92400e' },
  order_delete: { label: 'Order Deleted', bg: '#fff7ed', fg: '#c2410c' },
  issue_delete: { label: 'Issue Deleted', bg: '#fff1f2', fg: '#be123c' },
  coupon_delete: { label: 'Coupon Deleted', bg: '#faf5ff', fg: '#6b21a8' },
  manager_delete: { label: 'Manager Removed', bg: '#f1f5f9', fg: '#334155' },
};

export const DELETION_CATEGORY_ALIASES = {
  b2c_orders: 'order_delete',
  b2c_order: 'order_delete',
  b2c_order_delete: 'order_delete',
  cartdetails_delete: 'order_delete',
  order_deleted: 'order_delete',
  b2b_order_delete: 'b2b_entry_delete',
};

export function normalizeDeletionCategory(cat) {
  const raw = String(cat || 'deletion').trim().toLowerCase().replace(/\s+/g, '_');
  return DELETION_CATEGORY_ALIASES[raw] || raw;
}

export function getCategoryMeta(cat) {
  const key = normalizeDeletionCategory(cat);
  return DELETION_CATEGORIES[key] || {
    label: String(cat || 'Deletion').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    bg: '#f1f5f9',
    fg: '#334155',
  };
}

export function fmtIstDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  });
}

export function fmtInr(n) {
  if (n === null || n === undefined || String(n).trim() === '' || !Number.isFinite(Number(n))) return '—';
  const rounded = Math.round(Number(n) * 100) / 100;
  const hasDecimals = !Number.isInteger(rounded);
  if (rounded < 0) {
    return `-₹${Math.abs(rounded).toLocaleString('en-IN', hasDecimals ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`;
  }
  return `₹${rounded.toLocaleString('en-IN', hasDecimals ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`;
}

export function cleanDeletionActionLabel(label) {
  return String(label || '')
    .replace(/Cleared\s+(\d+)\s+wallets\s*\(\1\s+selected\s+wallets\)/i, 'Cleared $1 wallets')
    .trim();
}

function sanitizeVal(v, depth = 0) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 400 ? `${v.slice(0, 400)}…` : v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v?.toDate === 'function') {
    try { return v.toDate().toISOString(); } catch { return ''; }
  }
  if (depth >= 2) return '';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitizeVal(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v).slice(0, 25)) {
      if (val !== undefined && typeof val !== 'function') out[k] = sanitizeVal(val, depth + 1);
    }
    return out;
  }
  return String(v);
}

function sanitizeRecord(rec) {
  const out = {};
  for (const [k, v] of Object.entries(rec || {})) {
    if (v !== undefined && typeof v !== 'function') out[k] = sanitizeVal(v, 0);
  }
  return out;
}

function readLocal() {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocal(list) {
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(list.slice(0, MAX_LOCAL_REPORTS)));
  } catch {
    // ignore quota
  }
}

function readSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && Array.isArray(parsed.list) ? parsed.list : null;
  } catch {
    return null;
  }
}

function writeSession(list) {
  try {
    window.sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({ ts: Date.now(), list: list.slice(0, 120) }));
  } catch {
    // ignore
  }
}

function recordMatchKeys(r) {
  const keys = new Set();
  const add = (val) => {
    const clean = String(val ?? '').trim().replace(/^#/, '').toLowerCase();
    if (clean) keys.add(clean);
  };
  const recs = Array.isArray(r?.records) ? r.records : [];
  for (const rec of recs.slice(0, 3)) {
    if (!rec || typeof rec !== 'object') continue;
    add(rec.id);
    add(rec.uid);
    add(rec.code);
    add(rec.orderNumber);
    add(rec.globalOrderNumber);
    const titleMatch = String(rec.title || '').match(/#([A-Za-z0-9_-]{3,})/);
    if (titleMatch) add(titleMatch[1]);
  }
  const labelMatch = String(r?.actionLabel || '').match(/#([A-Za-z0-9_-]{3,})/);
  if (labelMatch) add(labelMatch[1]);
  return [...keys];
}

function primaryRecordKey(r) {
  const keys = recordMatchKeys(r);
  return keys[0] || String(r?.actionLabel || '').trim().toLowerCase();
}

export function mergeDeletionReports(cloudList = [], localList = []) {
  const byId = new Map();
  for (const r of [...localList, ...cloudList]) {
    if (!r || !r.id) continue;
    const normCat = normalizeDeletionCategory(r.category);
    const normalized = { ...r, category: normCat };
    const prev = byId.get(r.id);
    if (!prev || (normalized.synced && !prev.synced)) byId.set(r.id, normalized);
  }
  const sorted = Array.from(byId.values()).sort((a, b) => {
    if (Boolean(b.synced) !== Boolean(a.synced)) return b.synced ? 1 : -1;
    return (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0);
  });
  const kept = [];
  const keptKeys = [];
  for (const r of sorted) {
    const keys = recordMatchKeys(r);
    const ts = Number(r.createdAtMs) || 0;
    const dupIdx = kept.findIndex((prev, idx) => {
      if (prev.category !== r.category) return false;
      if (Math.abs((Number(prev.createdAtMs) || 0) - ts) > 120000) return false;
      if (!keys.length || !keptKeys[idx].length) return false;
      return keys.some((k) => keptKeys[idx].includes(k));
    });
    if (dupIdx === -1) {
      kept.push(r);
      keptKeys.push(keys);
    } else {
      // Keep the entry with richer metadata / restore payload
      const existing = kept[dupIdx];
      const preferNew =
        (!existing.synced && r.synced) ||
        (Boolean(r.restorePayload) && !existing.restorePayload) ||
        ((r.records?.length || 0) > (existing.records?.length || 0));
      if (preferNew) {
        kept[dupIdx] = r;
        keptKeys[dupIdx] = [...new Set([...keptKeys[dupIdx], ...keys])];
      } else {
        keptKeys[dupIdx] = [...new Set([...keptKeys[dupIdx], ...keys])];
      }
    }
  }
  return kept.sort((a, b) => (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0));
}

function mergeReports(cloudList, localList) {
  return mergeDeletionReports(cloudList, localList);
}

export async function recordManagerDeletionReport(db, auth, {
  category,
  actionLabel,
  reason = '',
  records = [],
  totalAmount = null,
  autoOpen = false,
}) {
  const now = Date.now();
  const fullRecords = (Array.isArray(records) ? records : []).map(sanitizeRecord);
  const safeCat = String(category || 'deletion').replace(/[^a-z0-9_-]/gi, '_');
  const firstKey = primaryRecordKey({ records: fullRecords, actionLabel }).replace(/[^a-z0-9_-]/gi, '_').slice(0, 32);
  const id = firstKey
    ? `del_${safeCat}_${firstKey}_${Math.floor(now / 60000)}`
    : `del_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const user = auth?.currentUser;
  const deletedBy = {
    email: user?.email || 'manager',
    name: user?.displayName || user?.email?.split('@')[0] || 'Manager',
    uid: user?.uid || '',
  };

  const storedRecords = fullRecords.slice(0, MAX_STORED_RECORDS);
  const report = {
    id,
    createdAtMs: now,
    app: 'manager_dashboard',
    category: String(category || 'deletion'),
    actionLabel: String(actionLabel || 'Deleted records'),
    reason: String(reason || '').trim(),
    deletedBy,
    recordCount: fullRecords.length,
    totalAmount: totalAmount === null || totalAmount === undefined ? null : Math.round(Number(totalAmount) * 100) / 100,
    skippedCount: 0,
    failedCount: 0,
    truncatedRecordsCount: Math.max(0, fullRecords.length - storedRecords.length),
    records: storedRecords,
    synced: false,
  };

  writeLocal(mergeReports([report], readLocal()));

  try {
    const colRef = collection(db, 'b2b_admin_edits', '__deletion_reports', 'entries');
    await setDoc(doc(colRef, id), { ...report, synced: true });
    report.synced = true;
    writeLocal(mergeReports([report], readLocal()));
    const sess = readSession();
    if (sess) writeSession(mergeReports([report], sess));
  } catch (err) {
    console.warn('Could not sync deletion report to Firestore (saved locally):', err?.message || err);
  }

  const actionMap = {
    wallet_clear: 'wallet_clear',
    wallet_deduct: 'wallet_deduct',
    order_delete: 'order_deleted',
    b2b_entry_delete: 'b2b_entry_deleted',
    inventory_delete: 'inventory_deleted',
    jute_bag_delete: 'jute_bag_deleted',
    manager_issue_delete: 'issue_deleted',
    issue_delete: 'issue_deleted',
  };
  logManagerActivity(db, auth, {
    action: actionMap[category] || 'deletion_report',
    details: `${actionLabel}${reason ? ` · Reason: ${reason}` : ''}`,
    metadata: { reportId: id, recordCount: fullRecords.length, totalAmount: report.totalAmount, category },
  });

  const fullReport = { ...report, records: fullRecords };
  try {
    window.dispatchEvent(new CustomEvent('andes:deletion-report', { detail: { report: fullReport, autoOpen } }));
  } catch {
    // ignore in non-browser env
  }
  return fullReport;
}

export async function fetchManagerDeletionReports(db, { force = false } = {}) {
  const local = readLocal();
  if (!force) {
    const cached = readSession();
    if (cached) return mergeReports(cached, local);
  }
  try {
    const colRef = collection(db, 'b2b_admin_edits', '__deletion_reports', 'entries');
    const snap = await getDocs(query(colRef, orderBy('createdAtMs', 'desc'), limit(100)));
    const cloud = snap.docs.map((d) => ({ id: d.id, ...d.data(), synced: true }));
    const merged = mergeReports(cloud, local);
    writeSession(merged);
    return merged;
  } catch (err) {
    console.warn('Could not fetch cloud deletion reports (using local cache):', err?.message || err);
    return local;
  }
}

export function buildReportTable(report) {
  const recs = Array.isArray(report?.records) ? report.records : [];
  const isWallet = report?.category === 'wallet_clear' || report?.category === 'wallet_deduct';
  if (isWallet) {
    const headers = ['Customer Name', 'Phone', 'Email', 'Wallet UID', 'Previous Balance (₹)', 'Amount Removed (₹)', 'New Balance (₹)', 'Status', 'Note'];
    const rows = recs.map((r) => [
      r.name || 'Unnamed',
      r.mobile || '',
      r.email || '',
      r.uid || r.id || '',
      Number(r.previousBalance ?? r.balance ?? 0),
      Number(r.amountRemoved ?? r.amount ?? 0),
      Number(r.newBalance ?? 0),
      r.status || 'deleted',
      r.error || r.note || report?.reason || '',
    ]);
    return { headers, rows };
  }
  const headers = ['Record ID', 'Title / Name', 'Contact / Date', 'Collection', 'Amount (₹)', 'Status', 'Details'];
  const rows = recs.map((r) => [
    r.id || r.uid || r.code || '',
    r.title || r.name || r.client || r.customerName || r.code || 'Record',
    r.date || r.mobile || r.phone || r.orderNumber || '',
    r.collection || r.type || report?.category || '',
    r.amount !== undefined && r.amount !== null && r.amount !== '' ? Number(r.amount) : '',
    r.status || 'deleted',
    r.details || r.description || r.note || r.reason || '',
  ]);
  return { headers, rows };
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  let s = String(v).replace(/\r\n|\r|\n/g, ' ');
  const isNumericLiteral = (typeof v === 'number' && Number.isFinite(v)) || /^-?\d+(?:\.\d+)?$/.test(s.trim());
  if (!isNumericLiteral && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadDeletionReportCsv(report) {
  const { headers, rows } = buildReportTable(report);
  const stamp = new Date(report.createdAtMs || Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const text = `\uFEFF${[headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}`;
  triggerDownload(new Blob([text], { type: 'text/csv;charset=utf-8' }), `andes_deletion_${report.category || 'report'}_${stamp}.csv`);
}

export function downloadDeletionReportJson(report) {
  const stamp = new Date(report.createdAtMs || Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const text = JSON.stringify(report, null, 2);
  triggerDownload(new Blob([text], { type: 'application/json;charset=utf-8' }), `andes_deletion_${report.category || 'report'}_${stamp}.json`);
}

const escHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

export function printDeletionReportPdf(report) {
  const { headers, rows } = buildReportTable(report);
  const w = window.open('', '_blank', 'width=980,height=720');
  if (!w) return;
  const html = `<!doctype html><html><head><title>Deletion Report — ${escHtml(report.actionLabel)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 24px; font-size: 12px; }
    .hdr { background: linear-gradient(135deg, #0b1329 0%, #1d4ed8 100%); color: #fff; padding: 16px 20px; border-radius: 10px; margin-bottom: 16px; }
    .hdr h1 { margin: 0; font-size: 17px; }
    .hdr p { margin: 4px 0 0; opacity: 0.85; font-size: 11px; }
    .meta { display: flex; gap: 18px; flex-wrap: wrap; margin-bottom: 14px; font-size: 12px; }
    .meta span b { color: #0f172a; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th, td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }
    th { background: #f8fafc; font-weight: 700; text-transform: uppercase; font-size: 10px; color: #475569; }
    tr:nth-child(even) { background: #f8fafc; }
    @media print { body { margin: 10px; } }
  </style></head><body>
  <div class="hdr">
    <h1>Andes Deletion Audit Report — ${escHtml(report.actionLabel)}</h1>
    <p>${escHtml(fmtIstDateTime(report.createdAtMs))} | Report ID: ${escHtml(report.id)} | By: ${escHtml(report.deletedBy?.email || report.deletedBy?.name || 'Manager')}</p>
  </div>
  <div class="meta">
    <span>Records Deleted: <b>${escHtml(report.recordCount ?? rows.length)}</b></span>
    ${report.totalAmount !== null && report.totalAmount !== undefined ? `<span>Total Amount: <b>${escHtml(fmtInr(report.totalAmount))}</b></span>` : ''}
    ${report.reason ? `<span>Reason: <b>${escHtml(report.reason)}</b></span>` : ''}
  </div>
  <table>
    <thead><tr><th>#</th>${headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td>${r.map((c) => `<td>${escHtml(c === '' ? '—' : c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>
  <script>window.onload = () => { window.print(); };</script>
  </body></html>`;
  w.document.open();
  w.document.write(html);
  w.document.close();
}
