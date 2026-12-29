import React, { useEffect, useState } from 'react';
import { Delete, Lock, ShieldCheck } from 'lucide-react';
import { useScreenLock } from '../context/ScreenLockContext';
import AndesLogo from './AndesLogo';

export default function ScreenLockOverlay({ userEmail = '' }) {
  const { isLocked, lockReason, unlockWithPin, unlockWithDeveloperOverride } = useScreenLock();
  const [mode, setMode] = useState('pin'); // 'pin' | 'dev'
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [devEmail, setDevEmail] = useState('');
  const [devPassword, setDevPassword] = useState('');

  useEffect(() => {
    if (!isLocked) {
      setPin('');
      setError('');
      setMode('pin');
      setDevPassword('');
      return;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isLocked]);

  useEffect(() => {
    if (!isLocked || mode !== 'pin') return undefined;
    const onKeyDown = (e) => {
      if (busy) return;
      if (/^\d$/.test(e.key)) {
        setError('');
        setPin((prev) => (prev.length < 4 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1));
        setError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLocked, mode, busy]);

  useEffect(() => {
    if (!isLocked || mode !== 'pin' || pin.length !== 4 || busy) return;
    setBusy(true);
    unlockWithPin(pin)
      .then((ok) => {
        if (!ok) {
          setError('Incorrect 4-digit PIN.');
          setPin('');
        }
      })
      .finally(() => setBusy(false));
  }, [pin, isLocked, mode, busy, unlockWithPin]);

  if (!isLocked) return null;

  const handleDevSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await unlockWithDeveloperOverride({ devEmail, devPassword });
      setDevPassword('');
    } catch (err) {
      setError(err?.message || 'Developer override failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Screen locked"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 12000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        background: 'rgba(0, 0, 0, 0.88)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        fontFamily: 'var(--ck-font)',
      }}
    >
      <div
        className="ck-bento"
        style={{
          width: '100%',
          maxWidth: 360,
          padding: 26,
          background: 'var(--ck-surface)',
          border: '1px solid var(--ck-border-strong)',
          boxShadow: 'var(--ck-shadow-lg)',
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
          <AndesLogo size={40} />
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--ck-text)', fontSize: 16, fontWeight: 700 }}>
          <Lock size={15} style={{ color: 'var(--ck-accent-2)' }} />
          <span>Console Locked</span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 4 }}>
          {lockReason === 'inactivity' ? 'Auto-locked due to inactivity.' : 'Locked manually.'}
          {userEmail ? ` · ${userEmail}` : ''}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            marginTop: 18,
            padding: 3,
            borderRadius: 10,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
          }}
        >
          <button
            type="button"
            onClick={() => { setMode('pin'); setError(''); }}
            style={{
              padding: '6px 8px',
              borderRadius: 7,
              border: 'none',
              background: mode === 'pin' ? 'var(--ck-elevated)' : 'transparent',
              color: mode === 'pin' ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            4-Digit PIN
          </button>
          <button
            type="button"
            onClick={() => { setMode('dev'); setError(''); }}
            style={{
              padding: '6px 8px',
              borderRadius: 7,
              border: 'none',
              background: mode === 'dev' ? 'var(--ck-elevated)' : 'transparent',
              color: mode === 'dev' ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
            }}
          >
            <ShieldCheck size={12} /> Dev Override
          </button>
        </div>

        {mode === 'pin' ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 14, margin: '22px 0 18px' }}>
              {[0, 1, 2, 3].map((i) => {
                const filled = i < pin.length;
                return (
                  <span
                    key={i}
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 999,
                      border: `2px solid ${filled ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                      background: filled ? 'var(--ck-accent)' : 'transparent',
                      transition: 'all 140ms ease',
                    }}
                  />
                );
              })}
            </div>

            {error && (
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-danger)', marginBottom: 12 }}>
                {error}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('');
                    setPin((p) => (p.length < 4 ? p + digit : p));
                  }}
                  style={{
                    height: 46,
                    borderRadius: 12,
                    border: '1px solid var(--ck-border)',
                    background: 'var(--ck-surface-2)',
                    color: 'var(--ck-text)',
                    fontSize: 17,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                disabled={busy}
                onClick={() => setPin('')}
                style={{
                  height: 46,
                  borderRadius: 12,
                  border: '1px solid var(--ck-border)',
                  background: 'transparent',
                  color: 'var(--ck-text-dim)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Clear
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setPin((p) => (p.length < 4 ? `${p}0` : p));
                }}
                style={{
                  height: 46,
                  borderRadius: 12,
                  border: '1px solid var(--ck-border)',
                  background: 'var(--ck-surface-2)',
                  color: 'var(--ck-text)',
                  fontSize: 17,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                0
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label="Backspace"
                onClick={() => setPin((p) => p.slice(0, -1))}
                style={{
                  height: 46,
                  borderRadius: 12,
                  border: '1px solid var(--ck-border)',
                  background: 'transparent',
                  color: 'var(--ck-text-dim)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <Delete size={17} />
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleDevSubmit} style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 10, textAlign: 'left' }}>
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', lineHeight: 1.45 }}>
              Verify an active Developer account in an isolated check without signing out this Manager session.
            </div>
            <input
              className="ck-input"
              type="email"
              placeholder="developer@andes.co.in"
              value={devEmail}
              onChange={(e) => setDevEmail(e.target.value)}
              required
            />
            <input
              className="ck-input"
              type="password"
              placeholder="Developer password"
              value={devPassword}
              onChange={(e) => setDevPassword(e.target.value)}
              required
            />
            {error && (
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-danger)' }}>
                {error}
              </div>
            )}
            <button type="submit" className="ck-btn-primary" disabled={busy} style={{ width: '100%' }}>
              {busy ? 'Verifying…' : 'Verify & Unlock'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
