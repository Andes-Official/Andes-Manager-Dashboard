import { bagDisplayCode, laneMeta, parseBagCode, stageMeta } from './darkStore';

const META_SERVICE_KEYS = new Set([
  'name',
  'service',
  'serviceName',
  'category',
  'price',
  'rate',
  'amount',
  'total',
  'unit',
  'id',
  '_id',
]);

function cleanServiceLabel(raw) {
  return String(raw || '')
    .replace(/_(regular|instant|premium|express)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function toPositiveIntOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function parseOrderContents(orderDoc) {
  if (!orderDoc || typeof orderDoc !== 'object') {
    return {
      lines: [],
      totalPieces: 0,
      weightKg: 0,
      amount: 0,
      originalAmount: 0,
      paymentStatus: '',
      paymentMethod: '',
      customerName: '',
      customerPhone: '',
      addressText: '',
      pickupRider: '',
      deliveryRider: '',
      notes: '',
    };
  }

  const lines = [];
  const pushLine = (label, qty = 0, kg = 0, note = '') => {
    const clean = cleanServiceLabel(label);
    if (!clean) return;
    lines.push({
      label: clean,
      qty: toNum(qty),
      kg: Math.round(toNum(kg) * 100) / 100,
      note: String(note || '').trim(),
    });
  };

  const ingestCollection = (raw, tag = '') => {
    if (!raw) return;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          pushLine(item, 1, 0, tag);
        } else if (item && typeof item === 'object') {
          const named = item.name ?? item.service ?? item.serviceName ?? item.title ?? item.itemName ?? item.item;
          const qty = item.quantity ?? item.qty ?? item.pieces ?? item.piece ?? item.count ?? 0;
          const kg = item.weightKg ?? item.kg ?? item.weight ?? 0;
          if (named) {
            pushLine(named, qty || (kg ? 0 : 1), kg, item.category || tag);
          } else {
            for (const [k, v] of Object.entries(item)) {
              if (META_SERVICE_KEYS.has(k)) continue;
              if (v && typeof v === 'object') {
                pushLine(k, v.quantity ?? v.qty ?? v.count ?? 1, v.kg ?? v.weightKg ?? 0, tag);
              } else {
                const n = toNum(v);
                if (n > 0) pushLine(k, n, 0, tag);
              }
            }
          }
        }
      }
    } else if (typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (META_SERVICE_KEYS.has(k)) continue;
        if (v && typeof v === 'object') {
          pushLine(v.name || k, v.quantity ?? v.qty ?? v.pieces ?? v.count ?? 1, v.kg ?? v.weightKg ?? 0, v.category || tag);
        } else {
          const n = toNum(v);
          if (n > 0) pushLine(k, n, 0, tag);
        }
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      pushLine(raw, 1, 0, tag);
    }
  };

  ingestCollection(orderDoc.services);
  ingestCollection(orderDoc.extraServices, 'Add-on');
  ingestCollection(orderDoc.items);
  ingestCollection(orderDoc.dryCleaningItems, 'Dry Clean');

  if (lines.length === 0 && orderDoc.service) {
    pushLine(orderDoc.service, toNum(orderDoc.clothesCount) || 1, 0);
  }
  if (orderDoc.clothes && typeof orderDoc.clothes === 'string' && orderDoc.clothes.trim()) {
    const clothesStr = orderDoc.clothes.trim();
    if (!lines.some((l) => l.label.toLowerCase() === clothesStr.toLowerCase())) {
      pushLine(`Clothes: ${clothesStr}`, /^\d+$/.test(clothesStr) ? Number(clothesStr) : 0, 0, 'Hostel Entry');
    }
  }

  const totalPieces =
    toNum(orderDoc.clothesCount) ||
    lines.reduce((sum, l) => sum + (l.qty > 0 ? l.qty : 0), 0);

  const weightKg =
    Math.round(
      toNum(
        orderDoc.riderRecordedWeightKg ??
          orderDoc.clothesWeightKg ??
          orderDoc.internalWeightKg ??
          orderDoc.weightKg ??
          orderDoc.weight,
      ) * 100,
    ) / 100;

  const amount = toNum(orderDoc.totalCost ?? orderDoc.totalAmount ?? orderDoc.price);
  const originalAmount = toNum(orderDoc.originalTotalCost);
  const customerName = String(orderDoc.userName || orderDoc.customerName || '').trim();
  const customerPhone = String(orderDoc.userMobile || orderDoc.phone || orderDoc.customerPhone || '').trim();
  const hostelLine = [orderDoc.hostel, orderDoc.room ? `Room ${orderDoc.room}` : ''].filter(Boolean).join(' · ');
  const addressText = String(orderDoc.address || orderDoc.customerAddress || hostelLine || orderDoc.area || '').trim();
  const pickupRider = String(orderDoc.riderName || orderDoc.pickupRiderName || orderDoc.riderId || '').trim();
  const deliveryRider = String(orderDoc.deliveryRiderName || orderDoc.deliveryRiderId || '').trim();
  const notes = [orderDoc.dark_store_note, orderDoc.specialInstructions, orderDoc.notes, orderDoc.note, orderDoc.pickupNote]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .join(' · ');

  return {
    lines,
    totalPieces,
    weightKg,
    amount,
    originalAmount,
    paymentStatus: String(orderDoc.paymentStatus || '').trim(),
    paymentMethod: String(orderDoc.paymentMethod || '').trim(),
    customerName,
    customerPhone,
    addressText,
    pickupRider,
    deliveryRider,
    notes,
  };
}

