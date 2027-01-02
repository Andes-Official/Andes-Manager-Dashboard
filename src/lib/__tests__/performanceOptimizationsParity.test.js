import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  directActivatedMatch,
  getAreaInfo,
  normalizeAreaKey,
  resolveActivatedArea,
} from '../puneAreas.js';
import {
  formatIst24h,
  formatIstTime24h,
  formatShortIstDate,
} from '../timeFormat.js';
import {
  buildB2cRow,
  isRowInDateRange,
  partitionRangeOrders,
  receiptTotals,
} from '../orders.js';
import {
  classifyOrderDelay,
  summarizeLiveDelays,
  formatShortIstDate as formatDelayShortDate,
} from '../delayClassification.js';
import {
  classifyOrderForDispatch,
  buildRiderBreakdownRows,
  summarizeDispatch,
} from '../dispatchTracker.js';
import {
  buildB2cSearchIndex,
  matchB2cRow,
  splitHighlightParts,
  tokenizeQuery,
} from '../b2cSearch.js';
import {
  isTerminalOrderStatus,
  laneMeta,
  stageMeta,
  recommendBagPlacement,
} from '../darkStore.js';
import {
  buildRiderRouteChronology,
  buildRiderTasksMap,
} from '../riderRouteChronology.js';
import {
  clearAllLiveCollections,
  createSharedChannel,
  getLiveCollectionStats,
} from '../liveCollections.js';
import {
  clearUnifiedSubscribersCache,
  loadUnifiedSubscribers,
  readUnifiedSubscribersCache,
} from '../subscribersCache.js';
import {
  clearPricesCatalogCache,
  loadPricesCatalogSwr,
  PRICES_CATALOG_CACHE_KEY,
} from '../pricesCatalogCache.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readRepoFile = (rel) => fs.readFileSync(path.resolve(repoRoot, rel), 'utf8');

test('puneAreas: alias, Marathi Unicode, arterial tie-break, pincode, GPS, and phone non-match', () => {
  assert.equal(directActivatedMatch('Dahanukar Colony Kothrud'), 'Kothrud');
  assert.equal(directActivatedMatch('कोथरूड, पुणे'), 'Kothrud');
  assert.equal(directActivatedMatch('Sinhagad Road, Manik Baug'), 'Sinhagad Road');
  assert.equal(directActivatedMatch('FC Road, Deccan Gymkhana'), 'Deccan');
  assert.equal(normalizeAreaKey('411038 Pune'), 'kothrud');
  // Phone number containing 411038 digits must NOT match pincode 411038
  assert.equal(resolveActivatedArea({ text: 'Call 9841103899 near landmark' }), null);
  assert.equal(normalizeAreaKey('9841103899'), '9841103899');
  // Actual pincode still matches
  assert.equal(resolveActivatedArea({ text: 'Flat 4, Pune 411038' }), 'Kothrud');
  assert.equal(resolveActivatedArea({ text: 'Uttam Nagar 411023' }), 'NDA Road');
  assert.equal(resolveActivatedArea({ lat: 18.5074, lng: 73.8077, text: 'Some street' }), 'Kothrud');
  assert.equal(getAreaInfo('kothrud')?.pincode, '411038');

  const t0 = performance.now();
  for (let i = 0; i < 2000; i += 1) {
    directActivatedMatch('Flat 302, Mayur Colony, Paud Road, Kothrud, Pune 411038');
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `expected 2000 matches under 150ms, got ${elapsedMs.toFixed(1)}ms`);
});

test('timeFormat & delayClassification cached Intl helpers produce exact IST strings', () => {
  const iso = '2026-12-29';
  assert.equal(formatShortIstDate(iso), '29 Dec');
  assert.equal(formatShortIstDate(iso), '29 Dec'); // cache hit
  assert.equal(formatDelayShortDate(iso), '29 Dec');
  assert.match(formatShortIstDate(iso, { weekday: true }), /29 Dec/);
  const dt = Date.parse('2026-12-29T13:30:00Z'); // 19:00 IST
  assert.match(formatIstTime24h(dt), /19:00/);
  assert.match(formatIst24h(dt), /29 Dec.*19:00/);
});

