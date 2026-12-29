import React, { useEffect, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, KeyRound, Lock, Loader2, X } from 'lucide-react';
import { changeOwnPasswordSelf } from '../firebase';

export default function ChangePasswordModal({ userEmail = '', onClose, onPasswordChanged }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from your current password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setBusy(true);
    try {
      await changeOwnPasswordSelf({ currentPassword, newPassword });
      onPasswordChanged?.(
        'Your password was changed. For security, all active sessions were signed out. Please sign in with your new password.',
      );
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setError('Current password is incorrect.');
      } else if (code === 'auth/too-many-requests') {
        setError('Too many attempts. Wait a moment and try again.');
      } else if (code === 'auth/requires-recent-login') {
        setError('Please sign out and sign back in before changing your password.');
      } else {
        setError(err?.message || 'Could not update password. Please try again.');
      }
      setBusy(false);
    }
  };

  return (
    <div className="ck-modal-wrap" style={{ zIndex: 9999 }} onClick={() => !busy && onClose?.()}>
      <div className="ck-overlay" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Change Password"
        className="ck-modal-card"
        style={{ width: '100%', maxWidth: 440, overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            background: 'var(--ck-surface-2)',
            borderBottom: '1px solid var(--ck-border)',
            color: 'var(--ck-text)',
            padding: '15px 18px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--ck-surface-3)',
                border: '1px solid var(--ck-border)',
                color: 'var(--ck-text-dim)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <KeyRound size={16} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>Change Password</div>
              {userEmail && (
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {userEmail}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => onClose?.()}
            className="ck-btn-secondary"
            style={{ width: 32, height: 32, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ padding: 20 }}>
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              background: 'var(--ck-amber-soft)',
              border: '1px solid var(--ck-amber-border)',
              borderRadius: 12,
              padding: '10px 12px',
              marginBottom: 16,
              color: 'var(--ck-text-dim)',
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <AlertTriangle size={16} style={{ color: 'var(--ck-amber)', flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontWeight: 700, color: 'var(--ck-amber)', marginBottom: 2 }}>
                All active sessions will be signed out
              </div>
              <div>
                Changing your password immediately signs out all open Manager Dashboard, Admin Portal, and connected app sessions for this account. You will need to sign in again with the new password.
              </div>
            </div>
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>Current Password</label>
            <div style={{ position: 'relative' }}>
              <Lock size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)' }} />
              <input
                className="ck-input"
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="Enter current password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                style={{ width: '100%', paddingLeft: 32, paddingRight: 36 }}
                required
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                tabIndex={-1}
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--ck-text-muted)',
                  cursor: 'pointer',
                  padding: 2,
                }}
                aria-label="Toggle current password visibility"
              >
                {showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>New Password</label>
            <div style={{ position: 'relative' }}>
              <KeyRound size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)' }} />
              <input
                className="ck-input"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="At least 6 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                style={{ width: '100%', paddingLeft: 32, paddingRight: 36 }}
                minLength={6}
                required
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                tabIndex={-1}
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--ck-text-muted)',
                  cursor: 'pointer',
                  padding: 2,
                }}
                aria-label="Toggle new password visibility"
              >
                {showNew ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>Confirm New Password</label>
            <input
              className="ck-input"
              type={showNew ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Re-enter new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              style={{ width: '100%' }}
              minLength={6}
              required
            />
          </div>

          {error && (
            <div
              style={{
                background: 'var(--ck-rose-soft)',
                border: '1px solid var(--ck-rose-border)',
                borderRadius: 10,
                padding: '8px 12px',
                color: 'var(--ck-rose)',
                fontSize: 12,
                fontWeight: 600,
                marginBottom: 12,
              }}
            >
              {error}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => onClose?.()}
              className="ck-btn-secondary"
              style={{ fontSize: 12.5 }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="ck-btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
            >
              {busy ? (
                <>
                  <Loader2 size={14} className="spin" /> Updating & signing out…
                </>
              ) : (
                'Update Password'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