export function resolveOrderLinkedBags(orderId, orderDoc, allBags = []) {
  const cleanOrderId = String(orderId || orderDoc?.id || '').trim();
  if (!cleanOrderId && !orderDoc) return [];

  const bagIndex = new Map();
  for (const b of allBags || []) {
    if (!b?.id) continue;
    bagIndex.set(String(b.id).toUpperCase(), b);
    if (b.short_code) bagIndex.set(String(b.short_code).toUpperCase(), b);
    if (b.pending_short_code) bagIndex.set(String(b.pending_short_code).toUpperCase(), b);
    if (Array.isArray(b.legacy_ids)) {
      for (const lid of b.legacy_ids) {
        if (lid) bagIndex.set(String(lid).toUpperCase(), b);
      }
    }
  }

  const readySet = new Set((Array.isArray(orderDoc?.readyBagIds) ? orderDoc.readyBagIds : []).map((x) => parseBagCode(x).toUpperCase()));
  const releasedSet = new Set((Array.isArray(orderDoc?.receivedJuteBagIds) ? orderDoc.receivedJuteBagIds : []).map((x) => parseBagCode(x).toUpperCase()));
  const deliverySet = new Set((Array.isArray(orderDoc?.deliveryJuteBagIds) ? orderDoc.deliveryJuteBagIds : []).map((x) => parseBagCode(x).toUpperCase()));

  const merged = new Map();

  const upsert = (rawId, extra = {}) => {
    const clean = parseBagCode(rawId) || String(rawId || '').trim();
    if (!clean) return;
    const upper = clean.toUpperCase();
    const matched = extra.bagObj || bagIndex.get(upper) || bagIndex.get(String(rawId || '').toUpperCase()) || null;
    const key = (matched?.id || clean).toUpperCase();
    const prev = merged.get(key) || {};
    const id = matched?.id || prev.id || clean;
    const shortCode = matched?.short_code || prev.shortCode || '';
    const displayCode = matched ? bagDisplayCode(matched) : prev.displayCode || clean;
    const lane = matched?.service_lane || prev.service_lane || '';
    const stage = matched?.bag_stage || prev.bag_stage || '';
    const lm = lane ? laneMeta(lane) : null;
    const sm = stage ? stageMeta(stage) : null;
    const isReady =
      Boolean(prev.isReady) ||
      readySet.has(upper) ||
      readySet.has(String(id).toUpperCase()) ||
      stage === 'ready_for_dispatch' ||
      stage === 'out_for_delivery';
    const isReleased =
      Boolean(prev.isReleased) ||
      releasedSet.has(upper) ||
      releasedSet.has(String(id).toUpperCase());

    const clothCount =
      toPositiveIntOrNull(
        matched?.cloth_count ??
          matched?.cloth_count_verified ??
          matched?.verified_cloth_count,
      ) ??
      prev.clothCount ??
      null;
    const rawBagNotes = Array.isArray(matched?.bag_notes)
      ? matched.bag_notes
      : Array.isArray(prev.bagNotes)
        ? prev.bagNotes
        : [];
    const latestBagNote = String(
      matched?.latest_bag_note ||
        (rawBagNotes.length ? rawBagNotes[rawBagNotes.length - 1]?.text : '') ||
        prev.latestBagNote ||
        '',
    ).trim();

    merged.set(key, {
      id,
      displayCode,
      shortCode,
      status: matched?.status || prev.status || '',
      bag_stage: stage,
      stageLabel: sm ? sm.label : '',
      service_lane: lane,
      laneLabel: lm ? lm.label : '',
      laneColor: lm ? lm.color : '#475569',
      slot_id: matched?.slot_id || prev.slot_id || '',
      service: extra.service || prev.service || matched?.current_service || '',
      clothCount,
      bagNotes: rawBagNotes,
      latestBagNote,
      isReady,
      isReleased,
      isDeliveryBag: Boolean(prev.isDeliveryBag) || deliverySet.has(upper) || deliverySet.has(String(id).toUpperCase()),
      isLiveLinked: Boolean(prev.isLiveLinked || extra.isLiveLinked || (matched?.current_order_id && matched.current_order_id === cleanOrderId)),
      bagObj: matched || prev.bagObj || null,
    });
  };

  for (const b of allBags || []) {
    if (cleanOrderId && String(b?.current_order_id || '').trim() === cleanOrderId) {
      upsert(b.id, { bagObj: b, service: b.current_service, isLiveLinked: true });
    }
  }

  if (Array.isArray(orderDoc?.bags)) {
    for (const item of orderDoc.bags) {
      if (item && typeof item === 'object' && item.bagId) {
        upsert(item.bagId, { service: item.service || '' });
      }
    }
  }
  for (const arr of [orderDoc?.juteBagIds, orderDoc?.deliveryJuteBagIds, orderDoc?.receivedJuteBagIds, orderDoc?.readyBagIds]) {
    if (Array.isArray(arr)) {
      for (const bid of arr) {
        if (bid) upsert(bid);
      }
    }
  }
  if (orderDoc?.juteBagId) upsert(orderDoc.juteBagId);
  if (orderDoc?.bagId) upsert(orderDoc.bagId);

  return Array.from(merged.values());
}

