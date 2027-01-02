import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * Incremental DOM windowing hook for large unvirtualized lists/tables.
 * Accepts either an array of items or a numeric total count, caps initial DOM nodes
 * to `initialCount`, and expands smoothly via a callback-ref IntersectionObserver sentinel
 * (zero visual change, huge mount/filter speed win).
 */
export default function useRenderWindow(
  itemsOrCount,
  { initialCount = 60, step = 60, resetKey = '' } = {},
) {
  const isArray = Array.isArray(itemsOrCount);
  const total = isArray ? itemsOrCount.length : Math.max(0, Number(itemsOrCount) || 0);
  const [limit, setLimit] = useState(initialCount);
  const [sentinelEl, setSentinelEl] = useState(null);

  useEffect(() => {
    setLimit(initialCount);
  }, [resetKey, initialCount]);

  const showMore = useCallback(() => {
    setLimit((prev) => Math.min(total, prev + step));
  }, [total, step]);

  const showAll = useCallback(() => {
    setLimit(total);
  }, [total]);

  const hasMore = total > limit;
  const visibleCount = hasMore ? limit : total;

  const visible = useMemo(() => {
    if (!isArray) return undefined;
    return hasMore ? itemsOrCount.slice(0, visibleCount) : itemsOrCount;
  }, [isArray, itemsOrCount, hasMore, visibleCount]);

  useEffect(() => {
    if (!hasMore || !sentinelEl || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setLimit((prev) => Math.min(total, prev + step));
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [hasMore, sentinelEl, total, step, visibleCount]);

  return {
    visible,
    total,
    visibleCount,
    hasMore,
    remaining: Math.max(0, total - visibleCount),
    sentinelRef: setSentinelEl,
    showMore,
    showAll,
  };
}
