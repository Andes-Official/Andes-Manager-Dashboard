import { useEffect, useMemo, useState } from 'react';
import {
  subscribeB2cOrders, subscribeVerifications, subscribeB2bEntries, fetchServiceCategories,
} from '../firebase';
import { createSharedChannel } from '../lib/liveCollections';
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

// In-memory cache + grace-kept shared channels per date range so switching between
// Today / Yesterday / Last 7 days / Overview / Orders renders immediately with zero listener churn.
const rangeCache = new Map(); // `${from}|${to}` -> { orders, verifications, b2b, aalayB2b }
const rangeChannels = new Map();
let categoriesCache = null;

function getRangeChannel(key, startFn) {
  let ch = rangeChannels.get(key);
  if (!ch) {
    ch = createSharedChannel(key, startFn, { graceMs: 2 * 60 * 1000 });
    rangeChannels.set(key, ch);
  }
  return ch;
}

export function clearRangeCache() {
  for (const ch of rangeChannels.values()) ch.clear();
  rangeChannels.clear();
  rangeCache.clear();
  categoriesCache = null;
}

function getOrderTimeMs(o) {
  const t = o?.createdAt || o?.orderTimestamp || o?.updatedAt;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.toDate === 'function') return t.toDate().getTime();
  if (t instanceof Date) return t.getTime();
  if (typeof t === 'number') return t;
  const parsed = Date.parse(t);
  return Number.isNaN(parsed) ? 0 : parsed;
}

const EMPTY_CATEGORIES = Object.freeze({});

/** Live B2C rows + B2B entries whose pickup/entry day is in [from, to], with totals. */
export default function useRangeData({ from, to }, enabled, { needB2b = true } = {}) {
  const rangeKey = `${from}|${to}`;
  const cached = rangeCache.get(rangeKey);

  const [orders, setOrders] = useState(() => cached?.orders ?? null);
  const [verifications, setVerifications] = useState(() => cached?.verifications ?? null);
  const [b2b, setB2b] = useState(() => (needB2b ? (cached?.b2b ?? null) : []));
  const [aalayB2b, setAalayB2b] = useState(() => (needB2b ? (cached?.aalayB2b ?? null) : []));
  const [categories, setCategories] = useState(() => categoriesCache || EMPTY_CATEGORIES);
  const [error, setError] = useState('');

  const aalayCycleRange = useMemo(
    () => (needB2b ? getAalayCycleRange({ from, to }) : null),
    [from, to, needB2b],
  );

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
      if (needB2b) {
        setB2b(hit.b2b ?? null);
        setAalayB2b(aalayCycleRange ? (hit.aalayB2b ?? null) : []);
      } else {
        setB2b([]);
        setAalayB2b([]);
      }
    } else {
      setOrders(null);
      setVerifications(null);
      setB2b(needB2b ? null : []);
      setAalayB2b(needB2b && aalayCycleRange ? null : []);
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
      getRangeChannel(`range_b2c:${rangeKey}`, (emit, emitErr) => subscribeB2cOrders(from, to, emit, emitErr))
        .subscribe((rows) => { patchCache('orders', rows); setOrders(rows); }, onError),
      getRangeChannel(`range_ver:${rangeKey}`, (emit, emitErr) => subscribeVerifications(from, to, emit, emitErr))
        .subscribe((map) => { patchCache('verifications', map); setVerifications(map); }, onError),
    ];

    if (needB2b) {
      unsubs.push(
        getRangeChannel(`range_b2b:${rangeKey}`, (emit, emitErr) => subscribeB2bEntries(from, to, emit, emitErr))
          .subscribe((rows) => { patchCache('b2b', rows); setB2b(rows); }, onError),
      );
      if (aalayCycleRange) {
        const aKey = `${aalayCycleRange.from}|${aalayCycleRange.to}`;
        unsubs.push(
          getRangeChannel(`range_b2b_aalay:${aKey}`, (emit, emitErr) => subscribeB2bEntries(
            aalayCycleRange.from,
            aalayCycleRange.to,
            (rows) => emit(rows.filter((e) => isAalayClient(e.client))),
            emitErr,
          )).subscribe((filtered) => {
            patchCache('aalayB2b', filtered);
            setAalayB2b(filtered);
          }, onError),
        );
      }
    }

    return () => unsubs.forEach((u) => u());
  }, [from, to, rangeKey, enabled, needB2b, aalayCycleRange]);

  const allMappedRows = useMemo(() => {
    if (!orders || !verifications) return [];
    const decorated = orders.map((o) => {
      const row = buildB2cRow(o, verifications[o.id], categories);
      return { row, timeMs: getOrderTimeMs(o) };
    });
    decorated.sort((a, b) => {
      const dateCmp = (b.row.pickupDay || '').localeCompare(a.row.pickupDay || '');
      if (dateCmp !== 0) return dateCmp;
      const timeCmp = b.timeMs - a.timeMs;
      if (timeCmp !== 0) return timeCmp;
      return String(a.row.customer || '').localeCompare(String(b.row.customer || ''));
    });
    return decorated.map((x) => x.row);
  }, [orders, verifications, categories]);

  const partition = useMemo(
    () => partitionRangeOrders(allMappedRows, { from, to }),
    [allMappedRows, from, to],
  );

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

  const loading = !error && (
    orders === null
    || verifications === null
    || (needB2b && (b2b === null || (Boolean(aalayCycleRange) && aalayB2b === null)))
  );

  return useMemo(() => ({
    loading,
    error,
    b2cRows,
    allMappedRows,
    partition,
    collectedPaymentRows,
    receipt,
    b2bEntries: effectiveB2b,
    b2c,
    b2bSum,
    categories,
  }), [loading, error, b2cRows, allMappedRows, partition, collectedPaymentRows, receipt, effectiveB2b, b2c, b2bSum, categories]);
}
