import React, { useRef, useState } from 'react';
import {
  X,
  CheckCircle2,
  Pencil,
  Ban,
  RotateCcw,
  Loader2,
  History,
  Lock,
  Trash2,
  AlertTriangle,
} from 'lucide-react';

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

const BADGE_CLASS_MAP = {
  blue: 'ck-pill-blue',
  sky: 'ck-pill-sky',
  ok: 'ck-pill-ok',
  emerald: 'ck-pill-ok',
  green: 'ck-pill-ok',
  amber: 'ck-pill-warn',
  warn: 'ck-pill-warn',
  red: 'ck-pill-danger',
  danger: 'ck-pill-danger',
  rose: 'ck-pill-danger',
  purple: 'ck-pill-violet',
  violet: 'ck-pill-violet',
  rewash: 'ck-pill-violet',
  'rewash-outline': 'ck-pill-violet',
  gray: 'ck-pill-neutral',
  neutral: 'ck-pill-neutral',
  slate: 'ck-pill-neutral',
};

export function Badge({ tone = 'gray', children, title }) {
  const pillClass = BADGE_CLASS_MAP[tone] || 'ck-pill-neutral';
  return (
    <span className={`ck-pill ck-pill-xs ${pillClass}`} title={title}>
      {children}
    </span>
  );
}

export function EmptyState({ title, sub }) {
  return (
    <div
      className="ck-bento"
      style={{
        textAlign: 'center',
        padding: '48px 20px',
        marginTop: 14,
        borderStyle: 'dashed',
        borderColor: 'var(--ck-border-strong)',
        background: 'var(--ck-surface)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
        {title}
      </div>
      {sub && (
        <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', maxWidth: 420, lineHeight: 1.45 }}>
          {sub}
        </div>
      )}
    </div>
  );
}

export function Sheet({ title, onClose, preventBackdropClose = false, children }) {
  const startedOnBackdropRef = useRef(false);
  return (
    <div
      onMouseDown={(e) => {
        startedOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = startedOnBackdropRef.current;
        startedOnBackdropRef.current = false;
        if (preventBackdropClose) return;
        if (startedOnBackdrop && e.target === e.currentTarget) onClose?.();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9600,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : 'Dialog'}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--ck-surface)',
          color: 'var(--ck-text)',
          border: '1px solid var(--ck-border-strong)',
          borderRadius: 18,
          width: '100%',
          maxWidth: 600,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
          fontFamily: 'var(--ck-font)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '15px 18px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-surface-2)',
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
            {title}
          </div>
          <button
            type="button"
            className="ck-icon-btn"
            onClick={onClose}
            aria-label="Close modal"
            style={{ width: 30, height: 30 }}
          >
            <X size={16} />
          </button>
        </div>
        <div
          style={{
            padding: '18px 20px 22px',
            overflowY: 'auto',
            color: 'var(--ck-text)',
            background: 'var(--ck-surface)',
          }}
        >
          {children}
        </div>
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
  const matching = PRESETS.filter((p) => {
    const r = p.range();
    return r.from === range.from && r.to === range.to;
  });
  const active = matching.find((p) => p.id === pickedId) || matching[0];
  const set = (from, to) => {
    setPickedId(null);
    onChange(from <= to ? { from, to } : { from: to, to: from });
  };
  return (
    <div
      className="ck-bento"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 10,
        flexWrap: 'wrap',
        padding: '10px 14px',
        marginBottom: 16,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          overflowX: 'auto',
          flexWrap: 'nowrap',
          maxWidth: '100%',
          scrollbarWidth: 'none',
          paddingBottom: 1,
        }}
      >
        {PRESETS.map((p) => {
          const isActive = active?.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              className={isActive ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{
                borderRadius: 999,
                padding: '6px 12px',
                fontSize: 12,
                flexShrink: 0,
              }}
              onClick={() => {
                setPickedId(p.id);
                onChange(p.range());
              }}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      {!hideDates && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--ck-text-dim)',
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border-strong)',
              borderRadius: 10,
              padding: '4px 9px',
            }}
          >
            <span>From</span>
            <input
              type="date"
              value={range.from}
              onChange={(e) => e.target.value && set(e.target.value, range.to)}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--ck-text)',
                fontSize: 12,
                fontWeight: 600,
                fontFamily: 'var(--ck-font)',
                outline: 'none',
                padding: '2px 0',
              }}
            />
          </label>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--ck-text-dim)',
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border-strong)',
              borderRadius: 10,
              padding: '4px 9px',
            }}
          >
            <span>To</span>
            <input
              type="date"
              value={range.to}
              onChange={(e) => e.target.value && set(range.from, e.target.value)}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--ck-text)',
                fontSize: 12,
                fontWeight: 600,
                fontFamily: 'var(--ck-font)',
                outline: 'none',
                padding: '2px 0',
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}

