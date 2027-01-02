import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { bagIsInCirculation } from './darkStore.js';
import { isActiveDispatchRider } from './walkIn.js';

export const CLOSED_QUERY_STATUSES = [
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

const DEFAULT_GRACE_MS = 3 * 60 * 1000;
const ERROR_RETRY_DELAYS_MS = [3000, 10000, 30000];
const OUTLET_SHELF_SLOTS = Array.from({ length: 20 }, (_, i) => `S-${String(i + 1).padStart(2, '0')}`);

let _db = null;
const _registry = new Map();

export function registerLiveCollectionsDb(dbInstance) {
  _db = dbInstance || null;
}

function getDb() {
  if (!_db) {
    throw new Error('liveCollections DB not registered. Call registerLiveCollectionsDb(db) first.');
  }
  return _db;
}

function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function docMs(value) {
  if (!value) return 0;
  if (typeof value?.toMillis === 'function') {
    try { return value.toMillis(); } catch { return 0; }
  }
  if (typeof value?.seconds === 'number' && Number.isFinite(value.seconds)) return value.seconds * 1000;
  if (typeof value?._seconds === 'number' && Number.isFinite(value._seconds)) return value._seconds * 1000;
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Reference-counted shared live channel with grace-period warm caching.
 * - First subscriber starts the underlying source once.
 * - Additional subscribers receive the latest value synchronously (0ms switch-in).
 * - When all subscribers detach, the source stays warm for `graceMs` so hopping
 *   between tabs incurs zero teardown/resubscribe reads.
 */
export function createSharedChannel(key, startFn, { graceMs = DEFAULT_GRACE_MS, retryDelaysMs = ERROR_RETRY_DELAYS_MS } = {}) {
  let refCount = 0;
  let value = undefined;
  let hasValue = false;
  let lastError = null;
  let unsub = null;
  let graceTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  const dataListeners = new Set();
  const errListeners = new Set();

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const stopSource = () => {
    clearRetry();
    retryCount = 0;
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (unsub) {
      const fn = unsub;
      unsub = null;
      try { fn(); } catch { /* ignore */ }
    }
  };

  const scheduleRetry = () => {
    clearRetry();
    if (refCount <= 0 || retryCount >= retryDelaysMs.length) return;
    const delay = retryDelaysMs[retryCount];
    retryCount += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (refCount > 0 && !unsub) {
        ensureStarted();
      }
    }, delay);
  };

  const emit = (nextVal) => {
    retryCount = 0;
    clearRetry();
    value = nextVal;
    hasValue = true;
    lastError = null;
    for (const cb of [...dataListeners]) {
      try { cb(nextVal); } catch { /* ignore listener errors */ }
    }
  };

  const emitError = (err) => {
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    clearRetry();
    if (unsub) {
      const fn = unsub;
      unsub = null;
      try { fn(); } catch { /* ignore */ }
    }
    lastError = err;
    for (const cb of [...errListeners]) {
      try { cb(err); } catch { /* ignore listener errors */ }
    }
    scheduleRetry();
  };

  const ensureStarted = () => {
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    clearRetry();
    if (unsub) return;
    try {
      const maybeUnsub = startFn(emit, emitError);
      unsub = typeof maybeUnsub === 'function' ? maybeUnsub : () => {};
    } catch (err) {
      unsub = null;
      emitError(err);
    }
  };

  const subscribe = (onData, onError) => {
    refCount += 1;
    if (typeof onData === 'function') dataListeners.add(onData);
    if (typeof onError === 'function') errListeners.add(onError);

    if (refCount === 1 && !unsub) {
      retryCount = 0;
    }
    ensureStarted();

    if (hasValue && typeof onData === 'function') {
      try { onData(value); } catch { /* ignore */ }
    } else if (lastError && typeof onError === 'function') {
      try { onError(lastError); } catch { /* ignore */ }
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      refCount = Math.max(0, refCount - 1);
      if (typeof onData === 'function') dataListeners.delete(onData);
      if (typeof onError === 'function') errListeners.delete(onError);
      if (refCount === 0) {
        clearRetry();
        retryCount = 0;
        if (!graceTimer) {
          if (graceMs <= 0) {
            stopSource();
          } else {
            graceTimer = setTimeout(() => {
              graceTimer = null;
              if (refCount === 0) stopSource();
            }, graceMs);
          }
        }
      }
    };
  };

  const clear = () => {
    stopSource();
    dataListeners.clear();
    errListeners.clear();
    refCount = 0;
    value = undefined;
    hasValue = false;
    lastError = null;
  };

  const channel = {
    key,
    subscribe,
    getValue: () => (hasValue ? value : undefined),
    hasValue: () => hasValue,
    getRefCount: () => refCount,
    isActive: () => Boolean(unsub),
    clear,
  };
  _registry.set(key, channel);
  return channel;
}