test('orders, delayClassification & dispatchTracker single-pass optimizations preserve exact semantics', () => {
  const refDay = '2026-12-20';
  const nowMs = Date.parse(`${refDay}T06:00:00Z`);
  const orders = [
    {
      id: 'o-delay',
      globalOrderNumber: 101,
      status: 'pending',
      scheduledPickupDate: '2026-12-18',
      pickupDate: '2026-12-18',
      createdAt: '2026-12-17T06:00:00Z',
      userName: 'Alice',
      services: { 'Wash & Fold': 1 },
      perKgDetails: { 'Wash & Fold': { weight: 3, count: 10 } },
      totalCost: 240,
      paymentStatus: 'paid',
    },
    {
      id: 'o-walkin',
      globalOrderNumber: 102,
      status: 'Ready for Delivery',
      isStorePickup: true,
      pickupDate: '2026-12-20',
      dropDate: '2026-12-20',
      createdAt: '2026-12-20T04:00:00Z',
      userName: 'Bob',
      services: { 'Wash & Iron': 1 },
      perKgDetails: { 'Wash & Iron': { weight: 2, count: 6 } },
      totalCost: 180,
      paymentStatus: 'pending',
    },
    {
      id: 'o-delivered',
      globalOrderNumber: 103,
      status: 'delivered',
      pickupDate: '2026-12-18',
      dropDate: '2026-12-20',
      deliveredAt: '2026-12-20T05:00:00Z',
      deliveredMarkedBy: 'rider-1',
      deliveryRiderId: 'rider-1',
      createdAt: '2026-12-18T04:00:00Z',
      userName: 'Cara',
      services: { 'Wash & Fold': 1 },
      perKgDetails: { 'Wash & Fold': { weight: 4, count: 12 } },
      totalCost: 320,
      paymentStatus: 'paid',
      paidAt: '2026-12-20T05:00:00Z',
    },
    {
      id: 'o-cleanup',
      globalOrderNumber: 104,
      status: 'delivered',
      pickupDate: '2026-12-01',
      dropDate: '2026-12-03',
      deliveredAt: '2026-12-20T04:00:00Z',
      createdAt: '2026-12-01T04:00:00Z',
      userName: 'Dave',
      services: { 'Wash & Fold': 1 },
      perKgDetails: { 'Wash & Fold': { weight: 2, count: 5 } },
      totalCost: 150,
    },
  ];
  const riders = [{ id: 'rider-1', name: 'Ravi', onDuty: true, active: true }];

  const liveSummary = summarizeLiveDelays(orders, { referenceDay: refDay, nowMs });
  assert.equal(liveSummary.counts.pickup, 1);
  assert.equal(liveSummary.counts.walkIn, 1);
  assert.equal(liveSummary.counts.opsTotal, 1);
  const d1 = classifyOrderDelay(orders[0], { referenceDay: refDay, nowMs });
  assert.equal(d1.category, 'pickup_delay');
  assert.equal(d1.delayDays, 2);

  const rows = orders.map((o) => buildB2cRow(o, null, {}, refDay));
  const part = partitionRangeOrders(rows, { from: refDay, to: refDay });
  assert.equal(part.deliveredCleanupCount, 1);
  assert.equal(part.riderRows.length, 1);
  assert.equal(part.riderRows[0].id, 'o-delivered');
  assert.equal(part.walkInRows.length, 1);
  assert.equal(isRowInDateRange(rows[2], { from: refDay, to: refDay }, refDay), true);

  const rec = receiptTotals(rows, { from: refDay, to: refDay });
  assert.equal(rec.delivered, 1);

  const classified = orders.map((o) => classifyOrderForDispatch(o, { referenceDay: refDay, nowMs, riders })).filter(Boolean);
  const breakdown = buildRiderBreakdownRows(classified, riders, { referenceDay: refDay });
  assert.equal(breakdown.totalRow.deliveriesTodayDone, 1);
  const disp = summarizeDispatch(classified, { riders, areaFilter: 'Kothrud', referenceDay: refDay });
  assert.ok(Array.isArray(disp.baseFiltered));
});

