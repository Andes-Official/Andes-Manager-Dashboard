import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Loader2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { computeQrLabelMetrics, DEFAULT_QR_PRINT_DIMS, generateQrDataUrl, normalizeQrPrintDims } from '../lib/darkStore';
import {
  loadProfileQrPrintDims,
  QR_PRINT_PRESETS,
  readCachedQrPrintDims,
  saveProfileQrPrintDims,
} from '../lib/qrPrintSettings';
import { useOverlayEscape } from '../lib/overlayStack';

export default function PrintSettingsModal({ userUid = null, userEmail = '', onClose }) {
  const [widthMm, setWidthMm] = useState(DEFAULT_QR_PRINT_DIMS.widthMm);
  const [heightMm, setHeightMm] = useState(DEFAULT_QR_PRINT_DIMS.heightMm);
  const [marginMm, setMarginMm] = useState(DEFAULT_QR_PRINT_DIMS.marginMm);
  const [sampleQr, setSampleQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [error, setError] = useState('');

  useOverlayEscape(!busy, () => onClose?.());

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
    generateQrDataUrl('A7K2', 260).then((url) => {
      if (alive) setSampleQr(url);
    });

    return () => {
      alive = false;
    };
  }, [userUid]);

  const previewDims = normalizeQrPrintDims({ widthMm, heightMm, marginMm });
  const metrics = computeQrLabelMetrics(previewDims, 'A7K2');
  const scalePxPerMm = Math.min(168 / previewDims.widthMm, 168 / previewDims.heightMm);
  const boxW = Math.round(previewDims.widthMm * scalePxPerMm);
  const boxH = Math.round(previewDims.heightMm * scalePxPerMm);
  const padPx = Math.max(1, Math.round(previewDims.marginMm * scalePxPerMm));
  const qrPx = Math.max(24, Math.round(metrics.qrMm * scalePxPerMm));
  const codePx = Math.max(10, Math.round(metrics.fontPt * 0.3528 * scalePxPerMm));

  const applyPreset = (preset) => {
    setWidthMm(preset.widthMm);
    setHeightMm(preset.heightMm);
    setMarginMm(preset.marginMm);
    setSavedNotice('');
    setError('');
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');
    setSavedNotice('');
    setBusy(true);
    try {
      const saved = await saveProfileQrPrintDims({ widthMm, heightMm, marginMm }, userUid);
      setWidthMm(saved.widthMm);
      setHeightMm(saved.heightMm);
      setMarginMm(saved.marginMm);
      setSavedNotice(`Saved ${saved.widthMm} × ${saved.heightMm} mm (${saved.marginMm} mm margin) to your profile.`);
    } catch (err) {
      setError(err?.message || 'Could not save print settings to your profile.');
    } finally {
      setBusy(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="ck-modal-wrap" style={{ zIndex: 9950 }} onClick={() => !busy && onClose?.()}>
      <div className="ck-overlay" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Default QR Print Settings"
        className="ck-modal-card"
        style={{ width: '100%', maxWidth: 460, overflow: 'hidden' }}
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
              <SlidersHorizontal size={16} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>Default QR Print Settings</div>
              {userEmail && (
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Saved for {userEmail}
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

        <form onSubmit={handleSave} style={{ padding: 20 }}>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
            Default printer size is <strong style={{ color: 'var(--ck-text)' }}>60 × 60 mm</strong> (1 mm margin). Any change you save stays set on your profile across logins.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
            {QR_PRINT_PRESETS.map((p) => {
              const active =
                Number(widthMm) === p.widthMm &&
                Number(heightMm) === p.heightMm &&
                Number(marginMm) === p.marginMm;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="ck-btn-secondary"
                  style={{
                    padding: '5px 10px',
                    fontSize: 11,
                    ...(active
                      ? {
                          background: 'var(--ck-accent-soft)',
                          borderColor: 'var(--ck-accent)',
                          color: 'var(--ck-accent-2)',
                        }
                      : {}),
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 14 }}>
            <div>
              <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>Width (mm)</label>
              <input
                className="ck-input"
                type="number"
                step="1"
                min={45}
                max={80}
                value={widthMm}
                onChange={(e) => {
                  setWidthMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ width: '100%', margin: 0, fontVariantNumeric: 'tabular-nums' }}
                required
              />
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>Height (mm)</label>
              <input
                className="ck-input"
                type="number"
                step="1"
                min={45}
                max={80}
                value={heightMm}
                onChange={(e) => {
                  setHeightMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ width: '100%', margin: 0, fontVariantNumeric: 'tabular-nums' }}
                required
              />
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: 4, fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-muted)' }}>Margin (mm)</label>
              <input
                className="ck-input"
                type="number"
                step="0.5"
                min={0}
                max={10}
                value={marginMm}
                onChange={(e) => {
                  setMarginMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ width: '100%', margin: 0, fontVariantNumeric: 'tabular-nums' }}
                required
              />
            </div>
          </div>

          <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 14 }}>
            <div
              data-preserve-theme="true"
              style={{
                width: boxW,
                height: boxH,
                padding: padPx,
                background: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: Math.max(1, Math.round(metrics.gapMm * scalePxPerMm)),
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.16)',
                overflow: 'hidden',
              }}
            >
              {sampleQr ? (
                <img
                  src={sampleQr}
                  alt="Preview QR"
                  style={{ width: qrPx, height: qrPx, objectFit: 'contain', display: 'block', imageRendering: 'pixelated' }}
                />
              ) : (
                <div style={{ width: qrPx, height: qrPx, background: '#e2e8f0' }} />
              )}
              <div
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: codePx,
                  fontWeight: 900,
                  lineHeight: 1,
                  letterSpacing: '0.12em',
                  color: '#000000',
                  textTransform: 'uppercase',
                }}
              >
                A7K2
              </div>
            </div>
            <div style={{ marginTop: 8, fontSize: 11, fontWeight: 500, color: 'var(--ck-text-muted)' }}>
              Preview: {previewDims.widthMm} × {previewDims.heightMm} mm (QR {metrics.qrMm} mm, no borders)
            </div>
          </div>

          {savedNotice && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                background: 'var(--ck-ok-soft)',
                border: '1px solid var(--ck-ok-border)',
                borderRadius: 10,
                padding: '8px 12px',
                color: 'var(--ck-ok)',
                fontSize: 12,
                fontWeight: 600,
                marginBottom: 12,
              }}
            >
              <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
              <span>{savedNotice}</span>
            </div>
          )}

          {error && (
            <div
              style={{
                background: 'var(--ck-danger-soft)',
                border: '1px solid var(--ck-danger-border)',
                borderRadius: 10,
                padding: '8px 12px',
                color: 'var(--ck-danger)',
                fontSize: 12,
                fontWeight: 600,
                marginBottom: 12,
              }}
            >
              {error}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => applyPreset(DEFAULT_QR_PRINT_DIMS)}
              className="ck-btn-secondary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}
            >
              <RotateCcw size={13} /> Reset 60×60
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onClose?.()}
                className="ck-btn-secondary"
                style={{ fontSize: 12.5 }}
              >
                Close
              </button>
              <button
                type="submit"
                disabled={busy}
                className="ck-btn-primary"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
              >
                {busy ? (
                  <>
                    <Loader2 size={14} className="spin" /> Saving…
                  </>
                ) : (
                  'Save Default'
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
