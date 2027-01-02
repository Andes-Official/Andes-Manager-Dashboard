import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, AlertTriangle, ArrowRight, Info, Loader2, X } from 'lucide-react';

const TONE = {
  danger: {
    bg: 'var(--ck-danger-soft, rgba(239,68,68,0.12))',
    border: 'var(--ck-danger-border, rgba(239,68,68,0.35))',
    color: 'var(--ck-danger, #ef4444)',
    Icon: AlertCircle,
  },
  warn: {
    bg: 'var(--ck-warn-soft, rgba(245,158,11,0.12))',
    border: 'var(--ck-warn-border, rgba(245,158,11,0.35))',
    color: 'var(--ck-warn, #f59e0b)',
    Icon: AlertTriangle,
  },
  info: {
    bg: 'var(--ck-surface-2)',
    border: 'var(--ck-border)',
    color: 'var(--ck-text-muted)',
    Icon: Info,
  },
};

export default function ManualEditConfirmModal({
  open,
  impact,
  saving = false,
  confirmLabel = 'Confirm Manual Override',
  cancelLabel = 'Go back & edit',
  onConfirm,
  onCancel,
}) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) onCancel?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onCancel]);

  if (!open || !impact || typeof document === 'undefined') return null;

  const isDanger = impact.severity === 'danger';
  const hdr = isDanger ? TONE.danger : impact.severity === 'warn' ? TONE.warn : TONE.info;
  const HeaderIcon = hdr.Icon;
  const diffs = Array.isArray(impact.diffs) ? impact.diffs : [];
  const consequences = Array.isArray(impact.consequences) ? impact.consequences : [];

  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={impact.title || 'Confirm Manual Override'}
      onClick={() => { if (!saving) onCancel?.(); }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'rgba(0,0,0,0.58)',
        backdropFilter: 'blur(3px)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 500,
          borderRadius: 16,
          overflow: 'hidden',
          background: 'var(--ck-surface)',
          border: '1px solid var(--ck-border-strong)',
          boxShadow: '0 24px 60px rgba(0,0,0,0.38)',
          color: 'var(--ck-text)',
          fontFamily: 'var(--ck-font)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            padding: '15px 18px',
            background: hdr.bg,
            borderBottom: `1px solid ${hdr.border}`,
          }}
        >
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <HeaderIcon size={18} style={{ color: hdr.color, flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontSize: 15, fontWeight: 700, color: hdr.color }}>
                {impact.title || 'Confirm Manual Override'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', marginTop: 2, lineHeight: 1.45 }}>
                {impact.headline}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => onCancel?.()}
            aria-label="Close warning"
            className="icon-btn"
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '60vh', overflowY: 'auto' }}>
          {diffs.length > 0 && (
            <div style={{ borderRadius: 12, padding: 12, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)' }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-text-dim)', marginBottom: 8 }}>
                What you are changing
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {diffs.map((d, i) => (
                  <div key={`${d.label}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--ck-text-muted)', fontWeight: 500 }}>{d.label}</span>
                    <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                      <span style={{ color: 'var(--ck-text-dim)', textDecoration: 'line-through' }}>{d.from}</span>
                      <ArrowRight size={11} style={{ color: 'var(--ck-text-dim)' }} />
                      <span>{d.to}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {consequences.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-text-dim)' }}>
                Consequences of this override
              </div>
              {consequences.map((c, i) => {
                const t = TONE[c.tone] || TONE.info;
                const Icon = t.Icon;
                return (
                  <div
                    key={`${c.title}-${i}`}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 9,
                      padding: '10px 12px',
                      borderRadius: 11,
                      background: t.bg,
                      border: `1px solid ${t.border}`,
                      fontSize: 12,
                    }}
                  >
                    <Icon size={14} style={{ color: t.color, flexShrink: 0, marginTop: 2 }} />
                    <div>
                      <div style={{ fontWeight: 700, color: t.color }}>{c.title}</div>
                      <div style={{ color: 'var(--ck-text-muted)', marginTop: 2, lineHeight: 1.45 }}>{c.detail}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            padding: '12px 16px',
            background: 'var(--ck-surface-2)',
            borderTop: '1px solid var(--ck-border)',
          }}
        >
          <button type="button" className="ck-btn-secondary" disabled={saving} onClick={() => onCancel?.()}>
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onConfirm?.()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '8px 14px',
              borderRadius: 9,
              border: 'none',
              cursor: saving ? 'not-allowed' : 'pointer',
              background: isDanger ? '#dc2626' : '#d97706',
              color: '#ffffff',
              fontSize: 12.5,
              fontWeight: 700,
              fontFamily: 'var(--ck-font)',
              opacity: saving ? 0.65 : 1,
            }}
          >
            {saving && <Loader2 size={13} className="spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
