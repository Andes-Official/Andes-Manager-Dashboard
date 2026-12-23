import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

/* global __APP_BUILD_ID__ */
const CURRENT_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : '';

export default function DeployUpdateBanner() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const lastCheckRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let alive = true;

    const checkVersion = async (minGapMs = 25000) => {
      if (!CURRENT_BUILD_ID || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastCheckRef.current < minGapMs) return;
      lastCheckRef.current = now;
      try {
        const res = await fetch(`/version.json?t=${now}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (alive && data?.buildId && String(data.buildId) !== String(CURRENT_BUILD_ID)) {
          setUpdateAvailable(true);
        }
      } catch {
        // Ignore offline/deploy-in-flight network blips
      }
    };

    const onDeployEvent = (e) => {
      if (!alive) return;
      setUpdateAvailable(true);
      setDismissed(false);
      if (e?.detail?.reloading) setReloading(true);
    };

    const onVisible = () => checkVersion(30000);
    const interval = window.setInterval(() => checkVersion(55000), 60000);
    window.addEventListener('andes:deploy-update', onDeployEvent);
    document.addEventListener('visibilitychange', onVisible);

    // Light check after initial settle
    const initial = window.setTimeout(() => checkVersion(0), 4000);

    return () => {
      alive = false;
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener('andes:deploy-update', onDeployEvent);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (!updateAvailable || (dismissed && !reloading)) return null;

  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 10000,
        width: 'min(94vw, 560px)',
        background: '#0b1329',
        color: '#f8fafc',
        border: '1px solid #3b82f6',
        borderRadius: 12,
        padding: '10px 14px',
        boxShadow: '0 14px 36px rgba(11, 19, 41, 0.38)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, flex: '1 1 240px', minWidth: 0 }}>
        <RefreshCw size={15} className={reloading ? 'spin' : ''} style={{ color: '#93c5fd', flexShrink: 0 }} />
        <span style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.35 }}>
          {reloading
            ? 'New update deployed, refreshing safely. Your login stays active.'
            : 'A new version of Andes Manager Portal is live. Your login and work are safe.'}
        </span>
      </div>
      {!reloading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            onClick={() => {
              setReloading(true);
              window.location.reload();
            }}
            style={{
              background: '#2563eb',
              color: '#ffffff',
              border: 'none',
              borderRadius: 8,
              padding: '6px 11px',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Refresh Now
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Later"
            style={{
              background: 'transparent',
              color: '#93c5fd',
              border: '1px solid rgba(147, 197, 253, 0.35)',
              borderRadius: 8,
              padding: '5px 8px',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
            }}
          >
            <X size={12} /> Later
          </button>
        </div>
      )}
    </div>
  );
}