test('b2cSearch reused Int32Array Damerau-Levenshtein & cached highlight regex parity', () => {
  const rows = [
    {
      id: 'ord-1',
      globalOrderNumber: 555,
      customer: 'Shrikant Kulkarni',
      phone: '9822001122',
      status: 'pending',
      orderStatus: 'pending',
      lines: [{ name: 'Shirt', group: 'iron', qty: 3, kg: 0 }],
      order: { area: 'Kothrud' },
    },
  ];
  const idx = buildB2cSearchIndex(rows, {
    fmtDay: (d) => d,
    groupLabel: { iron: 'Only Iron' },
    leadLabels: {},
    stageOf: () => 'placed',
    isSubscriptionRow: () => false,
  });
  const tokens = tokenizeQuery('shrit'); // adjacent transposition -> shirt
  const match = matchB2cRow(idx.get('ord-1'), tokens);
  assert.ok(match);
  assert.equal(match.isFuzzy, true);

  const exactParts = splitHighlightParts('Kothrud Shirt Ironing', ['shirt']);
  assert.ok(exactParts.some((p) => p.hit && p.text.toLowerCase() === 'shirt'));
  const exactParts2 = splitHighlightParts('Cotton Shirt', ['shirt']); // regex cache hit
  assert.ok(exactParts2.some((p) => p.hit && p.text.toLowerCase() === 'shirt'));
});

test('darkStore O(1) maps/set and riderRouteChronology single-pass dedupe', () => {
  assert.equal(laneMeta('dry_clean').id, 'dry_clean');
  assert.equal(laneMeta('nonexistent').id, 'wash_fold');
  assert.equal(stageMeta('ready_for_dispatch').id, 'ready_for_dispatch');
  assert.equal(isTerminalOrderStatus('delivered'), true);
  assert.equal(isTerminalOrderStatus('not delivered'), false);
  assert.equal(isTerminalOrderStatus('washing'), false);

  const placement = recommendBagPlacement({
    bag: { id: 'B1', status: 'in_store', bag_stage: 'ready_for_dispatch', current_order_id: 'O1', service_lane: 'wash_fold' },
    order: { id: 'O1', area: 'Kothrud', status: 'ready for delivery' },
    slots: [{ slotId: 'G1', rackCode: 'G', shelf: '1', purpose: 'dispatch_ready', areas: ['Kothrud'], capacity: 4, usedUnits: 0 }],
    racks: [{ code: 'G', purpose: 'dispatch_ready', areas: ['Kothrud'] }],
  });
  assert.equal(placement.slotId, 'G1');
  assert.equal(placement.deliveryRack, 'G');

  const tasks = buildRiderTasksMap([
    { id: 't1', status: 'pending', riderId: 'r1', globalOrderNumber: 12 },
    { id: 't2', status: 'out for delivery', deliveryRiderId: 'r1', globalOrderNumber: 13 },
  ]);
  assert.equal(tasks.get('r1').total, 2);
  assert.equal(tasks.get('r1').activeTask.orderNumber, '13');

  const baseMs = Date.parse('2026-12-20T05:00:00Z');
  const chrono = buildRiderRouteChronology({
    dateStr: '2026-12-20',
    gpsTrail: [
      { lat: 18.5074, lng: 73.8077, tsMs: baseMs, kind: 'ping' },
      { lat: 18.5074, lng: 73.8077, tsMs: baseMs + 5000, kind: 'ping' }, // duplicate within 30s & 15m
      { lat: 18.5200, lng: 73.8400, tsMs: baseMs + 120000, kind: 'ping' },
    ],
  });
  assert.equal(chrono.pingCount, 2);
});

