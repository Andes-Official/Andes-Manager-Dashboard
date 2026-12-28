import React, { useEffect, useState } from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Map,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { auth, changeOwnPasswordSelf, db } from '../firebase';
import { logManagerActivity } from '../lib/staffActivityLog';
import { computeQrLabelMetrics, DEFAULT_QR_PRINT_DIMS, generateQrDataUrl, normalizeQrPrintDims } from '../lib/darkStore';
import {
  loadProfileQrPrintDims,
  QR_PRINT_PRESETS,
  readCachedQrPrintDims,
  saveProfileQrPrintDims,
} from '../lib/qrPrintSettings';
import { SlidingTabs } from './ui';

export default function ManagerSettingsModal({
  userUid = null,
  userEmail = '',
  isAdmin = false,
  isDeveloper = false,
  onClose,
  onPasswordChanged,
}) {
  // RBAC: Print Settings for ALL staff; Security & Password strictly Admin-only; Maps API Key strictly Developer-only.
  const canEditSecurity = Boolean(isAdmin);
  const canEditMaps = Boolean(isDeveloper);
  const [tab, setTab] = useState('print'); // 'print' | 'password' | 'maps'

  // Guard active tab if role changes live
  useEffect(() => {
    if (tab === 'password' && !canEditSecurity) setTab('print');
    if (tab === 'maps' && !canEditMaps) setTab('print');
  }, [tab, canEditSecurity, canEditMaps]);

  // Print Settings
  const [widthMm, setWidthMm] = useState(DEFAULT_QR_PRINT_DIMS.widthMm);
  const [heightMm, setHeightMm] = useState(DEFAULT_QR_PRINT_DIMS.heightMm);
  const [marginMm, setMarginMm] = useState(DEFAULT_QR_PRINT_DIMS.marginMm);
  const [sampleQr, setSampleQr] = useState('');
  const [printBusy, setPrintBusy] = useState(false);
  const [printNotice, setPrintNotice] = useState('');
  const [printError, setPrintError] = useState('');

  // Security & Password (Admin-only)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');

  // Maps & API Key (Developer-only)
  const [gmapsKey, setGmapsKey] = useState('');
  const [savedGmapsKey, setSavedGmapsKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [mapNotice, setMapNotice] = useState('');
  const [mapError, setMapError] = useState('');

  useEffect(() => {
    let alive = true;
    const cached = readCachedQrPrintDims(userUid);
    setWidthMm(cached.widthMm);
    setHeightMm(cached.heightMm);
    setMarginMm(cached.marginMm);

    loadProfileQrPrintDims(userUid).then((loaded) => {
      if (!alive) return;
      setWidthMm(loaded.widthMm);
      setHeightMm(loaded.heightMm);
      setMarginMm(loaded.marginMm);
    });
    generateQrDataUrl('A7K2', 240).then((url) => {
      if (alive) setSampleQr(url);
    });

    let unsubMap = () => {};
    if (canEditMaps) {
      unsubMap = onSnapshot(
        doc(db, 'store_settings', 'live_tracking'),
        (snap) => {
          if (!alive) return;
          const k = String(snap.data()?.googleMapsApiKey || '').trim();
          setSavedGmapsKey(k);
          setGmapsKey(k);
        },
        () => {}
      );
    }

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !printBusy && !pwBusy && !mapBusy) onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      alive = false;
      unsubMap();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [userUid, canEditMaps, onClose, printBusy, pwBusy, mapBusy]);

  const previewDims = normalizeQrPrintDims({ widthMm, heightMm, marginMm });
  const metrics = computeQrLabelMetrics(previewDims, 'A7K2');
  const scalePxPerMm = Math.min(144 / previewDims.widthMm, 144 / previewDims.heightMm);
  const boxW = Math.round(previewDims.widthMm * scalePxPerMm);
  const boxH = Math.round(previewDims.heightMm * scalePxPerMm);
  const padPx = Math.max(1, Math.round(previewDims.marginMm * scalePxPerMm));
  const qrPx = Math.max(24, Math.round(metrics.qrMm * scalePxPerMm));
  const codePx = Math.max(10, Math.round(metrics.fontPt * 0.3528 * scalePxPerMm));

  const applyPreset = (p) => {
    setWidthMm(p.widthMm);
    setHeightMm(p.heightMm);
    setMarginMm(p.marginMm);
    setPrintNotice('');
    setPrintError('');
  };

  const handleSavePrint = async (e) => {
    e.preventDefault();
    setPrintError('');
    setPrintNotice('');
    setPrintBusy(true);
    try {
      const saved = await saveProfileQrPrintDims({ widthMm, heightMm, marginMm }, userUid);
      setWidthMm(saved.widthMm);
      setHeightMm(saved.heightMm);
      setMarginMm(saved.marginMm);
      setPrintNotice(`Saved ${saved.widthMm} × ${saved.heightMm} mm (${saved.marginMm} mm margin) to your profile.`);
      logManagerActivity(db, auth, {
        action: 'print_settings_updated',
        details: `Saved QR print dimensions ${saved.widthMm}×${saved.heightMm} mm (margin ${saved.marginMm} mm)`,
        metadata: saved,
      });
    } catch (err) {
      setPrintError(err?.message || 'Could not save print settings.');
    } finally {
      setPrintBusy(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (!canEditSecurity) return;
    setPwError('');
    if (!currentPassword) return setPwError('Enter your current password.');
    if (newPassword.length < 6) return setPwError('New password must be at least 6 characters.');
    if (newPassword === currentPassword) return setPwError('New password must be different from your current password.');
    if (newPassword !== confirmPassword) return setPwError('New password and confirmation do not match.');

    setPwBusy(true);
    try {
      await changeOwnPasswordSelf({ currentPassword, newPassword });
      onPasswordChanged?.(
        'Your password was changed. For security, all active sessions were signed out. Please sign in with your new password.'
      );
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setPwError('Current password is incorrect.');
      } else if (code === 'auth/too-many-requests') {
        setPwError('Too many attempts. Wait a moment and try again.');
      } else if (code === 'auth/requires-recent-login') {
        setPwError('Please sign out and sign back in before changing your password.');
      } else {
        setPwError(err?.message || 'Could not update password. Please try again.');
      }
      setPwBusy(false);
    }
  };

  const handleSaveMapsKey = async (e) => {
    e.preventDefault();
    if (!canEditMaps || mapBusy) return;
    setMapBusy(true);
    setMapError('');
    setMapNotice('');
    try {
      const trimmed = gmapsKey.trim();
      await setDoc(
        doc(db, 'store_settings', 'live_tracking'),
        {
          googleMapsApiKey: trimmed,
          updatedAt: serverTimestamp(),
          updatedBy: userEmail || userUid || 'developer',
        },
        { merge: true }
      );
      setSavedGmapsKey(trimmed);
      setMapNotice(
        trimmed
          ? 'Google Maps API key saved.'
          : 'Google Maps API key cleared. Free Esri / OpenStreetMap tiles are active.'
      );
      logManagerActivity(db, auth, {
        action: 'maps_settings_updated',
        details: trimmed ? 'Updated Google Maps API key' : 'Cleared Google Maps API key (using free Esri/OSM)',
      });
    } catch (err) {
      setMapError(err?.message || 'Could not save Google Maps API key.');
    } finally {
      setMapBusy(false);
    }
  };

  const busy = printBusy || pwBusy || mapBusy;

  const settingsTabs = [
    { id: 'print', label: 'Print Settings', icon: SlidersHorizontal },
    ...(canEditSecurity ? [{ id: 'password', label: 'Security & Password', icon: KeyRound }] : []),
    ...(canEditMaps ? [{ id: 'maps', label: 'Maps API Key', icon: Map }] : []),
  ];

  return (
    <div
      className="ck-modal-wrap"
      onClick={() => !busy && onClose?.()}
    >
      <div className="ck-overlay" />
      <div
        className="ck-modal-card"
        style={{ maxWidth: 510 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-surface-2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--ck-accent-soft)',
                border: '1px solid var(--ck-accent-border)',
                color: 'var(--ck-accent-2)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Settings size={17} />
            </span>
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>Settings</div>
              {userEmail && <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{userEmail}</div>}
            </div>
          </div>
          <button
            type="button"
            className="ck-icon-btn"
            disabled={busy}
            onClick={() => onClose?.()}
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        {settingsTabs.length > 1 && (
          <div style={{ padding: '12px 20px 0' }}>
            <SlidingTabs
              tabs={settingsTabs}
              activeId={tab}
              onChange={setTab}
              layoutId="settings-modal-tabs"
            />
          </div>
        )}

        {/* Print Tab (All Staff) */}
        {tab === 'print' && (
          <form onSubmit={handleSavePrint} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
            <p style={{ margin: 0, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
              Default thermal sticker size is <strong className="tabular" style={{ color: 'var(--ck-text)' }}>60 × 60 mm</strong> (1 mm margin). Supports <span className="tabular">45–80 mm</span> rolls and persists across logins.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {QR_PRINT_PRESETS.map((p) => {
                const active = Number(widthMm) === p.widthMm && Number(heightMm) === p.heightMm && Number(marginMm) === p.marginMm;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => applyPreset(p)}
                    className={active ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ padding: '5px 10px', fontSize: 11.5 }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>WIDTH (MM)</label>
                <input className="ck-input tabular" type="number" min={45} max={80} step="1" value={widthMm} onChange={(e) => setWidthMm(e.target.value)} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>HEIGHT (MM)</label>
                <input className="ck-input tabular" type="number" min={45} max={80} step="1" value={heightMm} onChange={(e) => setHeightMm(e.target.value)} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>MARGIN (MM)</label>
                <input className="ck-input tabular" type="number" min={0} max={10} step="0.5" value={marginMm} onChange={(e) => setMarginMm(e.target.value)} />
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                padding: 14,
                borderRadius: 12,
                border: '1px dashed var(--ck-border-strong)',
                background: 'var(--ck-surface-2)',
              }}
            >
              <div
                style={{
                  width: boxW,
                  height: boxH,
                  padding: padPx,
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 4,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                {sampleQr && <img src={sampleQr} alt="Sample QR" style={{ width: qrPx, height: qrPx, objectFit: 'contain' }} />}
                <span style={{ fontSize: codePx, lineHeight: 1, fontFamily: 'monospace', fontWeight: 900, color: '#000' }}>A7K2</span>
              </div>
            </div>
            {printNotice && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', fontWeight: 600 }}>
                <CheckCircle2 size={14} /> {printNotice}
              </div>
            )}
            {printError && (
              <div style={{ padding: '9px 11px', borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', fontWeight: 600 }}>
                {printError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <button type="button" className="ck-btn-secondary" onClick={() => applyPreset(DEFAULT_QR_PRINT_DIMS)}>
                <RotateCcw size={13} /> Reset 60×60
              </button>
              <button type="submit" className="ck-btn-primary" disabled={printBusy}>
                {printBusy ? 'Saving…' : 'Save Print Settings'}
              </button>
            </div>
          </form>
        )}

        {/* Security & Password Tab (Strictly Admin-only) */}
        {tab === 'password' && canEditSecurity && (
          <form onSubmit={handleChangePassword} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
            <div
              style={{
                display: 'flex',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--ck-warn-soft)',
                border: '1px solid var(--ck-warn-border)',
                color: 'var(--ck-warn)',
                fontSize: 11.5,
                fontWeight: 600,
                lineHeight: 1.45,
              }}
            >
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Changing your password immediately signs out <strong>all active sessions</strong> across Manager and Admin portals. You will need to sign back in with the new password.
              </span>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>CURRENT PASSWORD</label>
              <div style={{ position: 'relative' }}>
                <input
                  className="ck-input"
                  type={showCurrent ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  style={{ paddingRight: 36 }}
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((v) => !v)}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'transparent', color: 'var(--ck-text-dim)', cursor: 'pointer' }}
                  aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                >
                  {showCurrent ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>NEW PASSWORD</label>
              <div style={{ position: 'relative' }}>
                <input
                  className="ck-input"
                  type={showNew ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="At least 6 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  style={{ paddingRight: 36 }}
                />
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'transparent', color: 'var(--ck-text-dim)', cursor: 'pointer' }}
                  aria-label={showNew ? 'Hide new password' : 'Show new password'}
                >
                  {showNew ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5 }}>CONFIRM NEW PASSWORD</label>
              <input
                className="ck-input"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </div>
            {pwError && (
              <div style={{ padding: '9px 11px', borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', fontWeight: 600 }}>
                {pwError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
              <button type="submit" className="ck-btn-primary" disabled={pwBusy}>
                <Lock size={13} /> {pwBusy ? 'Updating…' : 'Update Password & Sign Out'}
              </button>
            </div>
          </form>
        )}

        {/* Maps & API Key Tab (Strictly Developer-only — hidden even from non-dev Admins) */}
        {tab === 'maps' && canEditMaps && (
          <form onSubmit={handleSaveMapsKey} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--ck-accent-soft)',
                border: '1px solid var(--ck-accent-border)',
                color: 'var(--ck-text)',
                fontSize: 11.5,
                lineHeight: 1.45,
              }}
            >
              <strong>Google Maps API Key (Developer Only)</strong> · Status:{' '}
              <strong style={{ color: 'var(--ck-accent-2)' }}>{savedGmapsKey ? 'Configured' : 'Free Esri / OSM Active'}</strong>
              <div style={{ marginTop: 4, color: 'var(--ck-text-dim)' }}>
                All maps work out of the box with zero API key. Add a Google Maps key only if you want Google Road / Satellite / Traffic layers.
              </div>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                className="ck-input"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                value={gmapsKey}
                onChange={(e) => setGmapsKey(e.target.value)}
                placeholder="AIzaSy... (leave blank to use free maps)"
                style={{ paddingRight: 36, fontFamily: 'ui-monospace, monospace' }}
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'transparent', color: 'var(--ck-text-dim)', cursor: 'pointer' }}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {mapNotice && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', fontWeight: 600 }}>
                <CheckCircle2 size={14} /> {mapNotice}
              </div>
            )}
            {mapError && (
              <div style={{ padding: '9px 11px', borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', fontWeight: 600 }}>
                {mapError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {savedGmapsKey && (
                <button type="button" className="ck-btn-secondary" disabled={mapBusy} onClick={() => setGmapsKey('')}>
                  Clear Key
                </button>
              )}
              <button type="submit" className="ck-btn-primary" disabled={mapBusy}>
                {mapBusy ? 'Saving…' : 'Save Map Settings'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
