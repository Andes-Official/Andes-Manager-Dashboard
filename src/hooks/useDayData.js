import { useEffect, useMemo, useState } from 'react';
import {
  subscribeB2cOrders, subscribeVerifications, subscribeB2bEntries, fetchServiceCategories,
} from '../firebase';
import {
  buildB2cRow,
  b2cTotals,
  b2bTotals,
  getCollectedPaymentRows,
  isAalayClient,
  getAalayCycleRange,
  partitionRangeOrders,
  receiptTotals,
} from '../lib/orders';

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

  const allMappedRows = useMemo(() => {
    if (!orders || !verifications) return [];
    const getTime = (o) => {
      const t = o?.createdAt || o?.orderTimestamp || o?.updatedAt;
      if (!t) return 0;
      if (typeof t.toMillis === 'function') return t.toMillis();
      if (typeof t.toDate === 'function') return t.toDate().getTime();
      if (t instanceof Date) return t.getTime();
      if (typeof t === 'number') return t;
      const parsed = Date.parse(t);
      return Number.isNaN(parsed) ? 0 : parsed;
    };
    return orders
      .map((o) => buildB2cRow(o, verifications[o.id], categories))
      .sort((a, b) => {
        const dateCmp = (b.pickupDay || '').localeCompare(a.pickupDay || '');
        if (dateCmp !== 0) return dateCmp;
        const timeCmp = getTime(b.order) - getTime(a.order);
        if (timeCmp !== 0) return timeCmp;
        return String(a.customer || '').localeCompare(String(b.customer || ''));
      });
  }, [orders, verifications, categories]);

  const partition = useMemo(
    () => partitionRangeOrders(allMappedRows, { from, to }),
    [allMappedRows, from, to],
  );

  // Strictly date-range scoped rows (zero cross-date dropDay leakage, zero stale overdue injection)
  const b2cRows = partition.inRangeRows;

  const collectedPaymentRows = useMemo(
    () => getCollectedPaymentRows(allMappedRows, { from, to }),
    [allMappedRows, from, to],
  );

  const receipt = useMemo(
    () => receiptTotals(allMappedRows, { from, to }),
    [allMappedRows, from, to],
  );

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
    allMappedRows,
    partition,
    collectedPaymentRows,
    receipt,
    b2bEntries: effectiveB2b,
    b2c,
    b2bSum,
  };
}
