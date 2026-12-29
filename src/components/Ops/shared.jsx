import React, { useEffect, useRef, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { X, CheckCircle2, Pencil, Ban, RotateCcw, Loader2, History, Lock, Trash2 } from 'lucide-react';

export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const shiftDay = (day, n) => {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const fmtKg = (n) => {
  const v = Number(n) || 0;
  return `${Number.isInteger(v * 10) ? v.toFixed(1) : v.toFixed(2)} kg`;
};
export const fmtDay = (day) => {
  if (!day) return '—';
  try {
    const d = new Date(`${day}T00:00:00`);
    if (isNaN(d.getTime())) return String(day);
    const isCurrentYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(isCurrentYear ? {} : { year: 'numeric' }),
    });
  } catch (_) {
    return String(day);
  }
};

export function Badge({ tone = 'gray', children, title }) {
  return <span className={`badge badge-${tone}`} title={title}>{children}</span>;
}

export function EmptyState({ title, sub }) {
  return (
    <div className="empty-state">
      <div className="empty-title">{title}</div>
      <div className="empty-sub">{sub}</div>
    </div>
  );
}

export function Sheet({ title, onClose, preventBackdropClose = false, children }) {
  const startedOnBackdropRef = useRef(false);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        startedOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = startedOnBackdropRef.current;
        startedOnBackdropRef.current = false;
        if (preventBackdropClose) return;
        if (startedOnBackdrop && e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="modal-sheet" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

const lastMonthRange = () => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from: fmt(start), to: fmt(end) };
};

const PRESETS = [
  { id: 'today', label: 'Today', range: () => ({ from: todayStr(), to: todayStr() }) },
  { id: 'yesterday', label: 'Yesterday', range: () => ({ from: shiftDay(todayStr(), -1), to: shiftDay(todayStr(), -1) }) },
  { id: 'week', label: 'Last 7 days', range: () => ({ from: shiftDay(todayStr(), -6), to: todayStr() }) },
  { id: 'month', label: 'This month', range: () => ({ from: `${todayStr().slice(0, 8)}01`, to: todayStr() }) },
  { id: 'lastMonth', label: 'Last month', range: lastMonthRange },
  { id: 'upcoming', label: 'Upcoming', range: () => ({ from: shiftDay(todayStr(), 1), to: shiftDay(todayStr(), 60) }) },
];

