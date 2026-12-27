import { useEffect, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import { todayIstDay } from '../lib/delayClassification';

const CLOSED_QUERY_STATUSES = [
  'delivered',
  'Delivered',
  'completed',
  'Completed',
  'cancelled',
  'Cancelled',
  'canceled',
  'delivered_at_next_door',
  'archived',
];

function istDayRangeTimestamps(dayStr) {
  const safeDay = /^\d{4}-\d{2}-\d{2}$/.test(String(dayStr || ''))
    ? dayStr
    : todayIstDay();
  const startMs = Date.parse(`${safeDay}T00:00:00+05:30`);
  const endMs = startMs + 86400e3;
  return {
    startTs: Timestamp.fromMillis(startMs),
    endTs: Timestamp.fromMillis(endMs),
  };
}

/**
 * Live dispatch data feed covering:
 *  1. All non-closed orders (active, delayed, in-store, upcoming)
 *  2. All orders updated during `referenceDay` IST (captures same-day pickups & deliveries of older orders)
 *  3. All orders created during `referenceDay` IST (fallback when updatedAt is missing)
 *  4. Active riders list
 *
 * Uses strictly single-field Firestore queries so no extra composite indexes are required.
 */
export default function useDispatchData({ referenceDay = todayIstDay(), enabled = true } = {}) {
  const [activeOrders, setActiveOrders] = useState(null);
  const [updatedOrders, setUpdatedOrders] = useState(null);
  const [createdOrders, setCreatedOrders] = useState(null);
  const [riders, setRiders] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    setActiveOrders(null);
    setUpdatedOrders(null);
    setCreatedOrders(null);
    setError('');

    const { startTs, endTs } = istDayRangeTimestamps(referenceDay);
    const onErr = (err) => {
      console.error('useDispatchData listener error:', err);
      setError(err?.message || 'Could not load dispatch orders.');
    };

    const unsubs = [
      onSnapshot(
        query(collection(db, 'cartdetails'), where('status', 'not-in', CLOSED_QUERY_STATUSES)),
        (snap) => setActiveOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        onErr,
      ),
      onSnapshot(
        query(
          collection(db, 'cartdetails'),
          where('updatedAt', '>=', startTs),
          where('updatedAt', '<', endTs),
        ),
        (snap) => setUpdatedOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setUpdatedOrders([]),
      ),
      onSnapshot(
        query(
          collection(db, 'cartdetails'),
          where('createdAt', '>=', startTs),
          where('createdAt', '<', endTs),
        ),
        (snap) => setCreatedOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setCreatedOrders([]),
      ),
      onSnapshot(
        query(collection(db, 'riders'), limit(300)),
        (snap) => setRiders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => {},
      ),
    ];

    return () => unsubs.forEach((u) => {
      try { u(); } catch { /* ignore */ }
    });
  }, [referenceDay, enabled]);

  const byId = new Map();
  if (createdOrders) createdOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
  if (updatedOrders) updatedOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
  if (activeOrders) activeOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });

  const orders = [...byId.values()];
  const loading = enabled && !error && (activeOrders === null || updatedOrders === null || createdOrders === null);

  return {
    orders,
    riders,
    loading,
    error,
  };
}
