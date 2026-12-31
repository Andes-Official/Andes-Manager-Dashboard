import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, Delete, Eye, EyeOff, Lock, LogOut, ShieldCheck } from 'lucide-react';
import { useScreenLock } from '../context/ScreenLockContext';
import { readLockCooldown, shouldAnimateLockKey, writeLockCooldown } from '../lib/screenLock';
import { setScreenLockedFlag } from '../lib/overlayStack';
import AndesLogo from './AndesLogo';

function formatIstClock() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function resolveKeyId(e) {
  if (e.key >= '0' && e.key <= '9') return e.key;
  if (e.code && e.code.startsWith('Numpad') && e.code.length === 7) {
    const ch = e.code.slice(6);
    if (ch >= '0' && ch <= '9') return ch;
  }
  if (e.key === 'Backspace') return 'backspace';
  if (e.key === 'Escape') return 'clear';
  return null;
}

function AnimatedKeyButton({ keyId, pressedInfo, disabled, onClick, variant = 'digit', ariaLabel, children }) {
  const isPressed = Boolean(pressedInfo?.active);
  const seq = pressedInfo?.seq || 0;
  const isDigit = variant === 'digit';

  return (
    <motion.button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={ariaLabel}
      animate={{
        scale: isPressed ? 0.9 : 1,
        y: isPressed ? 1.5 : 0,
        borderColor: isPressed
          ? '#2ea0ff'
          : isDigit
            ? 'rgba(255, 255, 255, 0.08)'
            : 'rgba(255, 255, 255, 0)',
        backgroundColor: isPressed
          ? 'rgba(46, 160, 255, 0.22)'
          : isDigit
            ? '#18181b'
            : 'rgba(255, 255, 255, 0)',
        boxShadow: isPressed
          ? '0 0 18px rgba(46, 160, 255, 0.34), inset 0 1px 0 rgba(255,255,255,0.2)'
          : '0 0 0 rgba(46, 160, 255, 0)',
      }}
      whileTap={disabled ? undefined : { scale: 0.9, y: 1.5 }}
      whileHover={
        disabled || isPressed
          ? undefined
          : {
              backgroundColor: isDigit ? '#222226' : 'rgba(255,255,255,0.06)',
              borderColor: isDigit ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.08)',
            }
      }
      transition={{ type: 'spring', stiffness: 650, damping: 28, mass: 0.55 }}
      style={{
        position: 'relative',
        overflow: 'hidden',
        height: 56,
        borderRadius: 16,
        borderWidth: 1,
        borderStyle: 'solid',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: isDigit ? 20 : 12,
        fontWeight: isDigit ? 600 : 500,
        fontVariantNumeric: 'tabular-nums',
        color: isPressed
          ? '#7cc4ff'
          : isDigit
            ? '#ffffff'
            : '#a1a1aa',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        fontFamily: 'var(--ck-font)',
      }}
    >
      <AnimatePresence>
        {seq > 0 && (
          <motion.span
            key={`${keyId}-${seq}`}
            aria-hidden="true"
            initial={{ opacity: 0.52, scale: 0.65 }}
            animate={{ opacity: 0, scale: 1.28 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.26, ease: 'easeOut' }}
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 16,
              border: '2px solid #38bdf8',
              background: 'rgba(46, 160, 255, 0.2)',
              pointerEvents: 'none',
            }}
          />
        )}
      </AnimatePresence>
      <span style={{ position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        {children}
      </span>
    </motion.button>
  );
}

