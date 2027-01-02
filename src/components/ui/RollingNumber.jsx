import React, { memo, useEffect, useRef } from 'react';

// Shared prefers-reduced-motion subscription (1 listener total instead of N per card).
let reducedMotionValue = false;
let reducedMotionMql = null;
const reducedMotionListeners = new Set();

function ensureReducedMotionListener() {
  if (reducedMotionMql || typeof window === 'undefined' || !window.matchMedia) return;
  reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotionValue = Boolean(reducedMotionMql.matches);
  const onChange = (e) => {
    reducedMotionValue = Boolean(e.matches);
    reducedMotionListeners.forEach((fn) => fn(reducedMotionValue));
  };
  reducedMotionMql.addEventListener?.('change', onChange);
}

// Cached Intl.NumberFormat instances (zero allocations during 60fps animation).
const INR_FORMATTERS = new Map();
const INT_FORMATTER = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

function getInrFormatter(decimals) {
  let fmt = INR_FORMATTERS.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    INR_FORMATTERS.set(decimals, fmt);
  }
  return fmt;
}

function formatDisplay(num, { decimals = 0, formatINR = false } = {}) {
  const safe = Number.isFinite(num) ? num : 0;
  if (formatINR) return getInrFormatter(decimals).format(safe);
  if (decimals > 0) return safe.toFixed(decimals);
  return INT_FORMATTER.format(Math.round(safe));
}

function RollingNumberInner({
  value,
  prefix = '',
  suffix = '',
  decimals = 0,
  formatINR = false,
  className = '',
  durationMs = 260,
  loading = false,
  skeletonWidth = '3.6ch',
}) {
  const numericTarget = Number(value);
  const safeTarget = Number.isFinite(numericTarget) ? numericTarget : 0;
  const spanRef = useRef(null);
  const currentRef = useRef(safeTarget);
  const rafRef = useRef(null);

  useEffect(() => {
    if (loading) return undefined;
    ensureReducedMotionListener();
    const el = spanRef.current;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    const write = (val) => {
      if (el) el.textContent = `${prefix}${formatDisplay(val, { decimals, formatINR })}${suffix}`;
    };

    const startVal = currentRef.current;
    if (reducedMotionValue || Math.abs(safeTarget - startVal) < 0.0001) {
      currentRef.current = safeTarget;
      write(safeTarget);
      return undefined;
    }

    const startTime = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (safeTarget - startVal) * eased;
      currentRef.current = next;
      write(next);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        currentRef.current = safeTarget;
        write(safeTarget);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [loading, safeTarget, prefix, suffix, decimals, formatINR, durationMs]);

  if (loading) {
    return (
      <span
        className={`ck-skeleton ${className}`.trim()}
        style={{
          display: 'inline-block',
          width: skeletonWidth,
          height: '0.88em',
          verticalAlign: '-0.12em',
          borderRadius: 6,
        }}
        aria-busy="true"
        aria-label="Loading"
      />
    );
  }

  return (
    <span ref={spanRef} className={`tabular ${className}`.trim()}>
      {prefix}
      {formatDisplay(safeTarget, { decimals, formatINR })}
      {suffix}
    </span>
  );
}

const RollingNumber = memo(RollingNumberInner);
export default RollingNumber;