const TILE_TONE_STYLES = {
  blue: {
    rail: 'ck-urgency-rail-blue',
    iconBg: 'var(--ck-accent-soft)',
    iconBorder: 'var(--ck-accent-border)',
    iconColor: 'var(--ck-accent-2)',
  },
  sky: {
    rail: 'ck-urgency-rail-sky',
    iconBg: 'var(--ck-accent-soft)',
    iconBorder: 'var(--ck-accent-border)',
    iconColor: 'var(--ck-accent-2)',
  },
  purple: {
    rail: 'ck-urgency-rail-violet',
    iconBg: 'var(--ck-violet-soft)',
    iconBorder: 'var(--ck-violet-border)',
    iconColor: 'var(--ck-violet)',
  },
  violet: {
    rail: 'ck-urgency-rail-violet',
    iconBg: 'var(--ck-violet-soft)',
    iconBorder: 'var(--ck-violet-border)',
    iconColor: 'var(--ck-violet)',
  },
  amber: {
    rail: 'ck-urgency-rail-amber',
    iconBg: 'var(--ck-warn-soft)',
    iconBorder: 'var(--ck-warn-border)',
    iconColor: 'var(--ck-warn)',
  },
  red: {
    rail: 'ck-urgency-rail-rose',
    iconBg: 'var(--ck-danger-soft)',
    iconBorder: 'var(--ck-danger-border)',
    iconColor: 'var(--ck-danger)',
  },
  rose: {
    rail: 'ck-urgency-rail-rose',
    iconBg: 'var(--ck-danger-soft)',
    iconBorder: 'var(--ck-danger-border)',
    iconColor: 'var(--ck-danger)',
  },
  ok: {
    rail: 'ck-urgency-rail-emerald',
    iconBg: 'var(--ck-ok-soft)',
    iconBorder: 'var(--ck-ok-border)',
    iconColor: 'var(--ck-ok)',
  },
  emerald: {
    rail: 'ck-urgency-rail-emerald',
    iconBg: 'var(--ck-ok-soft)',
    iconBorder: 'var(--ck-ok-border)',
    iconColor: 'var(--ck-ok)',
  },
};