export default function ScreenLockOverlay({ userEmail = '', userRole = '', onSignOut = null }) {
  const {
    uid,
    isLocked,
    lockReason,
    isDeveloper,
    unlockWithPin,
    unlockWithDeveloperOverride,
  } = useScreenLock();

  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [unlockSuccess, setUnlockSuccess] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [attempts, setAttempts] = useState(() => readLockCooldown(uid).attempts);
  const [cooldownUntil, setCooldownUntil] = useState(() => readLockCooldown(uid).cooldownUntil);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [clock, setClock] = useState(formatIstClock);
  const [showOverride, setShowOverride] = useState(false);
  const isVerifyingRef = useRef(false);

  useEffect(() => {
    const saved = readLockCooldown(uid);
    setAttempts(saved.attempts);
    setCooldownUntil(saved.cooldownUntil);
  }, [uid]);

  const [pressedMap, setPressedMap] = useState({});
  const [kbPulseSeq, setKbPulseSeq] = useState(0);
  const releaseTimersRef = useRef({});
  const overlayRef = useRef(null);

  useEffect(() => {
    setScreenLockedFlag(Boolean(isLocked));
    if (isLocked) {
      window.requestAnimationFrame(() => overlayRef.current?.focus?.());
    }
    return () => setScreenLockedFlag(false);
  }, [isLocked]);

  const [devEmail, setDevEmail] = useState('');
  const [devPassword, setDevPassword] = useState('');
  const [showDevPassword, setShowDevPassword] = useState(false);
  const [clearPin, setClearPin] = useState(false);
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideError, setOverrideError] = useState('');
  const devEmailInputRef = useRef(null);
  const devPasswordInputRef = useRef(null);

  const clearAllKeyTimers = useCallback(() => {
    Object.values(releaseTimersRef.current).forEach((t) => window.clearTimeout(t));
    releaseTimersRef.current = {};
  }, []);

  const flashKey = useCallback((keyId) => {
    if (!keyId) return;
    if (releaseTimersRef.current[keyId]) {
      window.clearTimeout(releaseTimersRef.current[keyId]);
    }
    setPressedMap((prev) => ({
      ...prev,
      [keyId]: { active: true, seq: (prev[keyId]?.seq || 0) + 1 },
    }));
    releaseTimersRef.current[keyId] = window.setTimeout(() => {
      setPressedMap((prev) => {
        if (!prev[keyId]) return prev;
        return { ...prev, [keyId]: { ...prev[keyId], active: false } };
      });
      delete releaseTimersRef.current[keyId];
    }, 175);
  }, []);

  useEffect(() => () => clearAllKeyTimers(), [clearAllKeyTimers]);

  useEffect(() => {
    if (!isLocked) {
      clearAllKeyTimers();
      setPressedMap({});
      setKbPulseSeq(0);
      setPin('');
      setError('');
      setUnlockSuccess(false);
      setShowOverride(false);
      setDevEmail('');
      setDevPassword('');
      setShowDevPassword(false);
      setClearPin(false);
      setOverrideError('');
      return undefined;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    setClock(formatIstClock());
    const t = window.setInterval(() => setClock(formatIstClock()), 15000);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearInterval(t);
    };
  }, [isLocked, clearAllKeyTimers]);

  useEffect(() => {
    if (!cooldownUntil) {
      setCooldownLeft(0);
      return undefined;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setCooldownLeft(rem);
      if (rem === 0) setCooldownUntil(0);
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [cooldownUntil]);

  const submitPin = useCallback(
    async (candidate) => {
      if (cooldownLeft > 0 || isVerifyingRef.current) return;
      isVerifyingRef.current = true;
      try {
        const ok = await unlockWithPin(candidate);
        if (ok) {
          setUnlockSuccess(true);
          setError('');
          setAttempts(0);
          setCooldownUntil(0);
          writeLockCooldown(uid, { attempts: 0, cooldownUntil: 0 });
          setPin('');
          return;
        }
        const nextAttempts = attempts + 1;
        setShakeKey((k) => k + 1);
        setPin('');
        if (nextAttempts >= 5) {
          const until = Date.now() + 15000;
          setCooldownUntil(until);
          setAttempts(0);
          writeLockCooldown(uid, { attempts: 0, cooldownUntil: until });
          setError('Too many wrong attempts. Wait 15 seconds.');
        } else {
          setAttempts(nextAttempts);
          writeLockCooldown(uid, { attempts: nextAttempts, cooldownUntil: 0 });
          setError('Incorrect 4-digit PIN.');
        }
      } finally {
        isVerifyingRef.current = false;
      }
    },
    [attempts, cooldownLeft, uid, unlockWithPin],
  );

  // Trigger PIN verification in an effect (StrictMode-safe, cancellable on Back/Clear/Override)
  useEffect(() => {
    if (!isLocked || showOverride || cooldownLeft > 0 || pin.length !== 4) return undefined;
    const t = window.setTimeout(() => { submitPin(pin); }, 95);
    return () => window.clearTimeout(t);
  }, [isLocked, showOverride, cooldownLeft, pin, submitPin]);

  const appendDigit = useCallback(
    (d, { animateKey = false } = {}) => {
      if (showOverride || cooldownLeft > 0 || isVerifyingRef.current) return;
      if (animateKey) flashKey(d);
      else setKbPulseSeq((s) => s + 1);
      setError('');
      setPin((prev) => (prev.length >= 4 ? prev : `${prev}${d}`));
    },
    [showOverride, cooldownLeft, flashKey],
  );

  const backspace = useCallback(({ animateKey = false } = {}) => {
    if (showOverride || cooldownLeft > 0) return;
    if (animateKey) flashKey('backspace');
    else setKbPulseSeq((s) => s + 1);
    setError('');
    setPin((prev) => prev.slice(0, -1));
  }, [showOverride, cooldownLeft, flashKey]);

  const clearDigits = useCallback(({ animateKey = false } = {}) => {
    if (showOverride || cooldownLeft > 0) return;
    if (animateKey) flashKey('clear');
    else setKbPulseSeq((s) => s + 1);
    setPin('');
    setError('');
  }, [showOverride, cooldownLeft, flashKey]);

  const handleKeyClick = useCallback(
    (e, action) => {
      const animateKey = shouldAnimateLockKey({
        source: 'click',
        detail: e?.detail,
        pointerType: e?.nativeEvent?.pointerType,
      });
      action({ animateKey });
      if (animateKey) e?.currentTarget?.blur?.();
    },
    [],
  );

  useEffect(() => {
    if (!isLocked || showOverride) return undefined;
    const onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && showOverride) return;
      if (e.key === 'Tab') {
        const root = overlayRef.current;
        if (root) {
          const focusable = root.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
          if (focusable.length > 0) {
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }
        return;
      }
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      const keyId = resolveKeyId(e);
      if (!keyId) return;
      e.preventDefault();
      e.stopPropagation();
      if (cooldownLeft > 0) return;
      if (keyId === 'backspace') backspace({ animateKey: false });
      else if (keyId === 'clear') clearDigits({ animateKey: false });
      else appendDigit(keyId, { animateKey: false });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isLocked, showOverride, cooldownLeft, appendDigit, backspace, clearDigits]);

  useEffect(() => {
    if (!isLocked || !showOverride) return undefined;
    const raf = window.requestAnimationFrame(() => {
      if (isDeveloper && userEmail) {
        devPasswordInputRef.current?.focus?.();
      } else {
        devEmailInputRef.current?.focus?.();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isLocked, showOverride, isDeveloper, userEmail]);

  const handleDevSubmit = async (e) => {
    e.preventDefault();
    if (overrideBusy) return;
    setOverrideBusy(true);
    setOverrideError('');
    try {
      await unlockWithDeveloperOverride({ devEmail, devPassword, clearPin });
      setDevPassword('');
    } catch (err) {
      setOverrideError(err?.message || 'Developer override rejected.');
      setDevPassword('');
      devPasswordInputRef.current?.focus?.();
    } finally {
      setOverrideBusy(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {isLocked && (
        <motion.div
          ref={overlayRef}
          tabIndex={-1}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 0.8, 0.2, 1] }}
          role="dialog"
          aria-modal="true"
          aria-label="Console screen locked"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 12000,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-start',
            overflowY: 'auto',
            padding: '20px 16px',
            backgroundColor: 'rgba(0, 0, 0, 0.92)',
            backdropFilter: 'blur(26px)',
            WebkitBackdropFilter: 'blur(26px)',
            color: '#ffffff',
            fontFamily: 'var(--ck-font)',
          }}
        >
          {/* Subtle carbon spotlight */}
          <div
            aria-hidden="true"
            style={{
              position: 'fixed',
              inset: 0,
              pointerEvents: 'none',
              background: 'radial-gradient(50% 45% at 50% 18%, rgba(255,255,255,0.06), transparent 70%)',
            }}
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.24, ease: [0.22, 0.8, 0.2, 1] }}
            style={{
              position: 'relative',
              zIndex: 1,
              margin: 'auto 0',
              display: 'flex',
              width: '100%',
              maxWidth: 360,
              flexDirection: 'column',
              alignItems: 'center',
              borderRadius: 28,
              border: '1px solid rgba(255, 255, 255, 0.1)',
              padding: 28,
              textAlign: 'center',
              backgroundColor: '#121214',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), 0 32px 80px rgba(0,0,0,0.85)',
            }}
          >
            {/* Brand & Locked Pill */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AndesLogo size={34} stopPropagation />
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  borderRadius: 999,
                  border: '1px solid rgba(255,255,255,0.1)',
                  background: 'rgba(255,255,255,0.06)',
                  padding: '2px 8px',
                  fontSize: 10,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em',
                  color: '#d4d4d8',
                }}
              >
                <Lock size={10} />
                Locked
              </span>
            </div>

            {/* Live IST Clock */}
            <p
              style={{
                margin: '16px 0 0',
                fontSize: 34,
                fontWeight: 700,
                lineHeight: 1,
                letterSpacing: '-0.04em',
                fontVariantNumeric: 'tabular-nums',
                color: '#ffffff',
              }}
            >
              {clock}
            </p>
            <p style={{ margin: '6px 0 0', fontSize: 12, fontWeight: 500, color: '#a1a1aa' }}>
              {lockReason === 'inactivity' ? 'Locked after inactivity' : 'Screen locked'}
            </p>

            {/* Account chip */}
            <div
              style={{
                marginTop: 16,
                display: 'inline-flex',
                maxWidth: '100%',
                alignItems: 'center',
                gap: 8,
                borderRadius: 999,
                border: '1px solid rgba(255,255,255,0.1)',
                background: '#18181b',
                padding: '6px 12px',
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontSize: 12,
                  fontWeight: 500,
                  color: '#e4e4e7',
                }}
              >
                {userEmail || 'Signed-in account'}
              </span>
              {userRole && (
                <span
                  style={{
                    flexShrink: 0,
                    borderRadius: 999,
                    background: 'rgba(19, 144, 241, 0.2)',
                    padding: '2px 6px',
                    fontSize: 9.5,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    color: '#60b8ff',
                  }}
                >
                  {userRole}
                </span>
              )}
            </div>

            {!showOverride ? (
              <>
                {/* 4 glowing PIN dots */}
                <motion.div
                  key={shakeKey}
                  animate={shakeKey > 0 ? { x: [0, -10, 10, -7, 7, 0] } : { x: 0 }}
                  transition={{ duration: 0.32 }}
                  style={{ position: 'relative', marginTop: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, padding: '6px 14px' }}
                  aria-label="PIN digits entered"
                >
                  <AnimatePresence>
                    {kbPulseSeq > 0 && (
                      <motion.span
                        key={`kb-pulse-${kbPulseSeq}`}
                        aria-hidden="true"
                        initial={{ opacity: 0.35, scale: 0.94 }}
                        animate={{ opacity: 0, scale: 1.08 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.24, ease: 'easeOut' }}
                        style={{
                          position: 'absolute',
                          inset: -2,
                          borderRadius: 999,
                          background: 'radial-gradient(60% 100% at 50% 50%, rgba(46, 160, 255, 0.32), transparent 72%)',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                  </AnimatePresence>
                  {[0, 1, 2, 3].map((idx) => {
                    const filled = unlockSuccess || idx < pin.length;
                    return (
                      <motion.span
                        key={idx}
                        animate={{ scale: filled ? 1.18 : 1 }}
                        transition={{ type: 'spring', stiffness: 600, damping: 28 }}
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 999,
                          border: `1.5px solid ${
                            unlockSuccess
                              ? '#34d399'
                              : filled
                                ? '#2ea0ff'
                                : 'rgba(255,255,255,0.28)'
                          }`,
                          backgroundColor: unlockSuccess
                            ? '#10b981'
                            : filled
                              ? '#1390f1'
                              : 'transparent',
                          boxShadow: unlockSuccess
                            ? '0 0 14px rgba(16,185,129,0.65)'
                            : filled
                              ? '0 0 12px rgba(19,144,241,0.55)'
                              : 'none',
                          transition: 'background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease',
                        }}
                      />
                    );
                  })}
                </motion.div>

                <div style={{ marginTop: 12, height: 20, fontSize: 12, fontWeight: 500 }}>
                  {cooldownLeft > 0 ? (
                    <span style={{ color: '#fbbf24', fontVariantNumeric: 'tabular-nums' }}>
                      Try again in {cooldownLeft}s
                    </span>
                  ) : error ? (
                    <span style={{ color: '#fb7185' }}>{error}</span>
                  ) : (
                    <span style={{ color: '#71717a' }}>Enter 4-digit PIN</span>
                  )}
                </div>

                {/* 3×4 Pointer-Only Animated Keypad */}
                <div style={{ marginTop: 12, display: 'grid', width: '100%', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                    <AnimatedKeyButton
                      key={d}
                      keyId={d}
                      pressedInfo={pressedMap[d]}
                      disabled={cooldownLeft > 0}
                      onClick={(e) => handleKeyClick(e, (opts) => appendDigit(d, opts))}
                    >
                      {d}
                    </AnimatedKeyButton>
                  ))}
                  <AnimatedKeyButton
                    keyId="clear"
                    variant="action"
                    pressedInfo={pressedMap.clear}
                    disabled={cooldownLeft > 0}
                    onClick={(e) => handleKeyClick(e, clearDigits)}
                  >
                    Clear
                  </AnimatedKeyButton>
                  <AnimatedKeyButton
                    keyId="0"
                    pressedInfo={pressedMap['0']}
                    disabled={cooldownLeft > 0}
                    onClick={(e) => handleKeyClick(e, (opts) => appendDigit('0', opts))}
                  >
                    0
                  </AnimatedKeyButton>
                  <AnimatedKeyButton
                    keyId="backspace"
                    variant="action"
                    pressedInfo={pressedMap.backspace}
                    disabled={cooldownLeft > 0}
                    onClick={(e) => handleKeyClick(e, backspace)}
                    ariaLabel="Delete digit"
                  >
                    <Delete size={19} />
                  </AnimatedKeyButton>
                </div>

                {/* Footer actions */}
                <div
                  style={{
                    marginTop: 20,
                    display: 'flex',
                    width: '100%',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderTop: '1px solid rgba(255,255,255,0.08)',
                    paddingTop: 16,
                    fontSize: 12,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setShowOverride(true);
                      setOverrideError('');
                      setDevEmail(isDeveloper ? String(userEmail || '').trim() : '');
                      setDevPassword('');
                      setShowDevPassword(false);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      border: 'none',
                      background: 'transparent',
                      color: '#60b8ff',
                      fontWeight: 500,
                      fontSize: 12,
                      cursor: 'pointer',
                      padding: 0,
                      fontFamily: 'var(--ck-font)',
                    }}
                  >
                    <ShieldCheck size={13} />
                    <span>Developer Override</span>
                  </button>
                  {onSignOut && (
                    <button
                      type="button"
                      onClick={onSignOut}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        border: 'none',
                        background: 'transparent',
                        color: '#a1a1aa',
                        fontWeight: 500,
                        fontSize: 12,
                        cursor: 'pointer',
                        padding: 0,
                        fontFamily: 'var(--ck-font)',
                      }}
                    >
                      <LogOut size={13} />
                      <span>Sign out</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div style={{ marginTop: 20, width: '100%', textAlign: 'left' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#ffffff' }}>
                    <ShieldCheck size={14} style={{ color: '#2ea0ff' }} />
                    Developer Override
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowOverride(false);
                      setDevPassword('');
                      setShowDevPassword(false);
                      setOverrideError('');
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      border: 'none',
                      background: 'transparent',
                      color: '#a1a1aa',
                      fontSize: 11.5,
                      fontWeight: 500,
                      cursor: 'pointer',
                      padding: 0,
                      fontFamily: 'var(--ck-font)',
                    }}
                  >
                    <ArrowLeft size={12} /> Back
                  </button>
                </div>

                <form onSubmit={handleDevSubmit} style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: '#a1a1aa' }}>
                    {isDeveloper
                      ? 'Re-enter your Developer authentication password to override this screen lock. Your session stays signed in.'
                      : 'Only an active Developer account can override this screen lock. Your Manager session stays signed in.'}
                  </p>
                  <div>
                    <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#a1a1aa' }}>
                      Developer Email
                    </label>
                    <input
                      ref={devEmailInputRef}
                      type="email"
                      required
                      autoComplete="off"
                      value={devEmail}
                      onChange={(e) => setDevEmail(e.target.value)}
                      placeholder="developer@andes.co.in"
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        borderRadius: 12,
                        border: '1px solid rgba(255,255,255,0.15)',
                        background: '#18181b',
                        padding: '9px 12px',
                        fontSize: 14,
                        color: '#ffffff',
                        outline: 'none',
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#a1a1aa' }}>
                      Developer Password
                    </label>
                    <div style={{ position: 'relative' }}>
                      <input
                        ref={devPasswordInputRef}
                        type={showDevPassword ? 'text' : 'password'}
                        required
                        autoComplete="off"
                        value={devPassword}
                        onChange={(e) => setDevPassword(e.target.value)}
                        placeholder="Enter password"
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          borderRadius: 12,
                          border: '1px solid rgba(255,255,255,0.15)',
                          background: '#18181b',
                          padding: '9px 38px 9px 12px',
                          fontSize: 14,
                          color: '#ffffff',
                          outline: 'none',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowDevPassword((v) => !v)}
                        aria-label={showDevPassword ? 'Hide password' : 'Show password'}
                        style={{
                          position: 'absolute',
                          right: 10,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          border: 'none',
                          background: 'transparent',
                          color: '#a1a1aa',
                          cursor: 'pointer',
                          padding: 2,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {showDevPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#d4d4d8', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={clearPin}
                      onChange={(e) => setClearPin(e.target.checked)}
                      style={{ width: 14, height: 14, accentColor: '#1390f1' }}
                    />
                    {isDeveloper ? 'Also remove saved PIN from this browser' : 'Also clear saved PIN from this browser'}
                  </label>
                  {overrideError && (
                    <div
                      style={{
                        borderRadius: 10,
                        border: '1px solid rgba(244,63,94,0.3)',
                        background: 'rgba(244,63,94,0.1)',
                        padding: '8px 12px',
                        fontSize: 12,
                        color: '#fda4af',
                      }}
                    >
                      {overrideError}
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={overrideBusy || !devEmail.trim() || !devPassword}
                    className="ck-btn-primary"
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      opacity: overrideBusy || !devEmail.trim() || !devPassword ? 0.5 : 1,
                    }}
                  >
                    {overrideBusy ? 'Verifying…' : 'Verify & Override Lock'}
                  </button>
                </form>

                {onSignOut && (
                  <div style={{ marginTop: 16, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12, textAlign: 'center' }}>
                    <button
                      type="button"
                      onClick={onSignOut}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        border: 'none',
                        background: 'transparent',
                        color: '#a1a1aa',
                        fontSize: 12,
                        fontWeight: 500,
                        cursor: 'pointer',
                        fontFamily: 'var(--ck-font)',
                      }}
                    >
                      <LogOut size={13} />
                      <span>Sign out instead</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