export function hhmmToMins(val) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(val || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function computeWindowSpanMins(start, end) {
  const s = hhmmToMins(start);
  const e = hhmmToMins(end);
  if (s == null || e == null) return 0;
  let diff = e - s;
  if (diff < 0) diff += 1440;
  return diff;
}

export const BREAK_POLICY_MODES = [
  { id: 'anytime', label: 'Fixed Duration Anytime' },
  { id: 'window_capped', label: 'Duration Inside Time Window (e.g. 60m in 13:00–14:15)' },
  { id: 'fixed_window', label: 'Strict Time Period Only' },
  { id: 'split_flexible', label: 'Flexible Split Breaks' },
];

export function normalizeBreakPolicyPayload(form = {}) {
  const mode = BREAK_POLICY_MODES.some((m) => m.id === form.break_policy_mode) ? form.break_policy_mode : 'anytime';
  const totalMins = Math.max(0, Math.min(240, Math.round(Number(form.break_duration_mins ?? form.break_allowance_mins ?? 60) || 0)));
  const winStart = /^\d{1,2}:\d{2}$/.test(String(form.break_window_start || '').trim()) ? String(form.break_window_start).trim() : '';
  const winEnd = /^\d{1,2}:\d{2}$/.test(String(form.break_window_end || '').trim()) ? String(form.break_window_end).trim() : '';
  const winAllow = Math.max(0, Math.min(240, Math.round(Number(form.break_window_allowance_mins ?? totalMins) || 0)));
  const grace = Math.max(0, Math.min(60, Math.round(Number(form.break_grace_mins ?? 0) || 0)));
  const maxSplits = Math.max(1, Math.min(5, Math.round(Number(form.break_max_splits ?? (mode === 'split_flexible' ? 2 : 1)) || 1)));
  const enforceWindow = Boolean(form.break_enforce_window);

  return {
    break_duration_mins: totalMins,
    break_allowance_mins: totalMins,
    break_policy_mode: mode,
    break_window_start: winStart,
    break_window_end: winEnd,
    break_window_allowance_mins: winAllow,
    break_grace_mins: grace,
    break_max_splits: maxSplits,
    break_enforce_window: enforceWindow,
  };
}

export function formatBreakPolicySummary(worker = {}) {
  const total = Number(worker.break_duration_mins ?? worker.break_allowance_mins ?? 60);
  const mode = worker.break_policy_mode || 'anytime';
  const winStart = String(worker.break_window_start || '').trim();
  const winEnd = String(worker.break_window_end || '').trim();
  const hasWin = Boolean(winStart && winEnd);
  const winSpan = hasWin ? computeWindowSpanMins(winStart, winEnd) : 0;
  const winAllow = Number(worker.break_window_allowance_mins ?? total);
  const grace = Number(worker.break_grace_mins || 0);
  const splits = Number(worker.break_max_splits || 1);

  const parts = [];
  if (mode === 'window_capped' && hasWin) {
    parts.push(`${winAllow}m allowed in ${winStart}–${winEnd}${winSpan > 0 ? ` (${winSpan}m window)` : ''}`);
    if (total !== winAllow) parts.push(`${total}m total budget`);
  } else if (mode === 'fixed_window' && hasWin) {
    parts.push(`Window ${winStart}–${winEnd} (${total}m allowed)`);
  } else if (mode === 'split_flexible') {
    parts.push(`${total}m across up to ${splits} breaks`);
    if (hasWin) parts.push(`window ${winStart}–${winEnd} (${winAllow}m)`);
  } else {
    parts.push(`${total}m break`);
    if (hasWin) parts.push(`window ${winStart}–${winEnd} (${winAllow}m)`);
  }

  if (grace > 0) parts.push(`+${grace}m grace`);
  if (worker.break_enforce_window && hasWin) parts.push('enforced');
  return parts.join(' · ');
}
