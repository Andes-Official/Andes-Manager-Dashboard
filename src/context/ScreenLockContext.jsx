import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_LOCK_TIMEOUT_SECONDS,
  hashPin,
  isValidPin,
  readUserLockConfig,
  removeUserLockConfig,
  saveUserLockConfig,
  verifyDeveloperOverrideCredentials,
} from '../lib/screenLock';
import { auth, db } from '../firebase';
import { logManagerActivity } from '../lib/staffActivityLog';

const ScreenLockContext = createContext(null);

export function ScreenLockProvider({ children, user = null, isDeveloper = false, firebaseConfig = null }) {
  const uid = user?.uid || null;
  const email = user?.email || '';

  const [config, setConfig] = useState(() => (uid ? readUserLockConfig(uid) : null));
  const [isLocked, setIsLocked] = useState(() => Boolean(uid && readUserLockConfig(uid)?.locked));
  const [lockReason, setLockReason] = useState(() => (uid ? readUserLockConfig(uid)?.lockedReason || '' : ''));
  const idleTimerRef = useRef(null);

  useEffect(() => {
    if (!uid) {
      setConfig(null);
      setIsLocked(false);
      setLockReason('');
      return;
    }
    const stored = readUserLockConfig(uid);
    setConfig(stored);
    setIsLocked(Boolean(stored?.locked));
    setLockReason(stored?.lockedReason || '');
  }, [uid]);

  const isEnabled = Boolean(config?.enabled && config?.pinHash);
  const timeoutSeconds =
    typeof config?.timeoutSeconds === 'number' ? config.timeoutSeconds : DEFAULT_LOCK_TIMEOUT_SECONDS;

  const lockNow = useCallback(
    (reason = 'manual') => {
      if (!uid) return;
      const stored = readUserLockConfig(uid);
      if (!stored?.enabled || !stored?.pinHash) return;
      const next = saveUserLockConfig(uid, {
        ...stored,
        locked: true,
        lockedReason: reason,
      });
      setConfig({ uid, ...next });
      setIsLocked(true);
      setLockReason(reason);
    },
    [uid],
  );

  const enableOrUpdatePin = useCallback(
    async (pin, nextTimeout = timeoutSeconds) => {
      if (!uid) throw new Error('Sign in before configuring screen lock.');
      if (!isValidPin(pin)) throw new Error('PIN must be exactly 4 digits.');
      const pinHash = await hashPin(pin);
      const saved = saveUserLockConfig(uid, {
        email,
        enabled: true,
        pinHash,
        timeoutSeconds: Number(nextTimeout) || 0,
        locked: false,
        lockedReason: '',
      });
      setConfig({ uid, ...saved });
      setIsLocked(false);
      setLockReason('');
      return saved;
    },
    [uid, email, timeoutSeconds],
  );

  const updateTimeout = useCallback(
    (seconds) => {
      if (!uid || !config?.enabled) return;
      const next = saveUserLockConfig(uid, {
        ...config,
        timeoutSeconds: Number(seconds) || 0,
      });
      setConfig({ uid, ...next });
    },
    [uid, config],
  );

  const unlockWithPin = useCallback(
    async (pin) => {
      if (!uid || !config?.pinHash) return false;
      if (!isValidPin(pin)) return false;
      const candidate = await hashPin(pin);
      if (candidate !== config.pinHash) return false;
      const next = saveUserLockConfig(uid, {
        ...config,
        locked: false,
        lockedReason: '',
      });
      setConfig({ uid, ...next });
      setIsLocked(false);
      setLockReason('');
      return true;
    },
    [uid, config],
  );

  const unlockWithDeveloperOverride = useCallback(
    async ({ devEmail, devPassword, clearPin = false }) => {
      if (!uid) throw new Error('No active session.');
      await verifyDeveloperOverrideCredentials({
        email: devEmail,
        password: devPassword,
        firebaseConfig,
      });
      logManagerActivity(db, auth, {
        action: 'screen_lock_developer_override',
        details: `Developer ${devEmail} overrode screen lock for ${email || uid}${clearPin ? ' (cleared PIN)' : ''}`,
        metadata: { targetUid: uid, clearPin },
      });
      if (clearPin) {
        removeUserLockConfig(uid);
        setConfig(null);
      } else {
        const current = readUserLockConfig(uid);
        if (current) {
          const next = saveUserLockConfig(uid, {
            ...current,
            locked: false,
            lockedReason: '',
          });
          setConfig({ uid, ...next });
        }
      }
      setIsLocked(false);
      setLockReason('');
      return true;
    },
    [uid, email, firebaseConfig],
  );

  const developerQuickOverride = useCallback(
    ({ clearPin = false } = {}) => {
      if (!uid || !isDeveloper) return false;
      if (clearPin) {
        removeUserLockConfig(uid);
        setConfig(null);
      } else {
        const current = readUserLockConfig(uid);
        if (current) {
          const next = saveUserLockConfig(uid, {
            ...current,
            locked: false,
            lockedReason: '',
          });
          setConfig({ uid, ...next });
        }
      }
      setIsLocked(false);
      setLockReason('');
      return true;
    },
    [uid, isDeveloper],
  );

  const disablePin = useCallback(
    async (currentPin = '') => {
      if (!uid) return;
      if (!isDeveloper && config?.pinHash) {
        const candidate = await hashPin(currentPin);
        if (candidate !== config.pinHash) {
          throw Object.assign(new Error('Current PIN is incorrect.'), { code: 'ANDES-LOCK-403' });
        }
      }
      removeUserLockConfig(uid);
      setConfig(null);
      setIsLocked(false);
      setLockReason('');
    },
    [uid, isDeveloper, config],
  );

  // Ctrl+Shift+L / Cmd+Shift+L manual lock shortcut
  useEffect(() => {
    if (!isEnabled || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && String(e.key || '').toLowerCase() === 'l') {
        e.preventDefault();
        lockNow('manual');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEnabled, lockNow]);

  // Inactivity auto-lock timer
  useEffect(() => {
    if (!isEnabled || isLocked || !timeoutSeconds || timeoutSeconds <= 0 || typeof window === 'undefined') {
      return undefined;
    }
    const resetTimer = () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        lockNow('inactivity');
      }, timeoutSeconds * 1000);
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [isEnabled, isLocked, timeoutSeconds, lockNow]);

  const value = useMemo(
    () => ({
      uid,
      isEnabled,
      isLocked,
      isDeveloper,
      lockReason,
      timeoutSeconds,
      lockNow,
      enableOrUpdatePin,
      updateTimeout,
      unlockWithPin,
      unlockWithDeveloperOverride,
      developerQuickOverride,
      disablePin,
    }),
    [
      uid,
      isEnabled,
      isLocked,
      isDeveloper,
      lockReason,
      timeoutSeconds,
      lockNow,
      enableOrUpdatePin,
      updateTimeout,
      unlockWithPin,
      unlockWithDeveloperOverride,
      developerQuickOverride,
      disablePin,
    ],
  );

  return (
    <ScreenLockContext.Provider value={value}>
      {children}
    </ScreenLockContext.Provider>
  );
}

export function useScreenLock() {
  const ctx = useContext(ScreenLockContext);
  if (!ctx) {
    return {
      isEnabled: false,
      isLocked: false,
      isDeveloper: false,
      lockReason: '',
      timeoutSeconds: DEFAULT_LOCK_TIMEOUT_SECONDS,
      lockNow: () => {},
      enableOrUpdatePin: async () => {},
      updateTimeout: () => {},
      unlockWithPin: async () => false,
      unlockWithDeveloperOverride: async () => false,
      developerQuickOverride: () => false,
      disablePin: async () => {},
    };
  }
  return ctx;
}
