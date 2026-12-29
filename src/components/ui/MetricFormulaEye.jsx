import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Info, X } from 'lucide-react';
import { useConsolePreferences } from '../../context/ConsolePreferencesContext';
import { useOverlayEscape } from '../../lib/overlayStack';

/**
 * Portaled formula, algorithm & rule popover so explanations escape overflow:hidden cards cleanly.
 */
export default function MetricFormulaEye({
  title = 'How this is calculated',
  formula = '',
  algorithm = '',
  rules = null,
  source = '',
  note = '',
  variant = 'eye',
}) {
  const { showMetricFormulas } = useConsolePreferences();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, ready: false });
  const btnRef = useRef(null);
  const popRef = useRef(null);

  const hasContent = Boolean(
    formula || algorithm || (Array.isArray(rules) && rules.length > 0) || source || note,
  );

  useOverlayEscape(open, () => setOpen(false));

  useLayoutEffect(() => {
    if (!open) {
      setPos((p) => (p.ready ? { ...p, ready: false } : p));
      return undefined;
    }
    const updatePos = () => {
      const el = btnRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      const popW = Math.min(308, Math.max(240, window.innerWidth - 24));
      const measuredH = popRef.current?.offsetHeight || 220;
      const left = Math.min(
        Math.max(12, r.left + r.width / 2 - popW / 2),
        window.innerWidth - popW - 12,
      );
      const rawTop =
        r.bottom + 8 + measuredH > window.innerHeight && r.top > measuredH + 16
          ? Math.max(12, r.top - measuredH - 8)
          : r.bottom + 8;
      const top = Math.max(12, Math.min(rawTop, window.innerHeight - Math.min(measuredH, window.innerHeight - 24) - 12));
      const maxHeight = Math.max(140, window.innerHeight - top - 12);
      setPos({ top, left, width: popW, maxHeight, ready: true });
    };
    updatePos();
    const onScroll = (e) => {
      if (popRef.current?.contains(e.target)) return;
      updatePos();
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  if (!showMetricFormulas || !hasContent) return null;

  const Icon = variant === 'info' ? Info : Eye;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.stopPropagation();
          }
        }}
        title={title}
        aria-label={title}
        aria-expanded={open}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 20,
          height: 20,
          padding: 0,
          borderRadius: 6,
          border: '1px solid transparent',
          background: open ? 'var(--ck-accent-soft)' : 'transparent',
          color: open ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background 120ms ease, color 120ms ease',
        }}
      >
        <Icon size={12.5} />
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={popRef}
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-label={title}
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            width: pos.width || 300,
            maxHeight: pos.maxHeight || '60vh',
            overflowY: 'auto',
            zIndex: 11500,
            borderRadius: 12,
            border: '1px solid var(--ck-border-strong)',
            background: 'var(--ck-surface)',
            color: 'var(--ck-text)',
            padding: '12px 13px',
            boxShadow: 'var(--ck-shadow-lg)',
            fontFamily: 'var(--ck-font)',
            opacity: pos.ready ? 1 : 0,
            transition: 'opacity 80ms ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', lineHeight: 1.3 }}>
              {title}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close explanation"
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--ck-text-muted)',
                cursor: 'pointer',
                padding: 2,
                display: 'inline-flex',
                flexShrink: 0,
              }}
            >
              <X size={13} />
            </button>
          </div>
          {formula && (
            <div
              style={{
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 10.5,
                lineHeight: 1.45,
                color: 'var(--ck-accent-2)',
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
                borderRadius: 8,
                padding: '6px 8px',
                marginBottom: algorithm || rules?.length ? 7 : 0,
              }}
            >
              {formula}
            </div>
          )}
          {algorithm && (
            <div style={{ fontSize: 11, color: 'var(--ck-text)', lineHeight: 1.45, marginBottom: rules?.length ? 6 : 0 }}>
              <strong style={{ color: 'var(--ck-text-dim)', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.04em' }}>How it works: </strong>
              {algorithm}
            </div>
          )}
          {Array.isArray(rules) && rules.length > 0 && (
            <ul style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 10.8, color: 'var(--ck-text-dim)', lineHeight: 1.45 }}>
              {rules.map((r, i) => (
                <li key={i} style={{ marginBottom: 2 }}>{r}</li>
              ))}
            </ul>
          )}
          {source && (
            <div style={{ marginTop: 7, fontSize: 10.5, color: 'var(--ck-text-dim)', borderTop: '1px solid var(--ck-border)', paddingTop: 6 }}>
              <strong style={{ color: 'var(--ck-text)' }}>Source:</strong> {source}
            </div>
          )}
          {note && (
            <div style={{ marginTop: 4, fontSize: 10.5, color: 'var(--ck-text-muted)', lineHeight: 1.4 }}>
              {note}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
