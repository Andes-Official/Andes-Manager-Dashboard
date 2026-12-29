import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

const CURRENT_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? String(__APP_BUILD_ID__) : '';

export default function DeployUpdateBanner() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [nextBuildId, setNextBuildId] = useState('');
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
        if (alive && data?.buildId && String(data.buildId) !== CURRENT_BUILD_ID) {
          setNextBuildId(String(data.buildId));
          setUpdateAvailable(true);
        }
      } catch {
        // Ignore transient network hiccups during deploy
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

  const buildTooltip =
    CURRENT_BUILD_ID && nextBuildId
      ? `Build ${CURRENT_BUILD_ID} -> ${nextBuildId}`
      : CURRENT_BUILD_ID
        ? `Current build ${CURRENT_BUILD_ID}`
        : 'Reload to load latest build';

  return (
    <div
      role="status"
      title={buildTooltip}
      style={{
        position: 'fixed',
        bottom: 16,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 10000,
        width: 'min(94vw, 560px)',
        background: '#121214',
        color: '#f4f4f5',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        borderRadius: 16,
        padding: '12px 14px',
        boxShadow: '0 22px 54px rgba(0, 0, 0, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
        fontFamily: 'var(--ck-font)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 240px', minWidth: 0 }}>
        <RefreshCw size={15} className={reloading ? 'spin' : ''} style={{ color: '#1390f1', flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600, color: '#ffffff' }}>
            <span>{reloading ? 'Updating Manager Cockpit…' : 'New version available'}</span>
            {nextBuildId && (
              <span
                style={{
                  borderRadius: 5,
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: '#09090b',
                  padding: '1px 6px',
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 10,
                  color: '#d4d4d8',
                }}
              >
                {CURRENT_BUILD_ID ? `${CURRENT_BUILD_ID} -> ` : ''}{nextBuildId}
              </span>
            )}
          </div>
          <div style={{ fontSize: 11, color: '#a1a1aa', marginTop: 2 }}>
            Your session stays signed in. Refresh when ready.
          </div>
        </div>
      </div>
      {!reloading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            title={buildTooltip}
            onClick={() => {
              setReloading(true);
              window.location.reload();
            }}
            style={{
              background: '#1390f1',
              color: '#ffffff',
              border: 'none',
              borderRadius: 10,
              padding: '7px 12px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <RefreshCw size={12} /> Refresh now
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss update notice"
            style={{
              background: 'transparent',
              color: '#a1a1aa',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              borderRadius: 9,
              padding: '6px 8px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
