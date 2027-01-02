import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { classifyPipelineStage, isActivePriorityOrder } from '../../lib/orders';
import { useOverlayEscape } from '../../lib/overlayStack';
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
const FMT_DAY_SAME_YEAR = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const FMT_DAY_WITH_YEAR = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const FMT_DAY_CACHE = new Map();
const FMT_DAY_CACHE_MAX = 512;

export const fmtDay = (day) => {
  if (!day) return '—';
  try {
    const raw = String(day).trim();
    const curYear = Number(new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 4));
    const cacheKey = `${curYear}|${raw}`;
    const hit = FMT_DAY_CACHE.get(cacheKey);
    if (hit !== undefined) return hit;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw)
      ? new Date(`${raw}T12:00:00+05:30`)
      : new Date(`${raw}T00:00:00`);
    if (isNaN(d.getTime())) return String(day);
    const dYear = Number(new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 4));
    const res = (dYear === curYear ? FMT_DAY_SAME_YEAR : FMT_DAY_WITH_YEAR).format(d);
    if (FMT_DAY_CACHE.size >= FMT_DAY_CACHE_MAX) {
      FMT_DAY_CACHE.delete(FMT_DAY_CACHE.keys().next().value);
    }
    FMT_DAY_CACHE.set(cacheKey, res);
    return res;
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
        padding: '44px 20px',
        marginTop: 12,
        borderStyle: 'dashed',
        borderColor: 'var(--ck-border-strong)',
        background: 'var(--ck-surface)',
        boxShadow: 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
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
  useOverlayEscape(!preventBackdropClose, () => onClose?.());

  const modal = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9650,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        aria-hidden="true"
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
          position: 'absolute',
          inset: 0,
          zIndex: 0,
          background: 'var(--ck-backdrop)',
          backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : 'Dialog'}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          zIndex: 2,
          background: 'var(--ck-surface)',
          color: 'var(--ck-text)',
          border: '1px solid var(--ck-border-strong)',
          borderRadius: 16,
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
            padding: '14px 18px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-surface)',
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)', letterSpacing: '-0.015em' }}>
            {title}
          </div>
          <button
            type="button"
            className="ck-icon-btn"
            onClick={onClose}
            aria-label="Close modal"
            style={{ width: 28, height: 28, borderRadius: 7 }}
          >
            <X size={15} />
          </button>
        </div>
        <div
          style={{
            padding: '18px 20px 20px',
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

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : null;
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
        padding: '8px 12px',
        marginBottom: 14,
        borderRadius: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 3,
          overflowX: 'auto',
          flexWrap: 'nowrap',
          maxWidth: '100%',
          scrollbarWidth: 'none',
          padding: 2,
          borderRadius: 9,
          background: 'var(--ck-surface-2)',
          border: '1px solid var(--ck-border)',
        }}
      >
        {PRESETS.map((p) => {
          const isActive = active?.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              style={{
                border: `1px solid ${isActive ? 'var(--ck-border-strong)' : 'transparent'}`,
                background: isActive ? 'var(--ck-surface)' : 'transparent',
                color: isActive ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                borderRadius: 7,
                padding: '5px 10px',
                fontSize: 12,
                fontWeight: isActive ? 600 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
                fontFamily: 'var(--ck-font)',
                boxShadow: isActive ? 'var(--ck-sheen)' : 'none',
                transition: 'background 130ms var(--ck-ease), color 130ms var(--ck-ease), border-color 130ms var(--ck-ease)',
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
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 500,
              color: 'var(--ck-text-muted)',
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
              borderRadius: 8,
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
                padding: '1px 0',
              }}
            />
          </label>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              fontWeight: 500,
              color: 'var(--ck-text-muted)',
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
              borderRadius: 8,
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
                padding: '1px 0',
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}

const TILE_DOT_MAP = {
  blue: 'ck-dot-blue',
  sky: 'ck-dot-blue',
  purple: 'ck-dot-violet',
  violet: 'ck-dot-violet',
  amber: 'ck-dot-amber',
  red: 'ck-dot-rose',
  rose: 'ck-dot-rose',
  ok: 'ck-dot-ok',
  emerald: 'ck-dot-ok',
  gray: 'ck-dot-neutral',
  neutral: 'ck-dot-neutral',
};

/** Utilitarian stat tile aligned with graphite-carbon / crisp light tokens. */
export function Tile({ tone = 'blue', icon, label, value, sub }) {
  const dotClass = TILE_DOT_MAP[tone] || 'ck-dot-blue';
  return (
    <div
      className="ck-bento"
      style={{
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        minWidth: 0,
        borderRadius: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 10.5,
            fontWeight: 600,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            color: 'var(--ck-text-dim)',
            minWidth: 0,
          }}
        >
          <span className={`ck-dot ${dotClass}`} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        </span>
        {icon && (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ck-text-muted)',
              flexShrink: 0,
            }}
          >
            {icon}
          </span>
        )}
      </div>
      <div
        className="tabular"
        style={{
          fontSize: 25,
          fontWeight: 700,
          lineHeight: 1.12,
          letterSpacing: '-0.025em',
          color: 'var(--ck-text)',
        }}
      >
        {value}
      </div>
      {sub && (
        <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ck-text-muted)', lineHeight: 1.35 }}>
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

  if (filter === 'priority') {
    return !isCancelled && isObject && isActivePriorityOrder(rowOrStatus);
  }

  if (filter === 'delayed' || filter === 'overdue') {
    return !isCancelled && !!(isObject && rowOrStatus.isDelayed);
  }

  if (filter === 'picked_only') {
    return !isCancelled && isObject && classifyPipelineStage(rowOrStatus) === 'picked_up';
  }

  if (filter === 'at_store') {
    return !isCancelled && isObject && classifyPipelineStage(rowOrStatus) === 'at_store';
  }

  if (filter === 'out_for_delivery') {
    return !isCancelled && isObject && classifyPipelineStage(rowOrStatus) === 'out_for_delivery';
  }

  if (filter === 'ready') {
    return !isCancelled && isObject && (classifyPipelineStage(rowOrStatus) === 'ready' || Boolean(rowOrStatus.isPartReady));
  }

  if (filter === 'part_paid') {
    return !isCancelled && isObject && Boolean(rowOrStatus.amountDue > 0 && (rowOrStatus.isPartPaid || rowOrStatus.amountPaid > 0));
  }

  if (filter === 'part_delivered') {
    return !isCancelled && isObject && Boolean(rowOrStatus.hadPartialDeliveries || rowOrStatus.order?.partialDeliveries?.length > 0);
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
export function RowActions({ status, locked, busy, isViewer = false, onVerify, onEdit, onCancel, onRestore, onDelete, isB2b = false }) {
  if (isViewer || locked) return null;
  if (status === 'cancelled') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
        {onRestore && (
          <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 12, borderRadius: 8 }} disabled={busy} onClick={onRestore}>
            <RotateCcw size={12.5} /> Restore
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            className="ck-btn-ghost"
            style={{ padding: '5px 9px', fontSize: 12, borderRadius: 8, color: 'var(--ck-danger)' }}
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 size={12.5} /> Delete
          </button>
        )}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
      {status !== 'verified' && onVerify && (
        <button type="button" className="ck-btn-primary" style={{ padding: '5px 10px', fontSize: 12, borderRadius: 8, boxShadow: 'none' }} disabled={busy} onClick={onVerify}>
          {busy ? <Loader2 size={12.5} className="spin" /> : <CheckCircle2 size={12.5} />} Verify
        </button>
      )}
      {onEdit && (
        <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 12, borderRadius: 8 }} disabled={busy} onClick={onEdit}>
          <Pencil size={12.5} /> Edit
        </button>
      )}
      {onCancel && (!isB2b || status !== 'verified') && (
        <button
          type="button"
          className="ck-btn-ghost"
          style={{ padding: '5px 9px', fontSize: 12, borderRadius: 8, color: 'var(--ck-danger)' }}
          disabled={busy}
          onClick={onCancel}
        >
          <Ban size={12.5} /> Cancel
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          className="ck-btn-ghost"
          style={{ padding: '5px 9px', fontSize: 12, borderRadius: 8, color: 'var(--ck-danger)' }}
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 size={12.5} /> Delete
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
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-danger-border)',
                borderRadius: 10,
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
                  fontSize: 10.5,
                  textTransform: 'uppercase',
                  letterSpacing: '0.055em',
                  marginBottom: 8,
                }}
              >
                <AlertTriangle size={13.5} /> What will happen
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
                padding: '10px 12px',
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border-strong)',
                borderRadius: 9,
                fontSize: 12.5,
                fontWeight: 500,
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
                  borderRadius: 9,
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
                  style={{ flex: 1, boxShadow: 'none' }}
                >
                  Continue (1/2)
                </button>
              ) : (
                <button
                  type="button"
                  className="ck-btn-danger"
                  disabled={!acknowledged || saving}
                  onClick={handleConfirm}
                  style={{ flex: 1, boxShadow: 'none' }}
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
                <label style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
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
                <label style={{ fontSize: 12, fontWeight: 500, color: 'var(--ck-text-dim)' }}>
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
                  borderRadius: 9,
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
                style={{ flex: 1, boxShadow: 'none' }}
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
          <label style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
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
              borderRadius: 9,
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
          <button className="ck-btn-danger" type="submit" disabled={saving} style={{ flex: 1, boxShadow: 'none' }}>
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
    if (!open || !oid) {
      if (!oid) setEditLogs([]);
      return undefined;
    }
    const unsub = onSnapshot(
      query(collection(db, 'order_edit_logs'), where('orderId', '==', oid), limit(50)),
      (snap) => setEditLogs(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {},
    );
    return () => unsub();
  }, [orderId, open]);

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
        <History size={12.5} /> {open ? 'Hide' : 'Show'} history ({merged.length})
      </button>
      {open && (
        <ul
          style={{
            listStyle: 'none',
            padding: '10px 12px',
            margin: '6px 0 0',
            borderRadius: 10,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            color: 'var(--ck-text-dim)',
          }}
        >
          {merged.map((h, i, arr) => (
            <li
              key={h.key}
              style={{
                paddingBottom: i === arr.length - 1 ? 0 : 8,
                borderBottom: i === arr.length - 1 ? 'none' : '1px solid var(--ck-border)',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                <strong style={{ color: 'var(--ck-text)' }}>{ACTION_LABEL[h.action] || String(h.action).replace(/_/g, ' ')}</strong>
                {h.portal && (
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 5, background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: '1px solid var(--ck-accent-border)' }}>
                    {h.portal}
                  </span>
                )}
                <span>·</span>
                <span className="tabular">
                  {h.at ? new Date(h.at).toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  }) : '—'}
                </span>
                {h.by && (
                  <>
                    <span>·</span>
                    <span style={{ color: 'var(--ck-text-muted)' }}>{String(h.by).split('@')[0]}</span>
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
