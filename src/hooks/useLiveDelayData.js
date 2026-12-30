import { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { bagIsInCirculation } from '../lib/darkStore';
import { resolveOrderPhase, summarizeLiveDelays, classifyOrderDelay, todayIstDay } from '../lib/delayClassification';
import { classifyOrderForDispatch, countCanonicalUnassigned } from '../lib/dispatchTracker';
import { isTestOrderLike } from '../lib/walkIn';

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
  const [bagsReadyTick, setBagsReadyTick] = useState(-1);
  const [bagsByOrder, setBagsByOrder] = useState({});
  const [errorState, setErrorState] = useState({ tick: -1, value: null });
  const [dayKey, setDayKey] = useState(() => todayIstDay());

  useEffect(() => {
    if (!enabled) return undefined;
    const id = window.setInterval(() => {
      const next = todayIstDay();
      setDayKey((cur) => (cur === next ? cur : next));
    }, 60000);
    return () => window.clearInterval(id);
  }, [enabled]);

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
      collection(db, 'jute_bags'),
      (snap) => {
        const map = {};
        const pushBag = (oid, data) => {
          const clean = String(oid || '').trim();
          if (!clean) return;
          if (!map[clean]) map[clean] = [];
          if (!map[clean].some((b) => b.id === data.id)) map[clean].push(data);
        };
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...d.data() };
          if (!bagIsInCirculation(data) && !data.conflict_flag) return;
          pushBag(data.current_order_id, data);
          pushBag(data.conflict_order_id, data);
          pushBag(data.order_id, data);
        });
        setBagsByOrder(map);
        setBagsReadyTick(currentTick);
      },
      () => {
        setBagsReadyTick(currentTick);
      },
    );

    return () => {
      try { unsubOrders(); } catch { /* ignore */ }
      try { unsubBags(); } catch { /* ignore */ }
    };
  }, [enabled, reloadTick]);

  const orders = ordersState.list;
  const loading = enabled && (ordersState.tick !== reloadTick || bagsReadyTick !== reloadTick);
  const error = errorState.tick === reloadTick ? errorState.value : null;

  const summary = useMemo(
    () => summarizeLiveDelays(orders, { bagsByOrder, referenceDay: dayKey }),
    [orders, bagsByOrder, dayKey],
  );

  const unassignedCount = useMemo(() => {
    const classified = [];
    const bagMap = new Map(Object.entries(bagsByOrder || {}));
    for (const o of orders) {
      if (!o || isTestOrderLike(o)) continue;
      const item = classifyOrderForDispatch(o, {
        bags: bagsByOrder[o.id] || [],
        liveBagsByOrderId: bagMap,
      });
      if (item) classified.push(item);
    }
    return countCanonicalUnassigned(classified);
  }, [orders, bagsByOrder]);

  const footwearStats = useMemo(() => {
    const shoeBagOrderIds = new Set();
    for (const [oid, list] of Object.entries(bagsByOrder || {})) {
      for (const b of list || []) {
        const lane = String(b?.service_lane || '').toLowerCase().trim();
        const svc = String(b?.current_service || '').toLowerCase().trim();
        const slot = String(b?.slot_id || b?.rack_slot || '').trim().toUpperCase();
        if (lane === 'shoes' || svc.includes('shoe') || svc.includes('footwear') || /^[A-Z]U\d+$/.test(slot)) {
          shoeBagOrderIds.add(oid);
        }
      }
    }
    let count = 0;
    let overdue = 0;
    for (const o of orders) {
      if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) continue;
      if (resolveOrderPhase(o) === 'terminal' || isTestOrderLike(o)) continue;
      const isShoe = shoeBagOrderIds.has(o.id)
        || o.hasShoes
        || o.shoeStage
        || (o.shoePairs && o.shoePairs > 0)
        || /shoe|sneaker|loafer|sandal|crocs|birkenstock|backpack|trolley|hand bag|laptop bag|leather bag|duffle/.test(JSON.stringify([o.services, o.bags]).toLowerCase());
      if (!isShoe) continue;
      count += 1;
      const d = classifyOrderDelay(o, { bags: bagsByOrder[o.id] || [] });
      if (d.isOperationalDelay) overdue += 1;
    }
    return { count, overdue };
  }, [orders, bagsByOrder]);

  return {
    loading,
    error,
    refresh,
    orders,
    bagsByOrder,
    unassignedCount,
    footwearStats,
    ...summary,
  };
}
