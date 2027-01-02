import { extractOrderCoordinates, STORE_HQ } from './puneAreas';
import { collectRiderPartialTrips } from './partialDelivery';
import { isTestOrderLike, resolveActiveLegAndRider } from './orders.js';

function toMs(val) {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') {
    try {
      const m = val.toMillis();
      return Number.isFinite(m) ? m : 0;
    } catch { return 0; }
  }
  if (typeof val?.toDate === 'function') {
    try {
      const d = val.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : 0;
    } catch { return 0; }
  }
  if (typeof val?.seconds === 'number' && Number.isFinite(val.seconds)) return val.seconds * 1000;
  if (typeof val?._seconds === 'number' && Number.isFinite(val._seconds)) return val._seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function istDateKeyFromMs(ms) {
  if (!ms) return '';
  return new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function getOrderActiveLeg(o) {
  if (!o || isTestOrderLike(o)) return null;
  return resolveActiveLegAndRider(o).leg;
}

export function getActiveRiderId(o) {
  if (!o || isTestOrderLike(o)) return '';
  return resolveActiveLegAndRider(o).riderId;
}

/** Formats order references cleanly and never exposes raw Firestore doc IDs as "#efEVy7...". */
export function formatOrderRefDisplay(orderOrNum, fallbackDocId = '', ordersById = null) {
  const isObj = orderOrNum && typeof orderOrNum === 'object';
  const lookupOrder = isObj ? orderOrNum : (fallbackDocId && ordersById?.get ? ordersById.get(fallbackDocId) : null);
  const raw = isObj
    ? (orderOrNum.globalOrderNumber ?? orderOrNum.orderNumber ?? orderOrNum.order_global_number)
    : orderOrNum;
  const lookupNum = lookupOrder?.globalOrderNumber ?? lookupOrder?.orderNumber ?? lookupOrder?.order_global_number;
  for (const cand of [raw, lookupNum]) {
    const clean = String(cand ?? '').trim().replace(/^#+/, '');
    if (!clean) continue;
    // Accept numeric order numbers and short human codes; reject raw 15+ char Firestore doc IDs.
    if (/^\d+$/.test(clean) && clean.length <= 10) return clean;
    if (/^[A-Z0-9-]{3,10}$/i.test(clean) && !/[a-z].*[A-Z]|[A-Z].*[a-z]/.test(clean)) return clean;
  }
  return '';
}

function orderNumberOf(o) {
  return formatOrderRefDisplay(o) || 'Order';
}

function areaLabelOf(o) {
  return String(o?.area || o?.areaKey || o?.location?.area || '').trim();
}

export function buildRiderTasksMap(openOrders = []) {
  const map = new Map();
  const ensure = (rid) => {
    if (!map.has(rid)) map.set(rid, { pickups: [], deliveries: [], total: 0, activeTask: null });
    return map.get(rid);
  };

  for (const o of openOrders) {
    if (!o || isTestOrderLike(o)) continue;
    const { riderId: rid, leg } = resolveActiveLegAndRider(o);
    if (!rid || !leg) continue;
    const status = String(o?.rawStatus || o?.status || o?.zoneStatus || '').trim();
    const task = {
      id: String(o?.id || ''),
      orderNumber: orderNumberOf(o),
      leg,
      status,
      customerName: String(o?.userName || o?.customerName || o?.name || '').trim(),
      area: areaLabelOf(o),
      scheduledDate: String(leg === 'delivery' ? (o?.dropDate || o?.deliveryDate || '') : (o?.pickupDate || '')).trim(),
      scheduledTime: String(leg === 'delivery' ? (o?.dropTime || o?.deliveryTimeSlot || '') : (o?.pickupTime || o?.pickupTimeSlot || '')).trim(),
      inTransit: /out for delivery|partner on the way/i.test(status),
    };
    const bucket = ensure(rid);
    if (leg === 'delivery') bucket.deliveries.push(task);
    else bucket.pickups.push(task);
    bucket.total += 1;
  }

  for (const bucket of map.values()) {
    const byPriority = (a, b) => Number(b.inTransit) - Number(a.inTransit);
    bucket.pickups.sort(byPriority);
    bucket.deliveries.sort(byPriority);
    bucket.activeTask =
      bucket.deliveries.find((t) => t.inTransit) ||
      bucket.pickups.find((t) => t.inTransit) ||
      bucket.deliveries[0] ||
      bucket.pickups[0] ||
      null;
  }
  return map;
}

export function mergeTrailPoints(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const pt of list) {
      const lat = Number(pt?.lat ?? pt?.latitude);
      const lng = Number(pt?.lng ?? pt?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
      const tsMs = toMs(pt?.tsMs ?? pt?.at ?? pt?.timestamp);
      const key = `${tsMs}|${lat.toFixed(5)}|${lng.toFixed(5)}`;
      if (tsMs && seen.has(key)) continue;
      if (tsMs) seen.add(key);
      out.push({
        lat,
        lng,
        tsMs,
        kind: String(pt?.kind || 'ping'),
        leg: String(pt?.leg || '').trim().toLowerCase(),
        orderNumber: String(pt?.orderNumber || '').trim(),
        acc: Number.isFinite(Number(pt?.acc ?? pt?.accuracy)) ? Math.round(Number(pt?.acc ?? pt?.accuracy)) : null,
      });
    }
  }
  out.sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));
  return out;
}

