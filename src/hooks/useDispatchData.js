import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  onSnapshot,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  createSharedChannel,
  subscribeSharedActiveOrders,
  subscribeSharedJuteBags,
  subscribeSharedRecentVerifications,
  subscribeSharedRiders,
} from '../lib/liveCollections';
import { todayIstDay } from '../lib/delayClassification';

const dayCache = new Map(); // referenceDay -> { updated, delivered, pickedUp, created }
const dayChannels = new Map();

export function clearDispatchDayCache() {
  for (const ch of dayChannels.values()) {
    ch.clear();
  }
  dayChannels.clear();
  dayCache.clear();
}

function getOrCreateDispatchDayChannel(referenceDay) {
  let ch = dayChannels.get(referenceDay);
  if (ch) return ch;
  ch = createSharedChannel(
    `dispatch_day:${referenceDay}`,
    (emit) => {
      const { startTs, endTs } = istDayRangeTimestamps(referenceDay);
      const cached = dayCache.get(referenceDay);
      let updatedRef = cached?.updated ?? null;
      let deliveredRef = cached?.delivered ?? null;
      let pickedUpRef = cached?.pickedUp ?? null;
      let createdRef = cached?.created ?? null;

      const commit = () => {
        const ready = updatedRef !== null && deliveredRef !== null && pickedUpRef !== null && createdRef !== null;
        if (!cached && !ready) return;
        const next = {
          updated: updatedRef,
          delivered: deliveredRef,
          pickedUp: pickedUpRef,
          created: createdRef,
          ready,
        };
        if (ready) {
          dayCache.set(referenceDay, {
            updated: updatedRef,
            delivered: deliveredRef,
            pickedUp: pickedUpRef,
            created: createdRef,
          });
        }
        emit(next);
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
    },
    { graceMs: 2 * 60 * 1000 },
  );
  dayChannels.set(referenceDay, ch);
  return ch;
}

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
 * Live dispatch data feed backed by shared ref-counted live channels + module-level day cache:
 *  - Shared persistent feeds (activeOrders, riders, jute_bags, optional recent verifications)
 *    never duplicate listeners across tabs.
 *  - Day-scoped delta queries cache in module scope so switching Dispatch <-> All Orders <-> dates
 *    renders instantly with zero blanking.
 */
export default function useDispatchData({
  referenceDay = todayIstDay(),
  enabled = true,
  includeVerifications = true,
} = {}) {
  const [activeOrders, setActiveOrders] = useState(null);
  const [riders, setRiders] = useState(null);
  const [juteBagsPayload, setJuteBagsPayload] = useState(null);
  const [verifications, setVerifications] = useState({});
  const [daySlice, setDaySlice] = useState(() => {
    const cached = dayCache.get(referenceDay);
    return {
      day: referenceDay,
      updated: cached?.updated ?? null,
      delivered: cached?.delivered ?? null,
      pickedUp: cached?.pickedUp ?? null,
      created: cached?.created ?? null,
    };
  });
  const [syncingDay, setSyncingDay] = useState(false);
  const [error, setError] = useState('');

  // Shared long-lived fleet, bags, non-closed orders & optional recent verifications
  useEffect(() => {
    if (!enabled) return undefined;
    setError('');
    const onErr = (err) => {
      console.error('useDispatchData listener error:', err);
      setError(err?.message || 'Could not load dispatch orders.');
    };

    const unsubs = [
      subscribeSharedActiveOrders(setActiveOrders, onErr),
      subscribeSharedRiders((payload) => setRiders(payload?.riders || []), () => {}),
      subscribeSharedJuteBags((payload) => setJuteBagsPayload(payload), () => setJuteBagsPayload({ bags: [], liveBagsByOrderId: new Map() })),
    ];

    if (includeVerifications) {
      unsubs.push(
        subscribeSharedRecentVerifications(400, (map) => setVerifications(map || {}), () => setVerifications({})),
      );
    }

    return () => unsubs.forEach((u) => {
      try { u(); } catch { /* ignore */ }
    });
  }, [enabled, includeVerifications]);

  // Day-scoped delta queries wrapped in a grace-kept shared channel + module cache
  useEffect(() => {
    if (!enabled) return undefined;
    const cached = dayCache.get(referenceDay);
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

    const ch = getOrCreateDispatchDayChannel(referenceDay);
    return ch.subscribe((next) => {
      if (next.ready) setSyncingDay(false);
      setDaySlice({
        day: referenceDay,
        updated: next.updated,
        delivered: next.delivered,
        pickedUp: next.pickedUp,
        created: next.created,
      });
    });
  }, [referenceDay, enabled]);

  const liveBagsByOrderId = useMemo(
    () => (juteBagsPayload?.liveBagsByOrderId instanceof Map ? juteBagsPayload.liveBagsByOrderId : new Map()),
    [juteBagsPayload],
  );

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

  const dayReady = daySlice.day === referenceDay && daySlice.updated !== null && daySlice.delivered !== null && daySlice.pickedUp !== null && daySlice.created !== null;
  const loading = enabled && !error && (activeOrders === null || riders === null || juteBagsPayload === null || (!dayCache.has(referenceDay) && !dayReady));

  return useMemo(() => ({
    orders,
    riders: riders || [],
    verifications,
    liveBagsByOrderId,
    loading,
    syncingDay,
    error,
  }), [orders, riders, verifications, liveBagsByOrderId, loading, syncingDay, error]);
}