test('liveCollections ref-counts, delivers warm snapshots synchronously, keeps grace, and clears cleanly', async () => {
  clearAllLiveCollections();
  let starts = 0;
  let stops = 0;
  let emitFn = null;
  const ch = createSharedChannel(
    'test_channel',
    (emit) => {
      starts += 1;
      emitFn = emit;
      return () => { stops += 1; };
    },
    { graceMs: 40 },
  );

  const gotA = [];
  const gotB = [];
  const unsubA = ch.subscribe((v) => gotA.push(v));
  assert.equal(starts, 1);
  assert.equal(ch.getRefCount(), 1);
  emitFn({ count: 7 });
  assert.deepEqual(gotA, [{ count: 7 }]);

  // 2nd subscriber gets cached snapshot synchronously with 0 extra starts
  const unsubB = ch.subscribe((v) => gotB.push(v));
  assert.equal(starts, 1);
  assert.equal(ch.getRefCount(), 2);
  assert.deepEqual(gotB, [{ count: 7 }]);

  unsubA();
  unsubB();
  assert.equal(ch.getRefCount(), 0);
  // Grace period keeps listener alive briefly
  assert.equal(stops, 0);
  assert.ok(getLiveCollectionStats().some((s) => s.key === 'test_channel' && s.warm));

  await new Promise((r) => setTimeout(r, 70));
  assert.equal(stops, 1);

  // Re-subscribing after clearAllLiveCollections resets everything immediately
  clearAllLiveCollections();
  assert.equal(getLiveCollectionStats().length, 0);
});

test('subscribersCache: full satisfies light, concurrent calls dedupe to 1 CF call, force bypasses', async () => {
  clearUnifiedSubscribersCache();
  let cfCalls = 0;
  const fetcher = async ({ light }) => {
    cfCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return {
      subscribers: [{ uid: 's1', light }],
      passHolders: [{ uid: 'p1' }],
    };
  };

  // Concurrent light callers share 1 CF invocation
  const [a, b] = await Promise.all([
    loadUnifiedSubscribers(fetcher, { light: true }),
    loadUnifiedSubscribers(fetcher, { light: true }),
  ]);
  assert.equal(cfCalls, 1);
  assert.deepEqual(a, b);

  // Cached light satisfies subsequent light call (0 extra CF calls)
  await loadUnifiedSubscribers(fetcher, { light: true });
  assert.equal(cfCalls, 1);

  // Upgrading to full makes 1 call; afterward, light is satisfied by full (0 extra CF calls)
  await loadUnifiedSubscribers(fetcher, { light: false });
  assert.equal(cfCalls, 2);
  assert.equal(readUnifiedSubscribersCache({ requireFull: true })?.mode, 'full');

  await loadUnifiedSubscribers(fetcher, { light: true });
  assert.equal(cfCalls, 2);

  // Force bypasses cache
  await loadUnifiedSubscribers(fetcher, { light: true, force: true });
  assert.equal(cfCalls, 3);

  clearUnifiedSubscribersCache();
  assert.equal(readUnifiedSubscribersCache({ requireFull: false }), null);
});

test('liveCollections recovers cleanly after onSnapshot error', async () => {
  clearAllLiveCollections();
  let starts = 0;
  let emitData = null;
  let emitErr = null;
  const ch = createSharedChannel(
    'test_recovery',
    (emit, onError) => {
      starts += 1;
      emitData = emit;
      emitErr = onError;
      return () => {};
    },
    { graceMs: 0, retryDelaysMs: [20, 40] },
  );

  const got = [];
  const errs = [];
  const unsub = ch.subscribe((v) => got.push(v), (e) => errs.push(e));
  assert.equal(starts, 1);

  emitErr(new Error('transient'));
  assert.equal(errs.length, 1);
  assert.equal(ch.isActive(), false);

  await new Promise((r) => setTimeout(r, 45));
  assert.equal(starts, 2);
  emitData({ recovered: true });
  assert.deepEqual(got, [{ recovered: true }]);
  assert.equal(ch.isActive(), true);

  unsub();
  clearAllLiveCollections();
});

