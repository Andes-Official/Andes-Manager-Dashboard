import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  subscribeSharedActiveOrders,
  subscribeSharedJuteBags,
} from '../lib/liveCollections';
import { resolveOrderPhase, summarizeLiveDelays, todayIstDay } from '../lib/delayClassification';
import { classifyOrderForDispatch, countCanonicalUnassigned } from '../lib/dispatchTracker';
import { isTestOrderLike } from '../lib/walkIn';

const FOOTWEAR_RE = /shoe|sneaker|loafer|sandal|crocs|birkenstock|backpack|trolley|hand bag|laptop bag|leather bag|duffle/i;

function hasFootwearInOrder(o) {
  if (!o) return false;
  if (o.hasShoes || o.shoeStage || (o.shoePairs && o.shoePairs > 0)) return true;
  const checkVal = (val) => {
    if (!val) return false;
    if (typeof val === 'string') return FOOTWEAR_RE.test(val);
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (checkVal(val[i])) return true;
      }
      return false;
    }
    if (typeof val === 'object') {
      for (const k in val) {
        if (!Object.prototype.hasOwnProperty.call(val, k)) continue;
        if (FOOTWEAR_RE.test(k)) return true;
        const v = val[k];
        if (typeof v === 'string' && FOOTWEAR_RE.test(v)) return true;
      }
    }
    return false;
  };
  return checkVal(o.services) || checkVal(o.bags);
}

/**
 * Shared live Firestore subscription for active non-terminal orders and active jute bags.
 * Powered by `liveCollections` ref-counted channels so ALL tabs share ONE underlying listener each.
 */
export default function useLiveDelayData(enabled = true) {
  const [reloadTick, setReloadTick] = useState(0);
  const [ordersState, setOrdersState] = useState({ ready: false, list: [] });
  const [bagsState, setBagsState] = useState({ ready: false, bags: [], bagsByOrder: {}, liveBagsByOrderId: new Map() });
  const [errorState, setErrorState] = useState(null);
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

    const unsubOrders = subscribeSharedActiveOrders(
      (rawList) => {
        const list = (rawList || []).filter((r) => resolveOrderPhase(r) !== 'terminal');
        setOrdersState({ ready: true, list });
        setErrorState(null);
      },
      (err) => {
        setOrdersState((prev) => ({ ready: true, list: prev.list }));
        setErrorState(err);
      },
    );

    const unsubBags = subscribeSharedJuteBags(
      (payload) => {
        setBagsState({
          ready: true,
          bags: payload?.bags || [],
          bagsByOrder: payload?.bagsByOrder || {},
          liveBagsByOrderId: payload?.liveBagsByOrderId || new Map(),
        });
      },
      () => {
        setBagsState((prev) => ({ ...prev, ready: true }));
      },
    );

    return () => {
      try { unsubOrders(); } catch { /* ignore */ }
      try { unsubBags(); } catch { /* ignore */ }
    };
  }, [enabled, reloadTick]);

  const orders = ordersState.list;
  const bagsByOrder = bagsState.bagsByOrder;
  const juteBags = bagsState.bags;
  const loading = enabled && (!ordersState.ready || !bagsState.ready);
  const error = errorState;

  const summary = useMemo(
    () => summarizeLiveDelays(orders, { bagsByOrder, referenceDay: dayKey }),
    [orders, bagsByOrder, dayKey],
  );

  const unassignedCount = useMemo(() => {
    const classified = [];
    const bagMap = bagsState.liveBagsByOrderId instanceof Map
      ? bagsState.liveBagsByOrderId
      : new Map(Object.entries(bagsByOrder || {}));
    for (const o of orders) {
      if (!o || isTestOrderLike(o)) continue;
      const item = classifyOrderForDispatch(o, {
        bags: bagsByOrder[o.id] || [],
        liveBagsByOrderId: bagMap,
        referenceDay: dayKey,
      });
      if (item) classified.push(item);
    }
    return countCanonicalUnassigned(classified);
  }, [orders, bagsByOrder, bagsState.liveBagsByOrderId, dayKey]);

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
    const delayByOrderId = new Map();
    for (const entry of summary.classifiedOrders) {
      if (entry?.order?.id) delayByOrderId.set(entry.order.id, entry.delayInfo);
    }
    let count = 0;
    let overdue = 0;
    for (const o of orders) {
      if (!o || o.deleted === true || o.isDeleted === true || o.archived === true) continue;
      if (resolveOrderPhase(o) === 'terminal' || isTestOrderLike(o)) continue;
      const isShoe = shoeBagOrderIds.has(o.id) || hasFootwearInOrder(o);
      if (!isShoe) continue;
      count += 1;
      const d = delayByOrderId.get(o.id);
      if (d?.isOperationalDelay) overdue += 1;
    }
    return { count, overdue };
  }, [orders, bagsByOrder, summary.classifiedOrders]);

  return useMemo(() => ({
    loading,
    error,
    refresh,
    orders,
    bagsByOrder,
    juteBags,
    unassignedCount,
    footwearStats,
    ...summary,
  }), [loading, error, refresh, orders, bagsByOrder, juteBags, unassignedCount, footwearStats, summary]);
}
