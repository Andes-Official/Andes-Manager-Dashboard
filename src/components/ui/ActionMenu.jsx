import React, { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayEscape } from '../../lib/overlayStack';

/**
 * Portaled, viewport-clamped, LIFO Escape-aware dropdown menu.
 * Escapes overflow:hidden / overflow-x:auto containers and Framer Motion transforms cleanly.
 */
export default function ActionMenu({
  open,
  onClose,
  anchorRef,
  align = 'right',
  minWidth = 190,
  zIndex = 9860,
  ariaLabel = 'Actions menu',
  children,
}) {
  const menuRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const [coords, setCoords] = useState({ top: 0, left: 0, maxHeight: 360, ready: false });

  useOverlayEscape(open, () => onCloseRef.current?.());

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    const computePos = () => {
      const anchorEl = anchorRef?.current;
      const menuEl = menuRef.current;
      if (!anchorEl || !menuEl) return;

      const r = anchorEl.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;

      // Auto-close if trigger scrolled completely out of viewport
      if (r.bottom < 0 || r.top > window.innerHeight) {
        onCloseRef.current?.();
        return;
      }

      const menuW = Math.max(minWidth, menuEl.offsetWidth || minWidth);
      const naturalH = menuEl.scrollHeight || menuEl.offsetHeight || 200;
      const margin = 8;
      const gap = 6;

      const spaceBelow = window.innerHeight - r.bottom - gap - margin;
      const spaceAbove = r.top - gap - margin;

      let top;
      let maxHeight;
      if (spaceBelow >= Math.min(naturalH, 240) || spaceBelow >= spaceAbove) {
        top = Math.max(margin, r.bottom + gap);
        maxHeight = Math.max(120, window.innerHeight - top - margin);
      } else {
        maxHeight = Math.max(120, spaceAbove);
        const h = Math.min(naturalH, maxHeight);
        top = Math.max(margin, r.top - h - gap);
      }

      const rawLeft = align === 'left' ? r.left : r.right - menuW;
      const left = Math.max(margin, Math.min(rawLeft, window.innerWidth - menuW - margin));

      setCoords({ top, left, maxHeight, ready: true });
    };

    computePos();
    const rafId = window.requestAnimationFrame(computePos);

    const onScroll = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      computePos();
    };
    window.addEventListener('resize', computePos);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', computePos);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, anchorRef, align, minWidth]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onMouseDown = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      if (anchorRef?.current?.contains(e.target)) return;
      onCloseRef.current?.();
    };
    document.addEventListener('mousedown', onMouseDown, true);
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) setCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        minWidth,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: coords.maxHeight,
        overflowY: 'auto',
        zIndex,
        background: 'var(--ck-surface-2)',
        border: '1px solid var(--ck-border-strong)',
        borderRadius: 10,
        padding: 5,
        boxShadow: 'var(--ck-shadow-lg)',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        fontFamily: 'var(--ck-font)',
        color: 'var(--ck-text)',
        opacity: coords.ready ? 1 : 0,
        pointerEvents: coords.ready ? 'auto' : 'none',
        transition: 'opacity 80ms ease',
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
