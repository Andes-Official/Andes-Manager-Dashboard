import { useEffect, useMemo, useState } from 'react';
import {
  subscribeB2cOrders, subscribeVerifications, subscribeB2bEntries, fetchServiceCategories,
} from '../firebase';
import { buildB2cRow, b2cTotals, b2bTotals, isAalayClient, getAalayCycleRange, istDay } from '../lib/orders';

// In-memory cache per date range so switching between Today / Yesterday / Last 7 days renders
// immediately while the live Firestore snapshot syncs fresh updates in the background.
const rangeCache = new Map(); // `${from}|${to}` -> { orders, verifications, b2b, aalayB2b }
let categoriesCache = null;

export function clearRangeCache() {
  rangeCache.clear();
  categoriesCache = null;
}

/** Live B2C rows + B2B entries whose pickup/entry day is in [from, to], with totals. */
export default function useRangeData({ from, to }, enabled) {
  const rangeKey = `${from}|${to}`;
  const cached = rangeCache.get(rangeKey);

  const [orders, setOrders] = useState(() => cached?.orders ?? null);
  const [verifications, setVerifications] = useState(() => cached?.verifications ?? null);
  const [b2b, setB2b] = useState(() => cached?.b2b ?? null);
  const [aalayB2b, setAalayB2b] = useState(() => cached?.aalayB2b ?? null);
  const [categories, setCategories] = useState(() => categoriesCache || {});
  const [error, setError] = useState('');

  const aalayCycleRange = useMemo(() => getAalayCycleRange({ from, to }), [from, to]);

  useEffect(() => {
    if (!enabled) return;
    if (categoriesCache) {
      setCategories(categoriesCache);
      return;
    }
    fetchServiceCategories()
      .then((c) => {
        categoriesCache = c || {};
        setCategories(categoriesCache);
      })
      .catch((err) => console.error('Service categories failed:', err));
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const hit = rangeCache.get(rangeKey);
    if (hit) {
      setOrders(hit.orders ?? null);
      setVerifications(hit.verifications ?? null);
      setB2b(hit.b2b ?? null);
      setAalayB2b(aalayCycleRange ? (hit.aalayB2b ?? null) : []);
    } else {
      setOrders(null);
      setVerifications(null);
      setB2b(null);
      setAalayB2b(aalayCycleRange ? null : []);
    }
    setError('');

    const patchCache = (field, val) => {
      const prev = rangeCache.get(rangeKey) || {};
      rangeCache.set(rangeKey, { ...prev, [field]: val });
    };

    const onError = (err) => {
      console.error('Dashboard listener failed:', err);
      setError(err.code === 'permission-denied'
        ? 'This account is not allowed to read this data. Ask an admin to check access.'
        : 'Could not load data. Check your connection and refresh.');
    };
    const unsubs = [
      subscribeB2cOrders(from, to, (rows) => { patchCache('orders', rows); setOrders(rows); }, onError),
      subscribeVerifications(from, to, (map) => { patchCache('verifications', map); setVerifications(map); }, onError),
      subscribeB2bEntries(from, to, (rows) => { patchCache('b2b', rows); setB2b(rows); }, onError),
    ];
    if (aalayCycleRange) {
      unsubs.push(
        subscribeB2bEntries(
          aalayCycleRange.from,
          aalayCycleRange.to,
          (rows) => {
            const filtered = rows.filter((e) => isAalayClient(e.client));
            patchCache('aalayB2b', filtered);
            setAalayB2b(filtered);
          },
          onError,
        )
      );
    }
    return () => unsubs.forEach((u) => u());
  }, [from, to, rangeKey, enabled, aalayCycleRange]);

  const b2cRows = useMemo(() => {
    if (!orders || !verifications) return [];
    const today = istDay(new Date());
    const isUpcomingRange = from > today;
    return orders
      .map((o) => buildB2cRow(o, verifications[o.id], categories))
      .filter((r) => {
        // 1. Orders within the selected pickup date range
        if (r.pickupDay >= from && r.pickupDay <= to) return true;
        // 2. Orders with dropDay in the range
        if (r.dropDay && r.dropDay >= from && r.dropDay <= to) return true;
        // 3. Active old orders that are not delivered yet (delayed) — not for future-only ranges
        if (!isUpcomingRange && r.isDelayed) return true;
        return false;
      })
      .sort((a, b) => {
        // Arrange orders strictly from latest to oldest
        // 1. Primary: pickupDay descending (e.g. 2026-10-19 before 2026-10-18 or 2025-10-22)
        const dateCmp = (b.pickupDay || '').localeCompare(a.pickupDay || '');
        if (dateCmp !== 0) return dateCmp;

        // 2. Secondary: order creation timestamp descending
        const getTime = (o) => {
          const t = o?.createdAt || o?.orderTimestamp || o?.updatedAt;
          if (!t) return 0;
          if (typeof t.toMillis === 'function') return t.toMillis();
          if (typeof t.toDate === 'function') return t.toDate().getTime();
          if (t instanceof Date) return t.getTime();
          if (typeof t === 'number') return t;
          const parsed = Date.parse(t);
          return isNaN(parsed) ? 0 : parsed;
        };
        const bTime = getTime(b.order);
        const aTime = getTime(a.order);
        if (bTime !== aTime) return bTime - aTime;

        // 3. Fallback: customer name
        return String(a.customer || '').localeCompare(String(b.customer || ''));
      });
  }, [orders, verifications, categories, from, to]);

  const effectiveB2b = useMemo(() => {
    const base = b2b || [];
    if (!aalayCycleRange) return base;
    const merged = [
      ...base.filter((e) => !isAalayClient(e.client)),
      ...(aalayB2b || []),
    ];
    return merged.sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || '')) ||
      String(a.client || '').localeCompare(String(b.client || '')) ||
      String(a.batchNo || '').localeCompare(String(b.batchNo || ''))
    );
  }, [b2b, aalayCycleRange, aalayB2b]);

  const b2c = useMemo(() => b2cTotals(b2cRows, { from, to }), [b2cRows, from, to]);
  const b2bSum = useMemo(() => b2bTotals(effectiveB2b), [effectiveB2b]);

  return {
    loading: !error && (orders === null || verifications === null || b2b === null || (!!aalayCycleRange && aalayB2b === null)),
    error,
    b2cRows,
    b2bEntries: effectiveB2b,
    b2c,
    b2bSum,
  };
}
