import { useEffect, useMemo, useRef, useState } from 'react';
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
 * Live dispatch data feed split into:
 *  Effect 1 (persistent): non-closed activeOrders, riders, jute_bags — NEVER torn down on date switch.
 *  Effect 2 (day-scoped): updatedAt/deliveredAt/createdAt for `referenceDay`, backed by an in-memory cache
 *    so Yesterday / Today / Tomorrow switches feel instant without blanking the screen.
 */
export default function useDispatchData({ referenceDay = todayIstDay(), enabled = true } = {}) {
  const [activeOrders, setActiveOrders] = useState(null);
  const [riders, setRiders] = useState(null);
  const [juteBags, setJuteBags] = useState(null);
  const [verifications, setVerifications] = useState({});
  const [daySlice, setDaySlice] = useState({ day: referenceDay, updated: null, delivered: null, pickedUp: null, created: null });
  const [syncingDay, setSyncingDay] = useState(false);
  const [error, setError] = useState('');
  const dayCacheRef = useRef(new Map());

  // Effect 1: Long-lived fleet, bags & non-closed orders (stays warm across date changes)
  useEffect(() => {
    if (!enabled) return undefined;
    setError('');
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
        query(collection(db, 'riders'), limit(300)),
        (snap) => setRiders(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => {},
      ),
      onSnapshot(
        query(collection(db, 'jute_bags'), limit(600)),
        (snap) => setJuteBags(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setJuteBags([]),
      ),
      onSnapshot(
        query(collection(db, 'managerVerifications'), limit(400)),
        (snap) => setVerifications(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]))),
        () => setVerifications({}),
      ),
    ];

    return () => unsubs.forEach((u) => {
      try { u(); } catch { /* ignore */ }
    });
  }, [enabled]);

  // Effect 2: Day-scoped delta queries with instant stale-while-revalidate caching
  useEffect(() => {
    if (!enabled) return undefined;
    const cached = dayCacheRef.current.get(referenceDay);
    if (cached) {
      setSyncingDay(false);
      setDaySlice({
        day: referenceDay,
        updated: cached.updated,
        delivered: cached.delivered,
        pickedUp: cached.pickedUp ?? [],
        created: cached.created,
      });
    } else {
      setSyncingDay(true);
      setDaySlice({ day: referenceDay, updated: null, delivered: null, pickedUp: null, created: null });
    }

    const { startTs, endTs } = istDayRangeTimestamps(referenceDay);
    let updatedRef = cached?.updated ?? null;
    let deliveredRef = cached?.delivered ?? null;
    let pickedUpRef = cached?.pickedUp ?? null;
    let createdRef = cached?.created ?? null;

    const commit = () => {
      const ready = updatedRef !== null && deliveredRef !== null && pickedUpRef !== null && createdRef !== null;
      // On cold load, wait until all 4 day queries resolve so numbers don't flicker upward in steps.
      if (!cached && !ready) return;
      const next = { updated: updatedRef, delivered: deliveredRef, pickedUp: pickedUpRef, created: createdRef };
      if (ready) {
        dayCacheRef.current.set(referenceDay, next);
        setSyncingDay(false);
      }
      setDaySlice({ day: referenceDay, ...next });
    };

    const unsubs = [
      onSnapshot(
        query(collection(db, 'cartdetails'), where('updatedAt', '>=', startTs), where('updatedAt', '<', endTs)),
        (snap) => { updatedRef = snap.docs.map((d) => ({ id: d.id, ...d.data() })); commit(); },
        () => { updatedRef = []; commit(); },
      ),
      onSnapshot(
        query(collection(db, 'cartdetails'), where('deliveredAt', '>=', startTs), where('deliveredAt', '<', endTs)),
        (snap) => { deliveredRef = snap.docs.map((d) => ({ id: d.id, ...d.data() })); commit(); },
        () => { deliveredRef = []; commit(); },
      ),
      onSnapshot(
        query(collection(db, 'cartdetails'), where('pickedUpAt', '>=', startTs), where('pickedUpAt', '<', endTs)),
        (snap) => { pickedUpRef = snap.docs.map((d) => ({ id: d.id, ...d.data() })); commit(); },
        () => { pickedUpRef = []; commit(); },
      ),
      onSnapshot(
        query(collection(db, 'cartdetails'), where('createdAt', '>=', startTs), where('createdAt', '<', endTs)),
        (snap) => { createdRef = snap.docs.map((d) => ({ id: d.id, ...d.data() })); commit(); },
        () => { createdRef = []; commit(); },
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

  const orders = useMemo(() => {
    const byId = new Map();
    if (daySlice.day === referenceDay) {
      if (daySlice.created) daySlice.created.forEach((o) => { if (o?.id) byId.set(o.id, o); });
      if (daySlice.pickedUp) daySlice.pickedUp.forEach((o) => { if (o?.id) byId.set(o.id, o); });
      if (daySlice.delivered) daySlice.delivered.forEach((o) => { if (o?.id) byId.set(o.id, o); });
      if (daySlice.updated) daySlice.updated.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    }
    if (activeOrders) activeOrders.forEach((o) => { if (o?.id) byId.set(o.id, o); });
    return [...byId.values()];
  }, [activeOrders, referenceDay, daySlice.day, daySlice.created, daySlice.pickedUp, daySlice.delivered, daySlice.updated]);

  // Wait for initial fleet, bags, active orders, and day slice on boot (never flash blank on day switches)
  const dayReady = daySlice.day === referenceDay && daySlice.updated !== null && daySlice.delivered !== null && daySlice.pickedUp !== null && daySlice.created !== null;
  const loading = enabled && !error && (activeOrders === null || riders === null || juteBags === null || (!dayCacheRef.current.has(referenceDay) && !dayReady));

  return {
    orders,
    riders: riders || [],
    verifications,
    liveBagsByOrderId,
    loading,
    syncingDay,
    error,
  };
}
