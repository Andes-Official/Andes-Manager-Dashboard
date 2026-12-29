import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useOverlayEscape } from '../../lib/overlayStack';

const MAX_W_MAP = {
  'max-w-sm': '384px',
  'max-w-md': '448px',
  'max-w-lg': '512px',
  'max-w-xl': '576px',
  'max-w-2xl': '672px',
  'max-w-3xl': '768px',
  'max-w-4xl': '896px',
  'max-w-5xl': '1024px',
};

function resolveMaxWidth(widthClass = 'max-w-[540px]') {
  if (!widthClass) return '540px';
  const bracket = String(widthClass).match(/max-w-\[([^\]]+)\]/);
  if (bracket?.[1]) return bracket[1];
  if (MAX_W_MAP[widthClass]) return MAX_W_MAP[widthClass];
  if (/^\d+(px|rem|%|vw)$/.test(widthClass)) return widthClass;
  return '540px';
}

export default function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  headerActions,
  widthClass = 'max-w-[540px]',
  zIndex = 9300,
  children,
  footer,
  onPrev,
  onNext,
}) {
  useOverlayEscape(open, () => onClose?.());

  useEffect(() => {
    if (!open || (!onPrev && !onNext)) return undefined;
    const onKeyDown = (e) => {
      const tag = String(document.activeElement?.tagName || '').toLowerCase();
      const editable = document.activeElement?.isContentEditable;
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || editable) return;
      if (e.key === 'ArrowUp' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowDown' && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onPrev, onNext]);

  if (typeof document === 'undefined') return null;

  const maxWidth = resolveMaxWidth(widthClass);

  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="ck-drawer-backdrop"
            className="ck-overlay"
            style={{ zIndex: zIndex - 1 }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 0.8, 0.2, 1] }}
            onClick={() => onClose?.()}
          />
          <motion.aside
            key="ck-drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label={typeof title === 'string' ? title : 'Details drawer'}
            className="ck-drawer"
            style={{ maxWidth, zIndex }}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.22, 0.8, 0.2, 1] }}
          >
            <div className="ck-drawer-head">
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 className="ck-drawer-title">{title}</h2>
                {subtitle && <div className="ck-drawer-subtitle">{subtitle}</div>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {headerActions}
                {(onPrev || onNext) && (
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    <button
                      type="button"
                      className="ck-icon-btn"
                      onClick={onPrev}
                      disabled={!onPrev}
                      title="Previous"
                      aria-label="Previous item"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      className="ck-icon-btn"
                      onClick={onNext}
                      disabled={!onNext}
                      title="Next"
                      aria-label="Next item"
                    >
                      <ArrowDown size={15} />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="ck-icon-btn"
                  onClick={() => onClose?.()}
                  title="Close (Esc)"
                  aria-label="Close drawer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="ck-drawer-body">{children}</div>
            {footer && <div className="ck-drawer-footer">{footer}</div>}
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
