import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, CreditCard, ShieldCheck, Sparkles, Wallet, X } from 'lucide-react';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  DELIVERY_PAYMENT_OUTCOMES,
  STILL_DUE_REASON_PRESETS,
  validateManualDeliveryPaymentChoice,
} from '../../lib/manualDeliveryPayment';

const OUTCOME_ICONS = {
  upi: CreditCard,
  online: CheckCircle2,
  wallet: Wallet,
  plan_covered: Sparkles,
  employee_benefit: ShieldCheck,
  still_due: AlertTriangle,
};

/**
 * Mandatory confirmation gate shown whenever staff manually mark an unpaid order
 * as delivered (Floor & Bags rack release, StatusSheet, Delays, Walk-ins, Riders).
 */
export default function ManualDeliveryPaymentModal({
  open = false,
  orderLabel = '',
  customerName = '',
  dueState = null,
  defaultOutcome = '',
  submitting = false,
  title = '',
  description = '',
  confirmLabel = 'Confirm & Mark Delivered',
  onClose,
  onConfirm,
}) {
  const [outcome, setOutcome] = useState(defaultOutcome || '');
  const [dueReason, setDueReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setOutcome(defaultOutcome || '');
    setDueReason('');
    setNote('');
    setError('');
  }, [open, orderLabel, defaultOutcome]);

  useOverlayEscape(Boolean(open && !submitting), () => onClose?.());

  if (!open || typeof document === 'undefined') return null;

  const due = Math.round(Number(dueState?.due || 0));
  const total = Math.round(Number(dueState?.total || due));
  const paid = Math.round(Number(dueState?.paid || 0));

  const handleSubmit = (e) => {
    e?.preventDefault?.();
    const check = validateManualDeliveryPaymentChoice({ outcome, dueReason, note }, dueState);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError('');
    onConfirm?.({ outcome, dueReason: dueReason.trim(), note: note.trim() });
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title || `Confirm payment for ${orderLabel}`}
      onClick={() => !submitting && onClose?.()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9950,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(100%, 490px)',
          maxHeight: '92dvh',
          overflowY: 'auto',
          borderRadius: 16,
          background: 'var(--ck-surface)',
          border: '1px solid var(--ck-border-strong)',
          boxShadow: 'var(--ck-shadow-lg)',
          padding: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 13,
          color: 'var(--ck-text)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
              <AlertTriangle size={17} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />
              <span>{title || `Payment still due on ${orderLabel}`}</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', lineHeight: 1.4 }}>
              {description || `Confirm how payment of ₹${due.toLocaleString('en-IN')} was handled before marking ${customerName || 'this order'} delivered.`}
            </div>
          </div>
          <button
            type="button"
            className="ck-icon-btn"
            disabled={submitting}
            onClick={() => onClose?.()}
            aria-label="Close payment confirmation"
          >
            <X size={15} />
          </button>
        </div>

        <div
          className="tabular"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 11,
            border: '1px solid var(--ck-warn-border)',
            background: 'var(--ck-warn-soft)',
            fontSize: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Bill Total</div>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--ck-text)' }}>₹{total.toLocaleString('en-IN')}</div>
          </div>
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Paid So Far</div>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--ck-text)' }}>₹{paid.toLocaleString('en-IN')}</div>
          </div>
          <div>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-warn)' }}>Unpaid Due</div>
            <div style={{ fontWeight: 800, fontSize: 14.5, color: 'var(--ck-warn)' }}>₹{due.toLocaleString('en-IN')}</div>
          </div>
        </div>

        {dueState?.isSubOrPass && (
          <div
            style={{
              fontSize: 11.5,
              padding: '8px 10px',
              borderRadius: 9,
              border: '1px solid var(--ck-violet-border)',
              background: 'var(--ck-violet-soft)',
              color: 'var(--ck-text)',
              lineHeight: 1.4,
            }}
          >
            This customer or order is linked to a <strong>Subscription / Andes Pass</strong>. Check whether the remaining ₹{due.toLocaleString('en-IN')} is for uncovered items, delivery fee, or plan coverage before collecting.
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
            How was payment handled?
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 7 }}>
            {DELIVERY_PAYMENT_OUTCOMES.map((opt) => {
              const Icon = OUTCOME_ICONS[opt.id] || CreditCard;
              const selected = outcome === opt.id;
              const accent = opt.tone === 'warn'
                ? 'var(--ck-warn)'
                : opt.tone === 'violet'
                  ? 'var(--ck-violet)'
                  : opt.tone === 'blue'
                    ? 'var(--ck-accent-2)'
                    : 'var(--ck-ok)';
              const soft = opt.tone === 'warn'
                ? 'var(--ck-warn-soft)'
                : opt.tone === 'violet'
                  ? 'var(--ck-violet-soft)'
                  : opt.tone === 'blue'
                    ? 'var(--ck-accent-soft)'
                    : 'var(--ck-ok-soft)';
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => { setOutcome(opt.id); setError(''); }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '9px 11px',
                    borderRadius: 10,
                    border: `1.5px solid ${selected ? accent : 'var(--ck-border-strong)'}`,
                    background: selected ? soft : 'var(--ck-surface-2)',
                    color: selected ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                    fontWeight: selected ? 700 : 500,
                    fontSize: 12.2,
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  <Icon size={14} style={{ color: selected ? accent : 'var(--ck-text-muted)', flexShrink: 0 }} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {outcome === 'still_due' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <label style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-warn)' }}>
              Why is this order being delivered unpaid? (Required)
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {STILL_DUE_REASON_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => { setDueReason(preset); setError(''); }}
                  className={dueReason === preset ? 'ck-btn-primary' : 'ck-btn-secondary'}
                  style={{ fontSize: 11, padding: '4px 9px', borderRadius: 999 }}
                >
                  {preset}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="ck-input"
              value={dueReason}
              onChange={(e) => { setDueReason(e.target.value); setError(''); }}
              placeholder="Write the exact reason (saved in Activity Log)"
              style={{ fontSize: 12.5 }}
            />
          </div>
        )}

        {outcome && outcome !== 'still_due' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              Optional note (UPI ref / who confirmed)
            </label>
            <input
              type="text"
              className="ck-input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Received on store QR / verified by manager"
              style={{ fontSize: 12.5 }}
            />
          </div>
        )}

        {error && (
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-danger)', background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 9, padding: '7px 10px' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
          <button type="button" className="ck-btn-secondary" disabled={submitting} onClick={() => onClose?.()}>
            Cancel
          </button>
          <button
            type="submit"
            className={outcome === 'still_due' ? 'ck-btn-secondary' : 'ck-btn-primary'}
            disabled={submitting || !outcome || (outcome === 'still_due' && dueReason.trim().length < 3)}
            style={outcome === 'still_due' ? { borderColor: 'var(--ck-warn-border)', color: 'var(--ck-warn)', fontWeight: 700 } : undefined}
          >
            {submitting ? 'Saving…' : confirmLabel}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
