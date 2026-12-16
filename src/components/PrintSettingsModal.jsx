import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { computeQrLabelMetrics, DEFAULT_QR_PRINT_DIMS, generateQrDataUrl, normalizeQrPrintDims } from '../lib/darkStore';
import {
  loadProfileQrPrintDims,
  QR_PRINT_PRESETS,
  readCachedQrPrintDims,
  saveProfileQrPrintDims,
} from '../lib/qrPrintSettings';

export default function PrintSettingsModal({ userUid = null, userEmail = '', onClose }) {
  const [widthMm, setWidthMm] = useState(DEFAULT_QR_PRINT_DIMS.widthMm);
  const [heightMm, setHeightMm] = useState(DEFAULT_QR_PRINT_DIMS.heightMm);
  const [marginMm, setMarginMm] = useState(DEFAULT_QR_PRINT_DIMS.marginMm);
  const [sampleQr, setSampleQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [error, setError] = useState('');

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

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [userUid, busy, onClose]);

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

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15, 23, 42, 0.58)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={() => !busy && onClose?.()}
    >
      <div
        style={{
          background: '#ffffff',
          borderRadius: 16,
          width: '100%',
          maxWidth: 460,
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.28)',
          border: '1px solid #e2e8f0',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            background: 'linear-gradient(135deg, #0b1329 0%, #1d4ed8 100%)',
            color: '#ffffff',
            padding: '16px 20px',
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
                background: 'rgba(255,255,255,0.16)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <SlidersHorizontal size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>Default QR Print Settings</div>
              {userEmail && (
                <div style={{ fontSize: 12, color: '#dbeafe', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Saved for {userEmail}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => onClose?.()}
            style={{
              background: 'rgba(255,255,255,0.14)',
              border: 'none',
              borderRadius: 8,
              color: '#ffffff',
              padding: 6,
              cursor: busy ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSave} style={{ padding: 20 }}>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: '#475569', lineHeight: 1.5 }}>
            Default printer size is <strong style={{ color: '#0f172a' }}>45 × 45 mm</strong> (1 mm margin). Any change you save stays set on your profile across logins.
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
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    border: active ? '1px solid #1d4ed8' : '1px solid #cbd5e1',
                    background: active ? '#1d4ed8' : '#f8fafc',
                    color: active ? '#ffffff' : '#334155',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 14 }}>
            <div>
              <label className="form-label">Width (mm)</label>
              <input
                className="form-input"
                type="number"
                step="0.5"
                min={15}
                max={210}
                value={widthMm}
                onChange={(e) => {
                  setWidthMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ margin: 0 }}
                required
              />
            </div>
            <div>
              <label className="form-label">Height (mm)</label>
              <input
                className="form-input"
                type="number"
                step="0.5"
                min={15}
                max={297}
                value={heightMm}
                onChange={(e) => {
                  setHeightMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ margin: 0 }}
                required
              />
            </div>
            <div>
              <label className="form-label">Margin (mm)</label>
              <input
                className="form-input"
                type="number"
                step="0.5"
                min={0}
                max={10}
                value={marginMm}
                onChange={(e) => {
                  setMarginMm(e.target.value);
                  setSavedNotice('');
                }}
                style={{ margin: 0 }}
                required
              />
            </div>
          </div>

          <div style={{ background: '#f1f5f9', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 14 }}>
            <div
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
                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.1)',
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
            <div style={{ marginTop: 8, fontSize: 11, fontWeight: 600, color: '#64748b' }}>
              Preview: {previewDims.widthMm} × {previewDims.heightMm} mm (QR {metrics.qrMm} mm, no borders)
            </div>
          </div>

          {savedNotice && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                borderRadius: 10,
                padding: '8px 12px',
                color: '#1d4ed8',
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
            <div className="form-error" style={{ marginBottom: 12 }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => applyPreset(DEFAULT_QR_PRINT_DIMS)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 12px',
                borderRadius: 10,
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                color: '#334155',
                fontSize: 12,
                fontWeight: 600,
                cursor: busy ? 'not-allowed' : 'pointer',
              }}
            >
              <RotateCcw size={13} /> Reset 45×45
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onClose?.()}
                style={{
                  padding: '9px 14px',
                  borderRadius: 10,
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#334155',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: busy ? 'not-allowed' : 'pointer',
                }}
              >
                Close
              </button>
              <button
                type="submit"
                disabled={busy}
                className="btn-primary"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                {busy ? (
                  <>
                    <Loader2 size={15} className="spin" /> Saving…
                  </>
                ) : (
                  'Save Default'
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
