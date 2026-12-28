import React, { useEffect, useRef, useState } from 'react';

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (e) => setReduced(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

function formatDisplay(num, { decimals = 0, formatINR = false } = {}) {
  const safe = Number.isFinite(num) ? num : 0;
  if (formatINR) {
    return safe.toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  if (decimals > 0) return safe.toFixed(decimals);
  return Math.round(safe).toLocaleString('en-IN');
}

export default function RollingNumber({
  value,
  prefix = '',
  suffix = '',
  decimals = 0,
  formatINR = false,
  className = '',
  durationMs = 260,
}) {
  const numericTarget = Number(value);
  const safeTarget = Number.isFinite(numericTarget) ? numericTarget : 0;
  const reduced = usePrefersReducedMotion();
  const [display, setDisplay] = useState(safeTarget);
  const currentRef = useRef(safeTarget);
  const rafRef = useRef(null);

  useEffect(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const startVal = currentRef.current;
    if (reduced || Math.abs(safeTarget - startVal) < 0.0001) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return undefined;
    }

    const startTime = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      // Cubic ease-out matching cockpit curve feel
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (safeTarget - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        currentRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [safeTarget, reduced, durationMs]);

  return (
    <span className={`tabular ${className}`.trim()}>
      {prefix}
      {formatDisplay(display, { decimals, formatINR })}
      {suffix}
    </span>
  );
}
