import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye } from 'lucide-react';
import { useConsolePreferences } from '../../context/ConsolePreferencesContext';

/**
 * Portaled calculation formula popover so tooltips escape overflow:hidden cards cleanly.
 */
export default function MetricFormulaEye({ title = 'How this is calculated', formula = '', source = '', note = '' }) {
  const { showMetricFormulas } = useConsolePreferences();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const btnRef = useRef(null);
  const popRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const updatePos = () => {
      const el = btnRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const popW = 264;
      const left = Math.min(Math.max(12, r.left + r.width / 2 - popW / 2), window.innerWidth - popW - 12);
      const top = r.bottom + 8 + 130 > window.innerHeight ? Math.max(12, r.top - 124) : r.bottom + 8;
      setPos({ top, left });
    };
    updatePos();
    const onDocClick = (e) => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!showMetricFormulas || (!formula && !source && !note)) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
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
        <Eye size={12.5} />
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
            width: 264,
            zIndex: 11500,
            borderRadius: 12,
            border: '1px solid var(--ck-border-strong)',
            background: 'var(--ck-surface)',
            color: 'var(--ck-text)',
            padding: '11px 12px',
            boxShadow: 'var(--ck-shadow-lg)',
            fontFamily: 'var(--ck-font)',
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text)', marginBottom: 4 }}>
            {title}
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
              }}
            >
              {formula}
            </div>
          )}
          {source && (
            <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--ck-text-dim)' }}>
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
