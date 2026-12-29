import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import { bagIsInCirculation } from '../lib/darkStore';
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
 *  2. All orders updated during `referenceDay` IST (captures same-day pickups & edits of older orders)
 *  3. All orders delivered during `referenceDay` IST (reliable historical Yesterday/past-date lookups)
 *  4. All orders created during `referenceDay` IST (fallback when updatedAt is missing)
 *  5. Active riders list
 *  6. Live jute bags index (for verifying whether any bag is still genuinely bound to an order)
 *
 * Uses strictly single-field Firestore queries so no extra composite indexes are required.
 */
export default function useDispatchData({ referenceDay = todayIstDay(), enabled = true } = {}) {
  const [activeOrders, setActiveOrders] = useState(null);
  const [updatedOrders, setUpdatedOrders] = useState(null);
  const [deliveredOrders, setDeliveredOrders] = useState(null);
  const [createdOrders, setCreatedOrders] = useState(null);
  const [riders, setRiders] = useState([]);
  const [juteBags, setJuteBags] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    setActiveOrders(null);
    setUpdatedOrders(null);
    setDeliveredOrders(null);
    setCreatedOrders(null);
    setError('');

    const { startTs, endTs } = istDayRangeTimestamps(referenceDay);
    const onErr = (err) => {
      console.error('useDispatchData listener error:', err);
      setError(err?.message || 'Could not load dispatch orders.');
    };

    const unsubs = [
      onSnapshot(
        query(collection(db, 'cartdetails'), where('status', 'not-in', CLOSED_QUERY_STATUSES), limit(400)),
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
          where('deliveredAt', '>=', startTs),
          where('deliveredAt', '<', endTs),
        ),
        (snap) => setDeliveredOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setDeliveredOrders([]),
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
      onSnapshot(
        query(collection(db, 'jute_bags'), limit(600)),
        (snap) => setJuteBags(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setJuteBags([]),
      ),
    ];

    return () => unsubs.forEach((u) => {
      try { u(); } catch { /* ignore */ }
    });
  }, [referenceDay, enabled]);

  const liveBagsByOrderId = useMemo(() => {
    const map = new Map();
    for (const bag of juteBags || []) {
      if (!bagIsInCirculation(bag)) continue;
      const oid = String(bag.current_order_id || bag.order_id || '').trim();
      if (!oid) continue;
      if (!map.has(oid)) map.set(oid, []);
      map.get(oid).push(bag);
    }
    return map;
  }, [juteBags]);

  const byId = new Map();
  if (createdOrders) createdOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
  if (deliveredOrders) deliveredOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
  if (updatedOrders) updatedOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
  if (activeOrders) activeOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });

  const orders = [...byId.values()];
  const loading =
    enabled
    && !error
    && (activeOrders === null || updatedOrders === null || deliveredOrders === null || createdOrders === null);

  return {
    orders,
    riders,
    liveBagsByOrderId,
    loading,
    error,
  };
}
