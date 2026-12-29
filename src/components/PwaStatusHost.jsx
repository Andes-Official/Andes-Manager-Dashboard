import React, { useEffect, useState } from 'react';
import { Check, Download, Share, WifiOff, X } from 'lucide-react';
import ErrorBoundary from './ErrorBoundary.jsx';
import {
  dismissPwaBanner,
  getPwaSnapshot,
  promptPwaInstall,
  setPwaBannerOpen,
  subscribePwa,
} from '../lib/pwa';
import { isScreenLocked } from '../lib/overlayStack';

function useIsMobile(maxWidth = 768) {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(`(max-width: ${maxWidth}px)`).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const update = () => setIsMobile(mq.matches);
    update();
    if (mq.addEventListener) mq.addEventListener('change', update);
    else if (mq.addListener) mq.addListener(update);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', update);
      else if (mq.removeListener) mq.removeListener(update);
    };
  }, [maxWidth]);

  return isMobile;
}

function PwaStatusInner() {
  const [snap, setSnap] = useState(() => getPwaSnapshot());
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [locked, setLocked] = useState(() => isScreenLocked());
  const isMobile = useIsMobile(768);

  useEffect(() => subscribePwa(setSnap), []);

  useEffect(() => {
    if (!isMobile || snap.installed || snap.dismissed) return undefined;
    const timer = window.setInterval(() => {
      setLocked(isScreenLocked());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isMobile, snap.installed, snap.dismissed]);

  const showInstallBanner = Boolean(
    isMobile &&
    !snap.installed &&
    !snap.dismissed &&
    !locked &&
    (snap.canInstall || snap.ios),
  );

  useEffect(() => {
    setPwaBannerOpen(showInstallBanner);
    return () => setPwaBannerOpen(false);
  }, [showInstallBanner]);

  const handleInstall = async () => {
    await promptPwaInstall();
  };

  const handleDismiss = () => {
    setShowIosGuide(false);
    dismissPwaBanner(7);
  };

  return (
    <>
      {(!snap.online || snap.justReconnected) && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            top: 'calc(10px + env(safe-area-inset-top, 0px))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9500,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 12px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
            fontFamily: 'var(--ck-font)',
            border: snap.online ? '1px solid var(--ck-ok-border, rgba(16,185,129,0.35))' : '1px solid var(--ck-warn-border, rgba(245,158,11,0.4))',
            background: snap.online ? 'rgba(16, 185, 129, 0.92)' : 'rgba(24, 24, 27, 0.94)',
            color: '#ffffff',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            whiteSpace: 'nowrap',
          }}
        >
          {snap.online ? <Check size={13} /> : <WifiOff size={13} />}
          <span>{snap.online ? 'Back online' : 'Offline · Waiting for signal'}</span>
        </div>
      )}

      {showInstallBanner && (
        <aside
          aria-label="Install Andes Manager app"
          className="ck-pwa-install-banner"
          style={{
            position: 'fixed',
            left: 12,
            right: 12,
            bottom: 'calc(76px + env(safe-area-inset-bottom, 0px))',
            zIndex: 44,
            background: 'var(--ck-surface)',
            color: 'var(--ck-text)',
            border: '1px solid var(--ck-border-strong)',
            borderRadius: 14,
            padding: '10px 12px',
            boxShadow: 'var(--ck-shadow-lg)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontFamily: 'var(--ck-font)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img
              src="/pwa-192x192.png"
              alt=""
              width={32}
              height={32}
              style={{ borderRadius: 8, flexShrink: 0, display: 'block' }}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)', lineHeight: 1.2 }}>
                Install Andes Manager
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2, lineHeight: 1.25 }}>
                {snap.canInstall
                  ? 'Full-screen app on your home screen.'
                  : 'Tap Share, then Add to Home Screen.'}
              </div>
            </div>
            {snap.canInstall ? (
              <button
                type="button"
                onClick={handleInstall}
                className="ck-btn-primary"
                style={{ padding: '6px 10px', fontSize: 11.5, flexShrink: 0 }}
              >
                <Download size={12} /> Install
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowIosGuide((v) => !v)}
                className="ck-btn-secondary"
                style={{ padding: '6px 10px', fontSize: 11.5, flexShrink: 0 }}
              >
                <Share size={12} /> {showIosGuide ? 'Hide' : 'How'}
              </button>
            )}
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss install banner"
              className="ck-icon-btn"
              style={{ width: 28, height: 28, flexShrink: 0 }}
            >
              <X size={13} />
            </button>
          </div>
          {!snap.canInstall && showIosGuide && (
            <div
              style={{
                borderTop: '1px solid var(--ck-border)',
                paddingTop: 8,
                fontSize: 11.5,
                color: 'var(--ck-text-dim)',
                lineHeight: 1.45,
              }}
            >
              1. Tap the <strong>Share</strong> button in Safari&apos;s toolbar.<br />
              2. Scroll down and tap <strong>Add to Home Screen</strong>.<br />
              3. Tap <strong>Add</strong> to launch Andes Manager full screen.
            </div>
          )}
        </aside>
      )}
    </>
  );
}

export default function PwaStatusHost() {
  return (
    <ErrorBoundary fallbackLabel="App status">
      <PwaStatusInner />
    </ErrorBoundary>
  );
}