test('pricesCatalogCache performs true SWR revalidation, respects TTL, and clears on logout', async () => {
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });

  try {
    clearPricesCatalogCache();
    let calls = 0;
    let revalidated = 0;
    const t0 = 1_700_000_000_000;
    const fetcher = async () => {
      calls += 1;
      return { shirt: { price: calls * 10 } };
    };

    const first = await loadPricesCatalogSwr(fetcher, {
      now: t0,
      nowFn: () => t0,
      onRevalidated: () => { revalidated += 1; },
    });
    assert.deepEqual(first, { shirt: { price: 10 } });
    assert.equal(calls, 1);
    assert.equal(revalidated, 1);
    assert.ok(store.has(PRICES_CATALOG_CACHE_KEY));

    // Fresh hit within 5m revalidate window -> 0 fetches
    const freshHit = await loadPricesCatalogSwr(fetcher, {
      now: t0 + 60_000,
      nowFn: () => t0 + 60_000,
    });
    assert.deepEqual(freshHit, { shirt: { price: 10 } });
    assert.equal(calls, 1);

    // Past 5m revalidateMs but within 4h ttlMs -> returns stale immediately & refreshes in background
    const staleHit = await loadPricesCatalogSwr(fetcher, {
      now: t0 + 6 * 60_000,
      nowFn: () => t0 + 6 * 60_000,
      onRevalidated: () => { revalidated += 1; },
    });
    assert.deepEqual(staleHit, { shirt: { price: 10 } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls, 2);
    assert.equal(revalidated, 2);

    const updated = await loadPricesCatalogSwr(fetcher, {
      now: t0 + 6 * 60_000 + 1000,
      nowFn: () => t0 + 6 * 60_000 + 1000,
    });
    assert.deepEqual(updated, { shirt: { price: 20 } });

    // Past 4h ttlMs -> blocking refresh
    const expired = await loadPricesCatalogSwr(fetcher, {
      now: t0 + 5 * 60 * 60_000,
      nowFn: () => t0 + 5 * 60 * 60_000,
    });
    assert.deepEqual(expired, { shirt: { price: 30 } });
    assert.equal(calls, 3);

    clearPricesCatalogCache();
    assert.equal(store.has(PRICES_CATALOG_CACHE_KEY), false);
  } finally {
    clearPricesCatalogCache();
    if (origDesc) Object.defineProperty(globalThis, 'localStorage', origDesc);
    else delete globalThis.localStorage;
  }
});

test('guardrails: LiveTeamMapTab declares isDark before use & sw.js trims only /assets/', () => {
  const mapSrc = readRepoFile('src/components/Ops/LiveTeamMapTab.jsx');
  const isDarkDeclIdx = mapSrc.indexOf("const isDark = themeName !== 'light'");
  const effectiveMapDarkIdx = mapSrc.indexOf('const effectiveMapDark =');
  const activeEsriIdx = mapSrc.indexOf('const activeEsriPreset = resolveEsriBasemap(mapTheme, isDark)');
  assert.ok(isDarkDeclIdx > -1, 'isDark declaration missing');
  assert.ok(effectiveMapDarkIdx > isDarkDeclIdx, 'effectiveMapDark used before isDark declaration');
  assert.ok(activeEsriIdx > isDarkDeclIdx, 'activeEsriPreset used before isDark declaration');

  const swSrc = readRepoFile('public/sw.js');
  assert.match(swSrc, /andes-manager-pwa-v3/);
  assert.match(swSrc, /pathname\.startsWith\('\/assets\/'\)/);
  assert.match(swSrc, /trimAssetCache/);
  assert.doesNotMatch(swSrc, /function trimCache\(/);
  assert.match(swSrc, /isUnhashedStaticIcon/);
});