export function buildRiderRouteChronology({
  dateStr,
  gpsTrail = [],
  shiftDoc = null,
  orders = [],
  riderId = '',
  partialHistory = null,
  hq = STORE_HQ,
} = {}) {
  const events = [];
  const onDate = (ms) => ms > 0 && istDateKeyFromMs(ms) === dateStr;

  if (shiftDoc) {
    const ciMs = toMs(shiftDoc.check_in_at_ms ?? shiftDoc.check_in_at);
    if (onDate(ciMs)) {
      events.push({
        tsMs: ciMs,
        kind: 'shift_in',
        pinKind: 'shift',
        title: 'Shift Check-In',
        subtitle: 'Started duty at Store HQ',
        lat: hq.lat,
        lng: hq.lng,
        orderNumber: '',
      });
    }
    const coMs = toMs(shiftDoc.check_out_at_ms ?? shiftDoc.check_out_at);
    if (onDate(coMs)) {
      events.push({
        tsMs: coMs,
        kind: 'shift_out',
        pinKind: 'shift',
        title: 'Shift Check-Out',
        subtitle: 'Ended duty shift',
        lat: hq.lat,
        lng: hq.lng,
        orderNumber: '',
      });
    }
  }

  for (const pt of gpsTrail || []) {
    const lat = Number(pt?.lat);
    const lng = Number(pt?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
    const tsMs = toMs(pt?.tsMs ?? pt?.at ?? pt?.timestamp);
    if (dateStr && !onDate(tsMs)) continue;
    const legUpper = String(pt?.leg || '').trim().toUpperCase();
    const ordNo = formatOrderRefDisplay(pt?.orderNumber, '');
    const distM = haversineMeters(hq.lat, hq.lng, lat, lng);
    const distText = distM < 1000 ? `${Math.round(distM)} m from HQ` : `${(distM / 1000).toFixed(1)} km from HQ`;
    events.push({
      tsMs,
      kind: 'gps_ping',
      pinKind: 'ping',
      title: legUpper ? `GPS · ${legUpper}${ordNo ? ` #${ordNo}` : ''}` : 'GPS Ping',
      subtitle: `${String(pt?.kind || 'ping').replaceAll('_', ' ')} · ${distText}`,
      lat,
      lng,
      orderNumber: ordNo,
    });
  }

  for (const o of orders || []) {
    const ordNo = orderNumberOf(o);
    const ordTag = ordNo === 'Order' ? 'Order' : `#${ordNo}`;
    const cust = String(o?.userName || o?.customerName || o?.name || '').trim();
    const area = areaLabelOf(o);
    const sub = [cust, area].filter(Boolean).join(' · ');
    const coords = extractOrderCoordinates(o, null);
    const ztRaw = o?.zoneTimes && typeof o.zoneTimes === 'object' ? o.zoneTimes : {};
    const zt = {};
    for (const [k, v] of Object.entries(ztRaw)) {
      zt[String(k || '').toLowerCase().trim()] = v;
    }

    const pickMs = toMs(o?.pickedUpAt ?? o?.pickupCompletedAt ?? zt['order picked up'] ?? zt['picked up']);
    if (onDate(pickMs)) {
      events.push({
        tsMs: pickMs,
        kind: 'pickup',
        pinKind: 'pickup',
        title: `Picked Up ${ordTag}`,
        subtitle: sub || 'Customer pickup',
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        orderNumber: ordNo,
      });
    }

    const storeMs = toMs(o?.reachedStoreAt ?? zt['reached laundry facility'] ?? zt['reached store']);
    if (onDate(storeMs)) {
      events.push({
        tsMs: storeMs,
        kind: 'store_hq',
        pinKind: 'hq',
        title: `Dropped at Store ${ordTag}`,
        subtitle: sub || 'Dark Store HQ',
        lat: hq.lat,
        lng: hq.lng,
        orderNumber: ordNo,
      });
    }

    const ofdMs = toMs(
      o?.collectedFromStoreAt ?? o?.outForDeliveryAt ?? zt['delivery partner on the way'] ?? zt['out for delivery']
    );
    if (onDate(ofdMs)) {
      events.push({
        tsMs: ofdMs,
        kind: 'out_for_delivery',
        pinKind: 'delivery',
        title: `Out for Delivery ${ordTag}`,
        subtitle: sub || 'Dispatched from HQ',
        lat: hq.lat,
        lng: hq.lng,
        orderNumber: ordNo,
      });
    }

    const delMs = toMs(o?.deliveredAt ?? o?.deliveryCompletedAt ?? o?.juteBagsDeliveredAt ?? zt['delivered']);
    if (onDate(delMs)) {
      events.push({
        tsMs: delMs,
        kind: 'delivery',
        pinKind: 'delivery',
        title: `Delivered ${ordTag}`,
        subtitle: sub || 'Customer drop',
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        orderNumber: ordNo,
      });
    }
  }

  if (riderId || partialHistory) {
    const partialRes = collectRiderPartialTrips(
      { id: riderId, partialHistory },
      orders,
      dateStr ? { dateFrom: dateStr, dateTo: dateStr } : {},
    );
    for (const trip of partialRes.trips) {
      const ordNo = formatOrderRefDisplay(trip.globalOrderNumber, trip.orderId) || 'Order';
      const ordTag = ordNo === 'Order' ? 'Order' : `#${ordNo}`;
      const bagLabel = trip.bagIds.length ? `${trip.bagIds.length} bag${trip.bagIds.length === 1 ? '' : 's'}` : 'part bags';
      const paidLabel = trip.amountPaid > 0 ? `₹${Math.round(trip.amountPaid).toLocaleString('en-IN')}` : '₹0';
      events.push({
        tsMs: trip.atMs,
        kind: 'partial_delivery',
        pinKind: 'delivery',
        title: `Part Delivery ${ordTag}`,
        subtitle: `${bagLabel} · ${paidLabel}${trip.userName ? ` · ${trip.userName}` : ''}`,
        lat: null,
        lng: null,
        orderNumber: ordNo,
      });
    }
  }

  events.sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));

  const deduped = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const evMs = ev.tsMs || 0;
    let dup = false;
    for (let j = deduped.length - 1; j >= 0; j -= 1) {
      const prev = deduped[j];
      const delta = evMs - (prev.tsMs || 0);
      if (delta > 60000) break;
      if (prev.kind !== ev.kind) continue;
      if (ev.kind === 'gps_ping' && prev.lat != null && ev.lat != null) {
        if (delta < 30000 && haversineMeters(prev.lat, prev.lng, ev.lat, ev.lng) < 15) {
          dup = true;
          break;
        }
      } else if (prev.orderNumber === ev.orderNumber) {
        dup = true;
        break;
      }
    }
    if (!dup) deduped.push(ev);
  }

  let lastLat = null;
  let lastLng = null;
  let totalMeters = 0;
  let pickupsDone = 0;
  let deliveriesDone = 0;
  let partialDeliveriesDone = 0;
  let pingCount = 0;
  let shiftCount = 0;
  let otherStopsCount = 0;
  const enriched = deduped.map((ev) => {
    let segmentMeters = 0;
    if (ev.lat != null && ev.lng != null) {
      if (lastLat != null && lastLng != null) {
        const d = haversineMeters(lastLat, lastLng, ev.lat, ev.lng);
        segmentMeters = d < 5 ? 0 : d;
      }
      totalMeters += segmentMeters;
      lastLat = ev.lat;
      lastLng = ev.lng;
    }
    if (ev.kind === 'pickup') pickupsDone += 1;
    else if (ev.kind === 'delivery') deliveriesDone += 1;
    else if (ev.kind === 'partial_delivery') partialDeliveriesDone += 1;
    else if (ev.kind === 'gps_ping') pingCount += 1;
    else if (ev.kind === 'shift_in' || ev.kind === 'shift_out') shiftCount += 1;
    else otherStopsCount += 1;
    return { ...ev, segmentMeters, cumulativeMeters: totalMeters };
  });

  return {
    events: enriched,
    totalMeters,
    totalKm: totalMeters / 1000,
    pickupsDone,
    deliveriesDone,
    partialDeliveriesDone,
    pingCount,
    shiftCount,
    otherStopsCount,
  };
}
