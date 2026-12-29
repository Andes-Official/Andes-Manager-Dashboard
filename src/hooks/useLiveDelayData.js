import { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { bagIsInCirculation } from '../lib/darkStore';
import { resolveOrderPhase, summarizeLiveDelays } from '../lib/delayClassification';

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

/**
 * Single live Firestore subscription for active non-terminal orders and active jute bags.
 * Shared across App.jsx sidebar badge, OverviewTab alert bar, and DelayedOnHoldTab so all three
 * always display identical live numbers with zero duplicate reads.
 */
export default function useLiveDelayData(enabled = true) {
  const [reloadTick, setReloadTick] = useState(0);
  const [ordersState, setOrdersState] = useState({ tick: -1, list: [] });
  const [bagsByOrder, setBagsByOrder] = useState({});
  const [errorState, setErrorState] = useState({ tick: -1, value: null });

  const refresh = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const currentTick = reloadTick;

    const unsubOrders = onSnapshot(
      query(
        collection(db, 'cartdetails'),
        where('status', 'not-in', CLOSED_QUERY_STATUSES),
        limit(400),
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((r) => resolveOrderPhase(r) !== 'terminal');
        setOrdersState({ tick: currentTick, list });
        setErrorState({ tick: currentTick, value: null });
      },
      (err) => {
        setOrdersState((prev) => ({ tick: currentTick, list: prev.list }));
        setErrorState({ tick: currentTick, value: err });
      },
    );

    const unsubBags = onSnapshot(
      query(collection(db, 'jute_bags'), limit(600)),
      (snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...d.data() };
          if (!bagIsInCirculation(data)) return;
          const oid = String(data.current_order_id || '').trim();
          if (oid) {
            if (!map[oid]) map[oid] = [];
            map[oid].push(data);
          }
        });
        setBagsByOrder(map);
      },
      () => {},
    );

    return () => {
      try { unsubOrders(); } catch { /* ignore */ }
      try { unsubBags(); } catch { /* ignore */ }
    };
  }, [enabled, reloadTick]);

  const orders = ordersState.list;
  const loading = enabled && ordersState.tick !== reloadTick;
  const error = errorState.tick === reloadTick ? errorState.value : null;

  const summary = useMemo(
    () => summarizeLiveDelays(orders, { bagsByOrder }),
    [orders, bagsByOrder],
  );

  return {
    loading,
    error,
    refresh,
    orders,
    bagsByOrder,
    ...summary,
  };
}