export const rangeLabel = ({ from, to }) => (from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`);

/** From–to range for the whole dashboard, with quick presets. */
export function RangeBar({ range, onChange, hideDates = false }) {
  const [pickedId, setPickedId] = useState(null);
  const matching = PRESETS.filter((p) => { const r = p.range(); return r.from === range.from && r.to === range.to; });
  const active = matching.find((p) => p.id === pickedId) || matching[0];
  const set = (from, to) => {
    setPickedId(null);
    onChange(from <= to ? { from, to } : { from: to, to: from });
  };
  return (
    <div className="range-bar">
      <div className="chip-row scroll range-presets">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            className={`chip ${active?.id === p.id ? 'chip-active' : ''}`}
            onClick={() => { setPickedId(p.id); onChange(p.range()); }}
          >
            {p.label}
          </button>
        ))}
      </div>
      {!hideDates && <div className="range-inputs">
        <label><span>From</span>
          <input className="form-input" type="date" value={range.from} onChange={(e) => e.target.value && set(e.target.value, range.to)} />
        </label>
        <label><span>To</span>
          <input className="form-input" type="date" value={range.to} onChange={(e) => e.target.value && set(range.from, e.target.value)} />
        </label>
      </div>}
    </div>
  );
}

/** Colored stat tile in the same style as the rest of the site. */
export function Tile({ tone = 'blue', icon, label, value, sub }) {
  return (
    <div className={`widget-card widget-${tone} ops-tile`}>
      <div className="widget-header">
        <span className="widget-label">{label}</span>
        {icon && <div className={`widget-circle-icon icon-${tone}`}>{icon}</div>}
      </div>
      <div className="widget-value">{value}</div>
      {sub && <div className="ops-tile-sub">{sub}</div>}
    </div>
  );
}

const STATUS = {
  pending: { tone: 'gray', label: 'To verify' },
  verified: { tone: 'sky', label: 'Verified' },
  changed: { tone: 'amber', label: 'Changed by rider — re-verify' },
  cancelled: { tone: 'red', label: 'Cancelled' },
};

export function StatusBadge({ status, locked }) {
  const s = STATUS[status] || STATUS.pending;
  return (
    <>
      <Badge tone={s.tone}>{s.label}</Badge>
      {locked && <Badge tone="blue" title="Admin has counted this record"><Lock size={10} /> Counted by Admin</Badge>}
    </>
  );
}

export const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'todo', label: 'To verify' },
  { id: 'delayed', label: 'Delayed' },
  { id: 'awaiting', label: 'Awaiting receipt' },
  { id: 'bagdiff', label: 'Bag difference' },
  { id: 'pickedup', label: 'Picked up' },
  { id: 'completed', label: 'Completed' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'verified', label: 'Verified' },
  { id: 'cancelled', label: 'Cancelled' },
];
export const matchesFilter = (rowOrStatus, filter, keepRowId = null, { showCancelled = false } = {}) => {
  const isObject = rowOrStatus && typeof rowOrStatus === 'object';
  const status = isObject ? rowOrStatus.status : rowOrStatus;
  const isCancelled =
    status === 'cancelled' ||
    (isObject &&
      /cancel/i.test(String(rowOrStatus.orderStatus || rowOrStatus.order?.status || '')));

  if (keepRowId && isObject && rowOrStatus.id === keepRowId) {
    return true;
  }

  // Cancelled filter button: show ONLY cancelled orders
  if (filter === 'cancelled') {
    return isCancelled;
  }

  // Hide cancelled orders unless explicitly toggled ON or viewing 'cancelled'
  if (isCancelled && !showCancelled) {
    return false;
  }

  if (filter === 'all') {
    return true;
  }

  if (filter === 'delayed' || filter === 'overdue') {
    return !isCancelled && !!(isObject && rowOrStatus.isDelayed);
  }

  if (filter === 'ready') {
    const st = String(isObject ? (rowOrStatus.effectiveOrderStatus || rowOrStatus.orderStatus || '') : '').toLowerCase();
    return !isCancelled && st.includes('ready for delivery');
  }

  if (filter === 'in_progress') {
    const st = String(isObject ? (rowOrStatus.effectiveOrderStatus || rowOrStatus.orderStatus || '') : '').toLowerCase();
    return !isCancelled && (
      st.includes('reached laundry') || st.includes('reached store') || st.includes('at_store') ||
      st.includes('washing') || st.includes('drying') || st.includes('ironing') ||
      st.includes('folding') || st.includes('processing') || st.includes('tagging') || st.includes('sorting') ||
      st.includes('picked up')
    );
  }

  if (filter === 'todo') {
    return status === 'pending' || status === 'changed';
  }

  if (filter === 'awaiting') return !!(isObject && rowOrStatus.receiptState === 'pending');
  if (filter === 'bagdiff') return !!(isObject && (rowOrStatus.receiptState === 'short' || rowOrStatus.receiptState === 'extra'));
  if (filter === 'pickedup') return !!(isObject && rowOrStatus.pickedUp);
  if (filter === 'completed' || filter === 'delivered') return !!(isObject && rowOrStatus.isDelivered);

  return status === filter;
};

/** Verify / Edit / Cancel (or Restore) / Delete buttons shared by B2B and B2C rows. */
export function RowActions({ status, locked, busy, onVerify, onEdit, onCancel, onRestore, onDelete, isB2b = false }) {
  if (status === 'cancelled') {
    return (
      <div className="row-actions">
        <button className="btn-ghost" disabled={busy} onClick={onRestore}><RotateCcw size={14} /> Restore</button>
        {onDelete && (
          <button className="btn-ghost btn-ghost-red" disabled={busy} onClick={onDelete}><Trash2 size={14} /> Delete</button>
        )}
      </div>
    );
  }
  return (
    <div className="row-actions">
      {status !== 'verified' && (
        <button className="btn-verify" disabled={busy} onClick={onVerify}>
          {busy ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />} Verify
        </button>
      )}
      <button className="btn-ghost" disabled={busy} onClick={onEdit}><Pencil size={14} /> Edit</button>
      {(!isB2b || status !== 'verified') && (
        <button className="btn-ghost btn-ghost-red" disabled={busy} onClick={onCancel}><Ban size={14} /> Cancel</button>
      )}
      {onDelete && (
        <button className="btn-ghost btn-ghost-red" disabled={busy} onClick={onDelete}><Trash2 size={14} /> Delete</button>
      )}
    </div>
  );
}

/** Multi-step confirmation modal for permanent deletions and high-impact actions. */
export function ConfirmDeleteSheet({
  title,
  message,
  consequences = [],
  confirmLabel = 'Delete permanently',
  requireKeyword = 'DELETE',
  requireReason = false,
  defaultReason = '',
  onConfirm,
  onClose,
}) {
  const [step, setStep] = useState(1);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState(defaultReason || '');
  const [typedKeyword, setTypedKeyword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const keyword = String(requireKeyword || '').trim().toUpperCase();
  const needsStep2 = Boolean(keyword || requireReason);
  const keywordOk = !keyword || typedKeyword.trim().toUpperCase() === keyword;
  const reasonOk = !requireReason || reason.trim().length > 0;
  const bullets = consequences.length > 0
    ? consequences
    : message
      ? [message]
      : ['This record will be permanently deleted from Firebase.', 'This action cannot be undone.'];

  const handleConfirm = async () => {
    if (!acknowledged) return;
    if (!reasonOk) { setError('Please enter a brief reason.'); return; }
    if (!keywordOk) { setError(`Type "${keyword}" to confirm.`); return; }
    setSaving(true);
    setError('');
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(err?.message || 'Action failed.');
      setSaving(false);
    }
  };

  return (
    <Sheet title={`${title} (Step ${step} of ${needsStep2 ? 2 : 1})`} onClose={onClose}>
      <div style={{ padding: '6px 0 12px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {step === 1 ? (
          <>
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 12, padding: 12, color: '#7f1d1d', fontSize: 13 }}>
              <div style={{ fontWeight: 800, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 6 }}>
                What will happen:
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {bullets.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: 10, fontSize: 13, fontWeight: 600, color: '#0f172a', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                style={{ marginTop: 2, accentColor: '#2563eb' }}
              />
              <span>I understand these consequences and want to proceed.</span>
            </label>
            {error && <div className="form-error">{error}</div>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-ghost" disabled={saving} onClick={onClose} style={{ flex: 1 }}>
                Cancel
              </button>
              {needsStep2 ? (
                <button
                  type="button"
                  className="btn-danger"
                  disabled={!acknowledged}
                  onClick={() => { setError(''); setStep(2); }}
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  Continue (1/2)
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-danger"
                  disabled={!acknowledged || saving}
                  onClick={handleConfirm}
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  {saving ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />} {confirmLabel}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {requireReason && (
              <div className="form-row" style={{ marginBottom: 0 }}>
                <label className="form-label">Audit Reason *</label>
                <input
                  className="form-input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Enter brief reason for audit log"
                  disabled={saving}
                />
              </div>
            )}
            {keyword && (
              <div className="form-row" style={{ marginBottom: 0 }}>
                <label className="form-label">
                  Type <strong style={{ color: '#b91c1c', fontFamily: 'monospace' }}>{keyword}</strong> to permanently confirm
                </label>
                <input
                  className="form-input"
                  autoFocus
                  value={typedKeyword}
                  onChange={(e) => setTypedKeyword(e.target.value)}
                  placeholder={keyword}
                  disabled={saving}
                  style={{ fontFamily: 'monospace', fontWeight: 800, textTransform: 'uppercase' }}
                />
              </div>
            )}
            {error && <div className="form-error">{error}</div>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-ghost" disabled={saving} onClick={() => { setError(''); setStep(1); }}>
                Back
              </button>
              <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={saving || !reasonOk || !keywordOk}
                onClick={handleConfirm}
                style={{ flex: 1, justifyContent: 'center' }}
              >
                {saving ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />} {confirmLabel} (2/2)
              </button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Asks for the reason before a cancel. */
export function ReasonSheet({ title, confirmLabel, onConfirm, onClose }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!reason.trim()) { setError('Write a short reason.'); return; }
    setSaving(true);
    try { await onConfirm(reason.trim()); onClose(); } catch (err) { setError(err.message); setSaving(false); }
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-row">
          <label className="form-label">Reason</label>
          <input className="form-input" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Duplicate entry, customer cancelled" />
        </div>
        {error && <div className="form-error">{error}</div>}
        <button className="btn-danger" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} {confirmLabel}
        </button>
      </form>
    </Sheet>
  );
}

const ACTION_LABEL = {
  create: 'Created',
  verify: 'Verified',
  edit: 'Corrected',
  cancel: 'Cancelled',
  restore: 'Restored',
  update_payment: 'Payment updated',
  order_edited: 'Order edited',
  order_created: 'Order created',
  workbench_edit: 'Order edited',
  assign_rider: 'Rider assigned',
  unassign_rider: 'Rider unassigned',
  status_change: 'Status changed',
  reschedule: 'Rescheduled',
  cancel_order: 'Cancelled',
  edit_details: 'Details edited',
  channel_change: 'Channel changed',
};

const PORTAL_CHIP = {
  manager_dashboard: 'Manager Web',
  manager_site: 'Manager Web',
  manager: 'Manager Web',
  store_app: 'Store App',
  admin_portal: 'Admin Portal',
  b2b: 'Admin Portal',
  rider_app: 'Rider App',
  user_app: 'User App',
  website: 'Website',
  system: 'System',
  server: 'System',
  billing_fix: 'System',
};

function parseHistMs(v) {
  if (!v) return 0;
  if (typeof v === 'number') return v;
  if (typeof v?.toMillis === 'function') return v.toMillis();
  if (typeof v?.toDate === 'function') return v.toDate().getTime();
  if (typeof v === 'object' && Number.isFinite(v.seconds)) return v.seconds * 1000;
  const p = Date.parse(String(v));
  return Number.isNaN(p) ? 0 : p;
}

export function HistoryList({ history, orderId = '' }) {
  const [open, setOpen] = useState(false);
  const [editLogs, setEditLogs] = useState([]);

  useEffect(() => {
    const oid = String(orderId || '').trim();
    if (!oid) {
      setEditLogs([]);
      return undefined;
    }
    const unsub = onSnapshot(
      query(collection(db, 'order_edit_logs'), where('orderId', '==', oid), limit(50)),
      (snap) => setEditLogs(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {},
    );
    return () => unsub();
  }, [orderId]);

  const merged = React.useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const d of editLogs) {
      const eid = String(d.editId || d.id || '').trim();
      if (eid) seen.add(eid);
      out.push({
        key: `log_${d.id}`,
        atMs: parseHistMs(d.atMs || d.at),
        at: parseHistMs(d.atMs || d.at),
        action: d.action || 'order_edited',
        by: d.byName || d.by || 'system',
        portal: PORTAL_CHIP[String(d.via || '').toLowerCase()] || d.via || '',
        reason: d.reason || d.summary || '',
        changes: Array.isArray(d.changes) ? d.changes : [],
      });
    }
    for (let i = 0; i < (history || []).length; i++) {
      const h = history[i];
      if (!h) continue;
      const eid = String(h.editId || '').trim();
      if (eid && seen.has(eid)) continue;
      out.push({
        key: `ver_${i}`,
        atMs: parseHistMs(h.at),
        at: parseHistMs(h.at),
        action: h.action || 'update',
        by: h.by || '',
        portal: PORTAL_CHIP[String(h.portal || '').toLowerCase()] || h.portal || '',
        reason: h.reason || '',
        changes: Array.isArray(h.changes) ? h.changes : [],
      });
    }
    return out.sort((a, b) => b.atMs - a.atMs);
  }, [editLogs, history]);

  if (!merged.length) return null;
  return (
    <div className="history">
      <button className="history-toggle" onClick={() => setOpen(!open)}>
        <History size={12} /> {open ? 'Hide' : 'Show'} history ({merged.length})
      </button>
      {open && (
        <ul className="history-list">
          {merged.map((h) => (
            <li key={h.key}>
              <strong>{ACTION_LABEL[h.action] || String(h.action).replace(/_/g, ' ')}</strong>
              {h.portal && <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' }}>{h.portal}</span>}
              {' · '}{h.at ? new Date(h.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'}
              {h.by && ` · ${String(h.by).split('@')[0]}`}
              {h.reason && <div className="history-reason">“{h.reason}”</div>}
              {h.changes?.map((c, j) => (
                <div key={j} className="history-change">
                  {c.label || c.field}: {c.from === null || c.from === undefined || c.from === '' ? '—' : (typeof c.from === 'object' ? JSON.stringify(c.from) : String(c.from))} → {c.to === null || c.to === undefined || c.to === '' ? '—' : (typeof c.to === 'object' ? JSON.stringify(c.to) : String(c.to))}
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