function getOrCreateChannel(key, startFn, opts) {
  const existing = _registry.get(key);
  if (existing) return existing;
  return createSharedChannel(key, startFn, opts);
}

/** Stops all active/grace listeners and wipes cached snapshots (call on sign-out). */
export function clearAllLiveCollections() {
  for (const ch of _registry.values()) {
    ch.clear();
  }
  _registry.clear();
}

export function getLiveCollectionStats() {
  const stats = [];
  for (const [key, ch] of _registry.entries()) {
    stats.push({ key, refCount: ch.getRefCount(), active: ch.isActive(), warm: ch.hasValue() });
  }
  return stats;
}

function buildBagsPayload(docs) {
  const bags = docs
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' }));

  const bagsByOrder = {};
  const liveBagsByOrderId = new Map();

  const pushObj = (oid, data) => {
    const clean = String(oid || '').trim();
    if (!clean) return;
    if (!bagsByOrder[clean]) bagsByOrder[clean] = [];
    if (!bagsByOrder[clean].some((b) => b.id === data.id)) bagsByOrder[clean].push(data);
  };

  for (const data of bags) {
    const inCirc = bagIsInCirculation(data);
    if (inCirc || data.conflict_flag) {
      pushObj(data.current_order_id, data);
      pushObj(data.conflict_order_id, data);
      pushObj(data.order_id, data);
    }
    if (inCirc) {
      const oid = String(data.current_order_id || data.order_id || '').trim();
      if (oid) {
        if (!liveBagsByOrderId.has(oid)) liveBagsByOrderId.set(oid, []);
        liveBagsByOrderId.get(oid).push(data);
      }
    }
  }

  return { bags, bagsByOrder, liveBagsByOrderId };
}

