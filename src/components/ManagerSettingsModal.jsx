import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Map,
  Moon,
  RotateCcw,
  Settings,
  Share,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import { auth, changeOwnPasswordSelf, db } from '../firebase';
import { useConsoleNotice } from '../context/ConsoleNoticeContext';
import { useConsolePreferences } from '../context/ConsolePreferencesContext';
import { useScreenLock } from '../context/ScreenLockContext';
import { getShortcutLabels } from '../lib/platformShortcuts';
import { isValidPin, LOCK_TIMEOUT_OPTIONS } from '../lib/screenLock';
import { logManagerActivity } from '../lib/staffActivityLog';
import { computeQrLabelMetrics, DEFAULT_QR_PRINT_DIMS, generateQrDataUrl, normalizeQrPrintDims } from '../lib/darkStore';
import {
  loadProfileQrPrintDims,
  QR_PRINT_PRESETS,
  readCachedQrPrintDims,
  saveProfileQrPrintDims,
  subscribeQrPrintDimsEvent,
} from '../lib/qrPrintSettings';
import { SlidingTabs } from './ui';
import { useOverlayEscape } from '../lib/overlayStack';
import { getPwaSnapshot, promptPwaInstall, subscribePwa } from '../lib/pwa';

export default function ManagerSettingsModal({
  userUid = null,
  userEmail = '',
  isAdmin = false,
  isDeveloper = false,
  theme = 'dark',
  initialTab = 'print',
  onToggleTheme,
  onClose,
  onPasswordChanged,
}) {
  const { notify } = useConsoleNotice();
  const { showMetricFormulas, setShowMetricFormulas } = useConsolePreferences();
  const {
    isEnabled: isLockEnabled,
    timeoutSeconds: activeLockTimeout,
    enableOrUpdatePin,
    updateTimeout,
    disablePin,
    lockNow,
  } = useScreenLock();
  const shortcuts = getShortcutLabels();

  // RBAC: Print / Preferences / Lock for ALL staff; Security & Password strictly Admin-only; Maps API Key strictly Developer-only.
  const canEditSecurity = Boolean(isAdmin);
  const canEditMaps = Boolean(isDeveloper);
  const validTabs = ['print', 'prefs', 'lock', ...(canEditSecurity ? ['password'] : []), ...(canEditMaps ? ['maps'] : [])];
  const [tab, setTab] = useState(() => (validTabs.includes(initialTab) ? initialTab : 'print'));

  useEffect(() => {
    if (initialTab && validTabs.includes(initialTab)) {
      setTab(initialTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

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

  // Screen Lock
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinTimeout, setPinTimeout] = useState(activeLockTimeout);
  const [pinDisableInput, setPinDisableInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState('');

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
  const gmapsDirtyRef = useRef(false);
  const printDirtyRef = useRef(false);
  const [showKey, setShowKey] = useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [mapNotice, setMapNotice] = useState('');
  const [mapError, setMapError] = useState('');
  const [pwaSnap, setPwaSnap] = useState(() => getPwaSnapshot());

  useEffect(() => subscribePwa(setPwaSnap), []);

  useEffect(() => {
    setPinTimeout(activeLockTimeout);
  }, [activeLockTimeout]);

  useOverlayEscape(!(printBusy || pwBusy || mapBusy || pinBusy), () => onClose?.());

  useEffect(() => {
    let alive = true;
    const cached = readCachedQrPrintDims(userUid);
    if (!printDirtyRef.current) {
      setWidthMm(cached.widthMm);
      setHeightMm(cached.heightMm);
      setMarginMm(cached.marginMm);
    }

    loadProfileQrPrintDims(userUid).then((loaded) => {
      if (!alive || printDirtyRef.current) return;
      setWidthMm(loaded.widthMm);
      setHeightMm(loaded.heightMm);
      setMarginMm(loaded.marginMm);
    });
    const unsubQrDims = subscribeQrPrintDimsEvent(userUid, (nextDims) => {
      if (!alive || printDirtyRef.current) return;
      setWidthMm(nextDims.widthMm);
      setHeightMm(nextDims.heightMm);
      setMarginMm(nextDims.marginMm);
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
          if (!gmapsDirtyRef.current) setGmapsKey(k);
        },
        () => {},
      );
    }

    return () => {
      alive = false;
      unsubQrDims();
      unsubMap();
    };
  }, [userUid, canEditMaps]);

  const previewDims = normalizeQrPrintDims({ widthMm, heightMm, marginMm });
  const metrics = computeQrLabelMetrics(previewDims, 'A7K2');
  const scalePxPerMm = Math.min(144 / previewDims.widthMm, 144 / previewDims.heightMm);
  const boxW = Math.round(previewDims.widthMm * scalePxPerMm);
  const boxH = Math.round(previewDims.heightMm * scalePxPerMm);
  const padPx = Math.max(1, Math.round(previewDims.marginMm * scalePxPerMm));
  const qrPx = Math.max(24, Math.round(metrics.qrMm * scalePxPerMm));
  const codePx = Math.max(10, Math.round(metrics.fontPt * 0.3528 * scalePxPerMm));

  const applyPreset = (p) => {
    printDirtyRef.current = true;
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
      printDirtyRef.current = false;
      setWidthMm(saved.widthMm);
      setHeightMm(saved.heightMm);
      setMarginMm(saved.marginMm);
      setPrintNotice(`Saved ${saved.widthMm} × ${saved.heightMm} mm (${saved.marginMm} mm margin).`);
      notify.success('Print settings saved', { message: `${saved.widthMm} × ${saved.heightMm} mm (${saved.marginMm} mm margin)` });
      logManagerActivity(db, auth, {
        action: 'print_settings_updated',
        details: `Saved QR print dimensions ${saved.widthMm}×${saved.heightMm} mm (margin ${saved.marginMm} mm)`,
        metadata: saved,
      });
    } catch (err) {
      setPrintError(err?.message || 'Could not save print settings.');
      notify.error(err, { code: 'ANDES-FS-500', title: 'Could not save print settings', action: 'print_settings_updated' });
    } finally {
      setPrintBusy(false);
    }
  };

  const handleSavePin = async (e) => {
    e.preventDefault();
    setPinError('');
    if (!isValidPin(pinInput)) {
      setPinError('Enter a 4-digit numeric PIN.');
      return;
    }
    if (pinInput !== pinConfirm) {
      setPinError('PIN confirmation does not match.');
      return;
    }
    setPinBusy(true);
    try {
      await enableOrUpdatePin(pinInput, pinTimeout);
      setPinInput('');
      setPinConfirm('');
      notify.success(isLockEnabled ? 'Screen lock PIN updated' : 'Screen lock enabled', {
        message: Number(pinTimeout) > 0 ? `Auto-locks after ${Math.round(Number(pinTimeout) / 60)} min idle.` : 'Manual lock only.',
      });
    } catch (err) {
      setPinError(err?.message || 'Could not save PIN.');
      notify.error(err, { code: 'ANDES-LOCK-403', title: 'Could not save screen lock PIN', action: 'screen_lock_save' });
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisablePin = async () => {
    setPinError('');
    setPinBusy(true);
    try {
      await disablePin(pinDisableInput);
      setPinDisableInput('');
      notify.success('Screen lock disabled');
    } catch (err) {
      setPinError(err?.message || 'Could not disable lock.');
      notify.error(err, { code: 'ANDES-LOCK-403', title: 'Could not disable screen lock', action: 'screen_lock_disable' });
    } finally {
      setPinBusy(false);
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
        'Your password was changed. For security, all active sessions were signed out. Please sign in with your new password.',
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
      notify.error(err, { title: 'Password change failed', action: 'change_password' });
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
        { merge: true },
      );
      setSavedGmapsKey(trimmed);
      gmapsDirtyRef.current = false;
      const msg = trimmed
        ? 'Google Maps API key saved.'
        : 'Google Maps API key cleared. Free Esri basemaps are active.';
      setMapNotice(msg);
      notify.success('Map settings saved', { message: msg });
      logManagerActivity(db, auth, {
        action: 'maps_settings_updated',
        details: trimmed ? 'Updated Google Maps API key' : 'Cleared Google Maps API key (free Esri active)',
      });
    } catch (err) {
      setMapError(err?.message || 'Could not save Google Maps API key.');
      notify.error(err, { code: 'ANDES-FS-500', title: 'Could not save map settings', action: 'maps_settings_updated' });
    } finally {
      setMapBusy(false);
    }
  };

  const busy = printBusy || pwBusy || mapBusy || pinBusy;

  const settingsTabs = [
    { id: 'print', label: 'Print', icon: SlidersHorizontal },
    { id: 'prefs', label: 'Preferences', icon: Settings },
    { id: 'lock', label: 'Screen Lock', icon: Shield },
    ...(canEditSecurity ? [{ id: 'password', label: 'Password', icon: KeyRound }] : []),
    ...(canEditMaps ? [{ id: 'maps', label: 'Maps Key', icon: Map }] : []),
  ];

  const labelStyle = {
    display: 'block',
    fontSize: 10.5,
    fontWeight: 700,
    letterSpacing: '0.04em',
    color: 'var(--ck-text-muted)',
    marginBottom: 5,
    textTransform: 'uppercase',
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="ck-modal-wrap" style={{ zIndex: 9680 }} onClick={() => !busy && onClose?.()}>
      <div className="ck-overlay" />
      <div
        className="ck-modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-rail)',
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

        <div style={{ padding: '12px 20px 0' }}>
          <SlidingTabs
            tabs={settingsTabs}
            activeId={tab}
            onChange={setTab}
            layoutId="mgr-settings-modal-tabs"
          />
        </div>

        {/* Print Tab */}
        {tab === 'print' && (
          <form onSubmit={handleSavePrint} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
            <p style={{ margin: 0, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
              Default thermal sticker size is <strong className="tabular" style={{ color: 'var(--ck-text)' }}>60 × 60 mm</strong> (1 mm margin). Supports <span className="tabular">45–80 mm</span> rolls and syncs across logins.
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
                <label style={labelStyle}>Width (mm)</label>
                <input className="ck-input tabular" type="number" min={45} max={80} step="1" value={widthMm} onChange={(e) => { printDirtyRef.current = true; setWidthMm(e.target.value); }} />
              </div>
              <div>
                <label style={labelStyle}>Height (mm)</label>
                <input className="ck-input tabular" type="number" min={45} max={80} step="1" value={heightMm} onChange={(e) => { printDirtyRef.current = true; setHeightMm(e.target.value); }} />
              </div>
              <div>
                <label style={labelStyle}>Margin (mm)</label>
                <input className="ck-input tabular" type="number" min={0} max={10} step="0.5" value={marginMm} onChange={(e) => { printDirtyRef.current = true; setMarginMm(e.target.value); }} />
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
                data-preserve-theme="true"
                style={{
                  width: boxW,
                  height: boxH,
                  padding: padPx,
                  background: '#ffffff',
                  border: '1px solid #d4d4d8',
                  borderRadius: 4,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                {sampleQr && <img src={sampleQr} alt="Sample QR" style={{ width: qrPx, height: qrPx, objectFit: 'contain' }} />}
                <span style={{ fontSize: codePx, lineHeight: 1, fontFamily: 'monospace', fontWeight: 900, color: '#000000' }}>A7K2</span>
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

        {/* Preferences Tab */}
        {tab === 'prefs' && (
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>Metric formula eyes</div>
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                  Show clickable calculation guides on KPI cards for this session.
                </div>
              </div>
              <button
                type="button"
                className={showMetricFormulas ? 'ck-btn-primary' : 'ck-btn-secondary'}
                onClick={() => setShowMetricFormulas(!showMetricFormulas)}
              >
                {showMetricFormulas ? <Eye size={13} /> : <EyeOff size={13} />}
                {showMetricFormulas ? 'Shown' : 'Hidden'}
              </button>
            </div>

            {onToggleTheme && (
              <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>Appearance</div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                    {theme === 'dark' ? 'Graphite dark mode active.' : 'Gallery light mode active.'}
                  </div>
                </div>
                <button type="button" className="ck-btn-secondary" onClick={onToggleTheme}>
                  {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
                  {theme === 'dark' ? 'Light' : 'Dark'}
                </button>
              </div>
            )}

            <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--ck-text)' }}>
                    <Smartphone size={14} style={{ color: 'var(--ck-accent-2)' }} />
                    <span>Mobile App (PWA)</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                    {pwaSnap.installed
                      ? 'Installed and running in standalone app mode.'
                      : pwaSnap.canInstall
                        ? 'Install Andes Manager on your phone or tablet home screen.'
                        : pwaSnap.ios
                          ? 'In Safari, tap Share and choose Add to Home Screen.'
                          : 'Use your browser menu and tap Install app or Add to Home screen.'}
                  </div>
                </div>
                {pwaSnap.installed ? (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '4px 9px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 700,
                      background: 'var(--ck-accent-soft)',
                      border: '1px solid var(--ck-accent-border)',
                      color: 'var(--ck-accent-2)',
                      flexShrink: 0,
                    }}
                  >
                    <CheckCircle2 size={12} /> Installed
                  </span>
                ) : pwaSnap.canInstall ? (
                  <button
                    type="button"
                    className="ck-btn-primary"
                    onClick={() => promptPwaInstall()}
                    style={{ flexShrink: 0 }}
                  >
                    <Download size={13} /> Install
                  </button>
                ) : pwaSnap.ios ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--ck-text-dim)', flexShrink: 0 }}>
                    <Share size={12} /> Share
                  </span>
                ) : null}
              </div>
            </div>

            <div className="ck-bento" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>Global search shortcut</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {shortcuts.searchKeys.map((k) => <kbd key={k} className="ck-kbd">{k}</kbd>)}
              </span>
            </div>
          </div>
        )}

        {/* Screen Lock Tab */}
        {tab === 'lock' && (
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <form onSubmit={handleSavePin} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={labelStyle}>{isLockEnabled ? 'New 4-digit PIN' : '4-digit PIN'}</label>
                  <input
                    className="ck-input tabular"
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="••••"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    style={{ textAlign: 'center', fontFamily: 'monospace', fontSize: 16, letterSpacing: '0.35em' }}
                    required
                  />
                </div>
                <div>
                  <label style={labelStyle}>Confirm PIN</label>
                  <input
                    className="ck-input tabular"
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="••••"
                    value={pinConfirm}
                    onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    style={{ textAlign: 'center', fontFamily: 'monospace', fontSize: 16, letterSpacing: '0.35em' }}
                    required
                  />
                </div>
              </div>

              <div>
                <label style={labelStyle}>Auto-lock after inactivity</label>
                <select
                  className="ck-input"
                  value={pinTimeout}
                  onChange={(e) => {
                    const secs = Number(e.target.value);
                    setPinTimeout(secs);
                    if (isLockEnabled) updateTimeout(secs);
                  }}
                >
                  {LOCK_TIMEOUT_OPTIONS.map((opt) => (
                    <option key={opt.seconds} value={opt.seconds}>{opt.label}</option>
                  ))}
                </select>
              </div>

              {pinError && (
                <div style={{ padding: '9px 11px', borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
                  {pinError}
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                {isLockEnabled ? (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    onClick={() => {
                      onClose?.();
                      lockNow('manual');
                    }}
                  >
                    <Lock size={13} /> Lock Now
                  </button>
                ) : (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                    Shortcut:
                    {shortcuts.lockKeys.map((key) => <kbd key={key} className="ck-kbd">{key}</kbd>)}
                  </span>
                )}
                <button type="submit" className="ck-btn-primary" disabled={pinBusy}>
                  {pinBusy ? 'Saving…' : isLockEnabled ? 'Update PIN' : 'Enable Screen Lock'}
                </button>
              </div>
            </form>

            {isLockEnabled && (
              <div className="ck-bento" style={{ padding: 14, background: 'var(--ck-surface-2)' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-text)', marginBottom: 8 }}>
                  Disable Screen Lock
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {!isDeveloper && (
                    <input
                      className="ck-input tabular"
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      placeholder="Current PIN"
                      value={pinDisableInput}
                      onChange={(e) => setPinDisableInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      style={{ width: 132, textAlign: 'center', fontFamily: 'monospace', letterSpacing: '0.25em' }}
                    />
                  )}
                  <button type="button" className="ck-btn-secondary" disabled={pinBusy || (!isDeveloper && pinDisableInput.length < 4)} onClick={handleDisablePin}>
                    {isDeveloper ? 'Disable (Developer Bypass)' : 'Disable Lock'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Security & Password Tab (Admin-only) */}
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
                Changing your password immediately signs out <strong>all active sessions</strong> across Manager and Admin portals. Sign back in with your new password afterwards.
              </span>
            </div>
            <div>
              <label style={labelStyle}>Current Password</label>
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
              <label style={labelStyle}>New Password</label>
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
              <label style={labelStyle}>Confirm New Password</label>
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

        {/* Maps & API Key Tab (Developer-only) */}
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
              <strong style={{ color: 'var(--ck-accent-2)' }}>{savedGmapsKey ? 'Configured' : 'Free Esri Active'}</strong>
              <div style={{ marginTop: 4, color: 'var(--ck-text-dim)' }}>
                All maps work out of the box with zero API key using theme-matched Esri tiles. Add a key only if you want Google Road / Satellite / Traffic.
              </div>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                className="ck-input"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                value={gmapsKey}
                onChange={(e) => { gmapsDirtyRef.current = true; setGmapsKey(e.target.value); }}
                placeholder="AIzaSy... (leave blank for free Esri maps)"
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
                <button type="button" className="ck-btn-secondary" disabled={mapBusy} onClick={() => { gmapsDirtyRef.current = true; setGmapsKey(''); }}>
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
    </div>,
    document.body,
  );
}
