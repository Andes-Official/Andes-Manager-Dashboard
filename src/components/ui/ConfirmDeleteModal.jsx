import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Loader2, ShieldAlert, X } from 'lucide-react';
import { useOverlayEscape } from '../../lib/overlayStack';

const MIN_REASON_LEN = 15;

export function isMeaningfulAuditReason(raw) {
  const s = String(raw || '').trim();
  if (s.length < 5) return false;
  const letters = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (letters.length < 5) return false;
  const uniqueChars = new Set(letters).size;
  if (uniqueChars < 4) return false;
  if (/(.)\1{4,}/.test(letters)) return false;
  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && tokens[0].length > 10 && !/[aeiou]/i.test(tokens[0])) return false;
  return true;
}

export default function ConfirmDeleteModal({
  open,
  onClose,
  title = 'Confirm Permanent Deletion',
  description = 'This action is logged to Deletion Reports and cannot be undone.',
  itemLabel = '',
  onConfirm,
  busy = false,
  error = '',
}) {
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (open) {
      setReason('');
      setConfirmText('');
      setLocalError('');
    }
  }, [open]);

  useOverlayEscape(open && !busy, () => onClose?.());

  const trimmedReason = reason.trim();
  const reasonOk = trimmedReason.length >= MIN_REASON_LEN && isMeaningfulAuditReason(trimmedReason);
  const wordOk = confirmText.trim() === 'DELETE';
  const canSubmit = reasonOk && wordOk && !busy;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLocalError('');
    if (trimmedReason.length < MIN_REASON_LEN) {
      setLocalError(`Enter an audit reason of at least ${MIN_REASON_LEN} characters.`);
      return;
    }
    if (!isMeaningfulAuditReason(trimmedReason)) {
      setLocalError('Please enter a real, descriptive reason (no repeated characters or keyboard mash).');
      return;
    }
    if (!wordOk) {
      setLocalError('Type DELETE in uppercase to confirm.');
      return;
    }
    try {
      await onConfirm?.({ reason: trimmedReason });
    } catch (err) {
      setLocalError(err?.message || 'Deletion failed.');
    }
  };

  const displayError = error || localError;
  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="ck-del-wrap"
          className="ck-modal-wrap"
          style={{ zIndex: 9920 }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
        >
          <motion.div
            key="ck-del-overlay"
            className="ck-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => !busy && onClose?.()}
          />
          <motion.div
            key="ck-del-card"
            role="alertdialog"
            aria-modal="true"
            aria-label={title}
            className="ck-modal-card"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: [0.22, 0.8, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                padding: '16px 20px',
                borderBottom: '1px solid var(--ck-border)',
                background: 'var(--ck-surface-2)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    background: 'var(--ck-danger-soft)',
                    border: '1px solid var(--ck-danger-border)',
                    color: 'var(--ck-danger)',
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <ShieldAlert size={17} />
                </span>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>{title}</div>
                  {itemLabel && (
                    <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-accent-2)', fontWeight: 600, marginTop: 2 }}>
                      {itemLabel}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="ck-icon-btn"
                disabled={busy}
                onClick={() => onClose?.()}
                aria-label="Close"
              >
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleSubmit} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                {description}
              </p>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
                    AUDIT REASON (MIN {MIN_REASON_LEN} CHARS)
                  </label>
                  <span
                    className="tabular"
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: reasonOk ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)',
                    }}
                  >
                    {trimmedReason.length}/{MIN_REASON_LEN}
                  </span>
                </div>
                <textarea
                  className="ck-input"
                  rows={3}
                  placeholder="Describe why this record is being deleted…"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  disabled={busy}
                  style={{ resize: 'vertical' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ck-text-dim)', marginBottom: 6 }}>
                  TYPE <span style={{ color: 'var(--ck-danger)', fontFamily: 'ui-monospace, monospace' }}>DELETE</span> TO CONFIRM
                </label>
                <input
                  className="ck-input"
                  type="text"
                  autoComplete="off"
                  placeholder="DELETE"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  disabled={busy}
                  style={{ fontFamily: 'ui-monospace, monospace', letterSpacing: '0.04em' }}
                />
              </div>

              {displayError && (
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
                  {displayError}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
                <button type="button" className="ck-btn-secondary" disabled={busy} onClick={() => onClose?.()}>
                  Cancel
                </button>
                <button type="submit" className="ck-btn-danger" disabled={!canSubmit}>
                  {busy && <Loader2 size={14} className="spin" />}
                  {busy ? 'Deleting…' : 'Confirm Delete'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