/** Sculpted stat tile aligned with cockpit dark/light tokens. */
export function Tile({ tone = 'blue', icon, label, value, sub }) {
  const s = TILE_TONE_STYLES[tone] || TILE_TONE_STYLES.blue;
  return (
    <div
      className={`ck-bento ${s.rail}`}
      style={{
        padding: '15px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.045em',
            color: 'var(--ck-text-dim)',
          }}
        >
          {label}
        </span>
        {icon && (
          <div
            style={{
              width: 30,
              height: 30,
              borderRadius: 9,
              display: 'grid',
              placeItems: 'center',
              background: s.iconBg,
              border: `1px solid ${s.iconBorder}`,
              color: s.iconColor,
              flexShrink: 0,
            }}
          >
            {icon}
          </div>
        )}
      </div>
      <div
        className="tabular"
        style={{
          fontSize: 26,
          fontWeight: 700,
          lineHeight: 1.1,
          letterSpacing: '-0.025em',
          color: 'var(--ck-text)',
        }}
      >
        {value}
      </div>
      {sub && (
        <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
          {sub}
        </div>
      )}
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
      {locked && (
        <Badge tone="blue" title="Admin has counted this record">
          <Lock size={10} /> Counted by Admin
        </Badge>
      )}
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
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <button type="button" className="ck-btn-secondary" style={{ padding: '6px 10px', fontSize: 12 }} disabled={busy} onClick={onRestore}>
          <RotateCcw size={13} /> Restore
        </button>
        {onDelete && (
          <button
            type="button"
            className="ck-btn-ghost"
            style={{ padding: '6px 10px', fontSize: 12, color: 'var(--ck-danger)' }}
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 size={13} /> Delete
          </button>
        )}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      {status !== 'verified' && (
        <button type="button" className="ck-btn-primary" style={{ padding: '6px 10px', fontSize: 12 }} disabled={busy} onClick={onVerify}>
          {busy ? <Loader2 size={13} className="spin" /> : <CheckCircle2 size={13} />} Verify
        </button>
      )}
      <button type="button" className="ck-btn-secondary" style={{ padding: '6px 10px', fontSize: 12 }} disabled={busy} onClick={onEdit}>
        <Pencil size={13} /> Edit
      </button>
      {(!isB2b || status !== 'verified') && (
        <button
          type="button"
          className="ck-btn-ghost"
          style={{ padding: '6px 10px', fontSize: 12, color: 'var(--ck-danger)' }}
          disabled={busy}
          onClick={onCancel}
        >
          <Ban size={13} /> Cancel
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          className="ck-btn-ghost"
          style={{ padding: '6px 10px', fontSize: 12, color: 'var(--ck-danger)' }}
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 size={13} /> Delete
        </button>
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {step === 1 ? (
          <>
            <div
              style={{
                background: 'var(--ck-danger-soft)',
                border: '1px solid var(--ck-danger-border)',
                borderRadius: 12,
                padding: '12px 14px',
                color: 'var(--ck-danger)',
                fontSize: 13,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontWeight: 700,
                  fontSize: 11,
                  textTransform: 'uppercase',
                  letterSpacing: '0.055em',
                  marginBottom: 8,
                }}
              >
                <AlertTriangle size={14} /> What will happen
              </div>
              <ul
                style={{
                  margin: 0,
                  paddingLeft: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  color: 'var(--ck-text)',
                  fontSize: 12.5,
                  lineHeight: 1.45,
                }}
              >
                {bullets.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 9,
                padding: '11px 13px',
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border-strong)',
                borderRadius: 10,
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--ck-text)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                style={{ marginTop: 2, accentColor: 'var(--ck-accent)' }}
              />
              <span>I understand these consequences and want to proceed.</span>
            </label>
            {error && (
              <div
                role="alert"
                style={{
                  padding: '9px 11px',
                  borderRadius: 10,
                  background: 'var(--ck-danger-soft)',
                  border: '1px solid var(--ck-danger-border)',
                  color: 'var(--ck-danger)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose} style={{ flex: 1 }}>
                Cancel
              </button>
              {needsStep2 ? (
                <button
                  type="button"
                  className="ck-btn-danger"
                  disabled={!acknowledged}
                  onClick={() => { setError(''); setStep(2); }}
                  style={{ flex: 1 }}
                >
                  Continue (1/2)
                </button>
              ) : (
                <button
                  type="button"
                  className="ck-btn-danger"
                  disabled={!acknowledged || saving}
                  onClick={handleConfirm}
                  style={{ flex: 1 }}
                >
                  {saving ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />} {confirmLabel}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {requireReason && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
                  Audit Reason *
                </label>
                <input
                  className="ck-input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Enter brief reason for audit log"
                  disabled={saving}
                />
              </div>
            )}
            {keyword && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                  Type{' '}
                  <strong style={{ color: 'var(--ck-danger)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                    {keyword}
                  </strong>{' '}
                  to permanently confirm
                </label>
                <input
                  className="ck-input"
                  autoFocus
                  value={typedKeyword}
                  onChange={(e) => setTypedKeyword(e.target.value)}
                  placeholder={keyword}
                  disabled={saving}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 700, textTransform: 'uppercase' }}
                />
              </div>
            )}
            {error && (
              <div
                role="alert"
                style={{
                  padding: '9px 11px',
                  borderRadius: 10,
                  background: 'var(--ck-danger-soft)',
                  border: '1px solid var(--ck-danger-border)',
                  color: 'var(--ck-danger)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="ck-btn-ghost" disabled={saving} onClick={() => { setError(''); setStep(1); }}>
                Back
              </button>
              <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="ck-btn-danger"
                disabled={saving || !reasonOk || !keywordOk}
                onClick={handleConfirm}
                style={{ flex: 1 }}
              >
                {saving ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />} {confirmLabel} (2/2)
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
    setError('');
    try { await onConfirm(reason.trim()); onClose(); } catch (err) { setError(err?.message || 'Action failed.'); setSaving(false); }
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
            Reason
          </label>
          <input
            className="ck-input"
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Duplicate entry, customer cancelled"
          />
        </div>
        {error && (
          <div
            role="alert"
            style={{
              padding: '9px 11px',
              borderRadius: 10,
              background: 'var(--ck-danger-soft)',
              border: '1px solid var(--ck-danger-border)',
              color: 'var(--ck-danger)',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button className="ck-btn-danger" type="submit" disabled={saving} style={{ flex: 1 }}>
            {saving ? <Loader2 size={14} className="spin" /> : null} {confirmLabel}
          </button>
        </div>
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
};

export function HistoryList({ history }) {
  const [open, setOpen] = useState(false);
  if (!history?.length) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{
          background: 'transparent',
          border: 'none',
          padding: '4px 0',
          color: 'var(--ck-accent-2)',
          fontSize: 12,
          fontWeight: 600,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          fontFamily: 'var(--ck-font)',
        }}
      >
        <History size={12.5} /> {open ? 'Hide' : 'Show'} history ({history.length})
      </button>
      {open && (
        <ul
          style={{
            listStyle: 'none',
            padding: '10px 12px',
            margin: '6px 0 0',
            borderRadius: 12,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            color: 'var(--ck-text-dim)',
          }}
        >
          {[...history].reverse().map((h, i, arr) => (
            <li
              key={i}
              style={{
                paddingBottom: i === arr.length - 1 ? 0 : 8,
                borderBottom: i === arr.length - 1 ? 'none' : '1px solid var(--ck-border)',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                <strong style={{ color: 'var(--ck-text)' }}>{ACTION_LABEL[h.action] || h.action}</strong>
                <span>·</span>
                <span className="tabular">
                  {new Date(h.at).toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </span>
                {h.by && (
                  <>
                    <span>·</span>
                    <span style={{ color: 'var(--ck-text-muted)' }}>{h.by.split('@')[0]}</span>
                  </>
                )}
              </div>
              {h.reason && (
                <div style={{ marginTop: 3, fontStyle: 'italic', color: 'var(--ck-text-dim)' }}>
                  “{h.reason}”
                </div>
              )}
              {h.changes?.map((c, j) => (
                <div
                  key={j}
                  className="tabular"
                  style={{ marginTop: 2, fontSize: 11.5, color: 'var(--ck-warn)', fontWeight: 500 }}
                >
                  {c.field}: {c.from} → {c.to}
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