function buildRidersPayload(docs) {
  const riders = docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
  const byId = new Map();
  const byKey = {};
  const activeRiders = [];

  for (const r of riders) {
    byId.set(r.id, r);
    const entry = { id: r.id, name: r.name || r.fullName || r.displayName || r.riderName || '' };
    byKey[r.id] = entry;
    if (r.uid) byKey[String(r.uid)] = entry;
    if (r.riderId) byKey[String(r.riderId)] = entry;
    if (isActiveDispatchRider(r)) {
      activeRiders.push({
        ...r,
        name: r.name || r.riderName || 'Rider',
        phone: r.phone || r.mobile || '',
        onDuty: r.onDuty === true,
        isActive: r.isActive !== false,
        activeCount: Number(r.activeOrderCount) || 0,
      });
    }
  }
  activeRiders.sort((a, b) => {
    if (a.onDuty !== b.onDuty) return a.onDuty ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { riders, byId, byKey, activeRiders };
}

export function subscribeSharedActiveOrders(cb, onErr) {
  const ch = getOrCreateChannel('active_orders', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'cartdetails'), where('status', 'not-in', CLOSED_QUERY_STATUSES), limit(400)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function getSharedActiveOrders() {
  return _registry.get('active_orders')?.getValue() ?? null;
}

export function subscribeSharedJuteBags(cb, onErr) {
  const ch = getOrCreateChannel('jute_bags', (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'jute_bags'),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(buildBagsPayload(snap.docs));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function getSharedJuteBags() {
  return _registry.get('jute_bags')?.getValue() ?? null;
}

export function subscribeSharedRiders(cb, onErr) {
  const ch = getOrCreateChannel('riders', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'riders'), limit(300)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(buildRidersPayload(snap.docs));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function getSharedRiders() {
  return _registry.get('riders')?.getValue() ?? null;
}

export function subscribeSharedDarkStoreSlots(cb, onErr) {
  const ch = getOrCreateChannel('dark_store_slots', (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'dark_store_slots'),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ slotId: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function getSharedDarkStoreSlots() {
  return _registry.get('dark_store_slots')?.getValue() ?? null;
}

export function subscribeSharedSalaryWorkers(cb, onErr) {
  const ch = getOrCreateChannel('salary_workers', (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'salary_workers'),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedWorkerShifts(day, cb, onErr) {
  const cleanDay = String(day || '').trim();
  if (!cleanDay) {
    cb?.([]);
    return () => {};
  }
  const ch = getOrCreateChannel(`worker_shifts:${cleanDay}`, (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'worker_shifts'), where('date', '==', cleanDay)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedRiderLiveLocations(cb, onErr) {
  const ch = getOrCreateChannel('rider_live_locations', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'rider_live_locations'), limit(300)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedRiderShifts(day, cb, onErr) {
  const cleanDay = String(day || '').trim();
  if (!cleanDay) {
    cb?.({});
    return () => {};
  }
  const ch = getOrCreateChannel(`rider_shifts:${cleanDay}`, (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'rider_shifts'), where('date', '==', cleanDay)),
      (snap) => {
        const byRider = {};
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...(d.data() || {}) };
          const rid = String(data.rider_id || d.id.split('_')[0] || '').trim();
          if (rid) byRider[rid] = data;
        });
        emit(byRider);
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedStoreConfig(cb, onErr) {
  const ch = getOrCreateChannel('store_config', (emit, emitErr) =>
    onSnapshot(
      doc(getDb(), 'store_settings', 'config'),
      (snap) => {
        const data = snap.exists() ? snap.data() || {} : {};
        const rawCap = Number(data.riderDailyOrderCap);
        emit({
          ...data,
          riderDailyOrderCap: Number.isFinite(rawCap) && rawCap > 0 ? Math.round(rawCap) : 20,
        });
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function getSharedStoreConfig() {
  return _registry.get('store_config')?.getValue() ?? null;
}

export function subscribeSharedComplaints(cb, onErr) {
  const ch = getOrCreateChannel('normal_complaint', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'normal_complaint'), limit(1000)),
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data() || {};
            const ms = docMs(data.createdAt) || docMs(data.updatedAt) || docMs(data.timestamp) || 0;
            return {
              id: d.id,
              ...data,
              createdAtDate: ms ? new Date(ms) : new Date(0),
              createdAtMs: ms,
            };
          })
          .sort((a, b) => b.createdAtMs - a.createdAtMs);
        emit(list);
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedRecentOrders(maxLimit = 300, cb, onErr) {
  const safeLimit = Math.max(50, Math.min(500, Number(maxLimit) || 300));
  const ch = getOrCreateChannel(`recent_orders:${safeLimit}`, (emit, emitErr) => {
    let fallbackUnsub = null;
    const primaryUnsub = onSnapshot(
      query(collection(getDb(), 'cartdetails'), orderBy('createdAt', 'desc'), limit(safeLimit)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        const orders = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
        const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        emit({ orders, lastDoc, hasMore: snap.docs.length >= safeLimit });
      },
      (err) => {
        if (!fallbackUnsub) {
          fallbackUnsub = onSnapshot(
            query(collection(getDb(), 'cartdetails'), limit(safeLimit)),
            (snap) => {
              if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
              const orders = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
              const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
              emit({ orders, lastDoc, hasMore: snap.docs.length >= safeLimit });
            },
            emitErr,
          );
        } else {
          emitErr?.(err);
        }
      },
    );
    return () => {
      try { primaryUnsub?.(); } catch { /* ignore */ }
      try { fallbackUnsub?.(); } catch { /* ignore */ }
    };
  });
  return ch.subscribe(cb, onErr);
}

export function getSharedRecentOrders() {
  let best = null;
  for (const [key, ch] of _registry.entries()) {
    if (!key.startsWith('recent_orders:') || !ch.hasValue()) continue;
    const val = ch.getValue();
    if (Array.isArray(val?.orders) && (!best || val.orders.length > best.length)) {
      best = val.orders;
    }
  }
  return best;
}

export function subscribeSharedRecentVerifications(maxLimit = 400, cb, onErr) {
  const safeLimit = Math.max(50, Math.min(500, Number(maxLimit) || 400));
  const ch = getOrCreateChannel(`recent_verifications:${safeLimit}`, (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'managerVerifications'), orderBy('updatedAt', 'desc'), limit(safeLimit)),
      (snap) => {
        emit(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()])));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedActiveHostelOrders(cb, onErr) {
  const ch = getOrCreateChannel('active_hostel_orders', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'hostels_orders'), where('status', 'not-in', CLOSED_QUERY_STATUSES), limit(400)),
      (snap) => {
        if (snap.metadata?.fromCache && snap.empty && isOnline()) return;
        emit(snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })));
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedOutletOrders(storeId, cb, onErr, maxLimit = 250) {
  const target = String(storeId || 'bhugaon-outlet').trim() || 'bhugaon-outlet';
  const ch = getOrCreateChannel(`outlet_orders:${target}:${maxLimit}`, (emit, emitErr) => {
    let fallbackUnsub = null;
    const unsub = onSnapshot(
      query(collection(getDb(), 'cartdetails'), where('storeId', '==', target), orderBy('createdAt', 'desc'), limit(maxLimit)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
        list.sort((a, b) => docMs(b.createdAt) - docMs(a.createdAt));
        emit(list);
      },
      () => {
        if (fallbackUnsub) return;
        fallbackUnsub = onSnapshot(
          query(collection(getDb(), 'cartdetails'), where('storeId', '==', target), limit(maxLimit)),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
            list.sort((a, b) => docMs(b.createdAt) - docMs(a.createdAt));
            emit(list);
          },
          (err) => emitErr?.(err),
        );
      },
    );
    return () => {
      try { unsub?.(); } catch { /* ignore */ }
      try { fallbackUnsub?.(); } catch { /* ignore */ }
    };
  });
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedOutletShelf(storeId, cb, onErr) {
  const target = String(storeId || 'bhugaon-outlet').trim() || 'bhugaon-outlet';
  const buildDefault = () => OUTLET_SHELF_SLOTS.map((slotId, idx) => ({
    id: `${target}__${slotId}`,
    storeId: target,
    slotId,
    index: idx + 1,
    occupied: false,
    orderId: '',
    orderNumber: '',
    bagCode: '',
    customerName: '',
    status: 'empty',
  }));
  const ch = getOrCreateChannel(`outlet_shelf:${target}`, (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'outlet_shelf_slots'),
      (snap) => {
        const bySlot = new Map();
        buildDefault().forEach((s) => bySlot.set(s.slotId, s));
        snap.docs.forEach((d) => {
          const raw = { id: d.id, ...(d.data() || {}) };
          if (raw.storeId && raw.storeId !== target) return;
          const slotId = String(raw.slotId || raw.id?.split('__')[1] || '').trim().toUpperCase();
          if (!slotId) return;
          const base = bySlot.get(slotId) || { id: `${target}__${slotId}`, storeId: target, slotId };
          bySlot.set(slotId, { ...base, ...raw, storeId: target, slotId });
        });
        emit([...bySlot.values()].sort((a, b) => a.slotId.localeCompare(b.slotId, undefined, { numeric: true })));
      },
      (err) => {
        emit(buildDefault());
        emitErr?.(err);
      },
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedStoreTransfers(storeId, cb, onErr) {
  const target = String(storeId || '').trim();
  const ch = getOrCreateChannel(`store_transfers:${target || 'all'}`, (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'store_transfers'),
      (snap) => {
        let rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
        if (target && target !== 'all') {
          rows = rows.filter((r) => r.fromStoreId === target || r.toStoreId === target || r.storeId === target);
        }
        rows.sort((a, b) => {
          const bMs = Math.max(docMs(b.updatedAt), docMs(b.createdAt), Number(b.createdAtMs) || 0);
          const aMs = Math.max(docMs(a.updatedAt), docMs(a.createdAt), Number(a.createdAtMs) || 0);
          return bMs - aMs;
        });
        emit(rows);
      },
      (err) => {
        emit([]);
        emitErr?.(err);
      },
    ),
  );
  return ch.subscribe(cb, onErr);
}

const ISSUES_HIDDEN_BEFORE_MS = Date.parse('2026-11-30T09:27:00Z');
export function subscribeSharedManagerIssues(cb, onErr) {
  const ch = getOrCreateChannel('manager_issues', (emit, emitErr) =>
    onSnapshot(
      query(collection(getDb(), 'manager_issues'), orderBy('createdAt', 'desc'), limit(300)),
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data() || {};
            const ms = docMs(data.createdAt);
            return {
              id: d.id,
              ...data,
              createdAtDate: ms ? new Date(ms) : new Date(),
            };
          })
          .filter((i) => !i.createdAt || i.createdAtDate.getTime() >= ISSUES_HIDDEN_BEFORE_MS)
          .sort((a, b) => b.createdAtDate - a.createdAtDate);
        emit(list);
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedDarkStoreConfig(docId, cb, onErr) {
  const cleanId = String(docId || '').trim();
  const ch = getOrCreateChannel(`dark_store_config:${cleanId}`, (emit, emitErr) =>
    onSnapshot(
      doc(getDb(), 'dark_store_config', cleanId),
      (snap) => emit(snap.exists() ? snap.data() : null),
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedHostels(cb, onErr) {
  const ch = getOrCreateChannel('b2b_partner', (emit, emitErr) =>
    onSnapshot(
      collection(getDb(), 'b2b_partner'),
      (snap) => {
        const names = [];
        snap.docs.forEach((d) => {
          const data = d.data();
          if (Array.isArray(data?.hostels_name)) {
            data.hostels_name.forEach((name) => {
              if (name && !names.includes(name)) names.push(name);
            });
          }
        });
        emit(names);
      },
      emitErr,
    ),
  );
  return ch.subscribe(cb, onErr);
}

export function subscribeSharedB2bProperties(cb, onErr) {
  const ch = getOrCreateChannel('b2bProperties', (emit, _emitErr) =>
    onSnapshot(
      collection(getDb(), 'b2bProperties'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((p) => p.active !== false && p.name)
          .sort((a, b) => String(a.area || '').localeCompare(String(b.area || '')) || a.name.localeCompare(b.name));
        emit(list);
      },
      () => emit([]),
    ),
  );
  return ch.subscribe(cb, onErr);
}
