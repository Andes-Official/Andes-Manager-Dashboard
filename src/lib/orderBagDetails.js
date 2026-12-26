import { bagDisplayCode, canonicalServiceDisplay, laneMeta, parseBagCode, resolveLaneForItem, stageMeta } from './darkStore';
import { extractOrderCoordinates, resolveActivatedArea } from './puneAreas';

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
    .replace(/_(regular|instant|premium|express|deal)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function serviceIdentityKey(raw) {
  const s = cleanServiceLabel(raw).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (s === 'iron' || s === 'ironing' || s === 'iron only' || s === 'only iron' || s === 'steam iron' || s === 'steam press') {
    return 'only iron';
  }
  if (s === 'dryclean' || s === 'dry clean' || s === 'dry cleaning') return 'dry clean';
  if (s === 'wash fold' || s === 'wash and fold' || s === 'wash & fold') return 'wash and fold';
  if (s === 'wash iron' || s === 'wash and iron' || s === 'wash & iron') return 'wash and iron';
  return s;
}

const POST_PICKUP_STATUS_SET = new Set([
  'order picked up',
  'picked up',
  'picked_up',
  'reached laundry facility',
  'reached_laundry',
  'tagging intake',
  'washing',
  'ironing',
  'sorting pre-wash',
  'packing',
  'ready for delivery',
  'delivery partner on the way',
  'out for delivery',
  'delivered',
  'delivered_at_next_door',
  'completed',
]);

export function isOrderPickupFinalized(orderDoc) {
  if (!orderDoc || typeof orderDoc !== 'object') return false;
  if (orderDoc.pickupServicesFinalized === true) return true;
  const st = String(orderDoc.status || '').toLowerCase().trim();
  const zst = String(orderDoc.zoneStatus || '').toLowerCase().trim();
  return POST_PICKUP_STATUS_SET.has(st) || POST_PICKUP_STATUS_SET.has(zst);
}

const BUCKET_DISPLAY_LABEL = {
  wash_and_iron: 'Wash & Iron',
  wash_and_fold: 'Wash & Fold',
  only_iron: 'Iron Only',
  dry_clean: 'Dry Clean',
  other: 'Shoes & Bags',
};

export function washBucketFromHint(raw) {
  const s = String(raw || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+and\s+/g, ' & ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s === 'wash iron' || s === 'wash & iron' || (s.includes('wash') && s.includes('iron'))) return 'wash_and_iron';
  if (s === 'wash fold' || s === 'wash & fold' || s === 'wash & dry' || s === 'wash dry' || (s.includes('wash') && s.includes('fold'))) return 'wash_and_fold';
  return null;
}

export function resolvePreferredWashBucket({ orderDoc = null, verDoc = null, lines = null, bag = null } = {}) {
  if (bag?.lane_overridden_by_manager === true) {
    const bWash = washBucketFromHint(bag.service_lane || bag.current_service);
    if (bWash) return bWash;
  }

  const pickFromEntries = (entries) => {
    let foldQty = 0;
    let foldKg = 0;
    let ironQty = 0;
    let ironKg = 0;
    let hasFold = false;
    let hasIron = false;
    for (const e of entries) {
      if (!e || typeof e !== 'object') continue;
      const lbl = e.rawLabel || e.label || e.name || e.service || e.serviceName || e.group || '';
      const w = washBucketFromHint(lbl);
      if (!w) continue;
      const q = Math.max(0, toNum(e.qty ?? e.quantity ?? e.count ?? 0));
      const k = Math.max(0, toNum(e.kg ?? e.weightKg ?? e.weight ?? 0));
      if (w === 'wash_and_iron') {
        hasIron = true;
        ironQty += q;
        ironKg += k;
      } else {
        hasFold = true;
        foldQty += q;
        foldKg += k;
      }
    }
    if (hasIron && !hasFold) return 'wash_and_iron';
    if (hasFold && !hasIron) return 'wash_and_fold';
    if (hasIron && hasFold) {
      if (ironKg !== foldKg) return ironKg > foldKg ? 'wash_and_iron' : 'wash_and_fold';
      if (ironQty !== foldQty) return ironQty > foldQty ? 'wash_and_iron' : 'wash_and_fold';
      return 'wash_and_iron';
    }
    return null;
  };

  if (Array.isArray(verDoc?.lines) && verDoc.lines.length > 0) {
    const vWash = pickFromEntries(verDoc.lines);
    if (vWash) return vWash;
  }

  if (Array.isArray(orderDoc?.riderAcceptedCategories) && orderDoc.riderAcceptedCategories.length > 0) {
    const found = new Set(orderDoc.riderAcceptedCategories.map((c) => washBucketFromHint(c)).filter(Boolean));
    if (found.size === 1) return [...found][0];
    if (found.size > 1) return 'wash_and_iron';
  }

  if (Array.isArray(lines) && lines.length > 0) {
    const lWash = pickFromEntries(lines);
    if (lWash) return lWash;
  }

  const docEntries = [];
  let hasStructuredLines = false;
  if (Array.isArray(orderDoc?.bags)) {
    for (const b of orderDoc.bags) {
      if (b && typeof b === 'object') docEntries.push({ label: b.service || b.lane || '' });
    }
  }
  const perKg = orderDoc?.perKgDetails && typeof orderDoc.perKgDetails === 'object'
    ? orderDoc.perKgDetails
    : (orderDoc?.perKg && typeof orderDoc.perKg === 'object' ? orderDoc.perKg : null);
  if (perKg && Object.keys(perKg).length > 0) {
    hasStructuredLines = true;
    for (const [k, v] of Object.entries(perKg)) {
      if (v && typeof v === 'object') {
        docEntries.push({ label: k, qty: v.count ?? v.qty ?? v.pieces ?? 0, kg: v.weight ?? v.weightKg ?? v.kg ?? 0 });
      }
    }
  }
  if (orderDoc?.services && typeof orderDoc.services === 'object' && !Array.isArray(orderDoc.services) && Object.keys(orderDoc.services).length > 0) {
    hasStructuredLines = true;
    for (const [k, v] of Object.entries(orderDoc.services)) {
      if (v && typeof v === 'object') continue;
      if (typeof v === 'number' && v <= 0) continue;
      docEntries.push({ label: k, qty: typeof v === 'number' ? v : 0 });
    }
  }
  for (const arr of [orderDoc?.services, orderDoc?.extraServices]) {
    if (!Array.isArray(arr) || arr.length === 0) continue;
    hasStructuredLines = true;
    for (const it of arr) {
      const label = typeof it === 'string' ? it : (it?.serviceName || it?.name || it?.service || '');
      if (label) docEntries.push({ label, qty: it?.quantity ?? it?.pieces ?? 0, kg: it?.weight ?? it?.kg ?? 0 });
    }
  }
  const dWash = pickFromEntries(docEntries);
  if (dWash) return dWash;

  if (orderDoc?.service_breakdown && typeof orderDoc.service_breakdown === 'object') {
    const fold = orderDoc.service_breakdown.wash_and_fold;
    const iron = orderDoc.service_breakdown.wash_and_iron;
    const hasI = toNum(iron?.qty ?? iron?.pieces) > 0 || toNum(iron?.kg ?? iron?.weightKg) > 0;
    const hasF = toNum(fold?.qty ?? fold?.pieces) > 0 || toNum(fold?.kg ?? fold?.weightKg) > 0;
    if (hasI && !hasF) return 'wash_and_iron';
    if (hasF && !hasI) return 'wash_and_fold';
    if (hasI && hasF) {
      const iKg = toNum(iron?.kg ?? iron?.weightKg);
      const fKg = toNum(fold?.kg ?? fold?.weightKg);
      if (iKg !== fKg) return iKg > fKg ? 'wash_and_iron' : 'wash_and_fold';
      return 'wash_and_iron';
    }
  }

  // Only fall back to top-level `orderDoc.service` when no structured service lines exist,
  // so stale `service: 'Wash & Fold'` never locks Dry Clean / Shoes orders out of Wash & Iron.
  if (!hasStructuredLines) {
    const topWash = washBucketFromHint(orderDoc?.service);
    if (topWash) return topWash;
  }

  if (bag && !bag.lane_overridden_by_manager) {
    const bWash = washBucketFromHint(bag.service_lane || bag.current_service);
    if (bWash) return bWash;
  }

  return 'wash_and_fold';
}

export function reconcileExclusiveWashBreakdown(breakdown = {}, preferredWashBucket = null) {
  const fold = breakdown.wash_and_fold || { qty: 0, kg: 0 };
  const iron = breakdown.wash_and_iron || { qty: 0, kg: 0 };
  const fQty = Math.round(toNum(fold.qty));
  const fKg = roundKg(fold.kg);
  const iQty = Math.round(toNum(iron.qty));
  const iKg = roundKg(iron.kg);
  const fActive = fQty > 0 || fKg > 0;
  const iActive = iQty > 0 || iKg > 0;
  if (!fActive || !iActive) return breakdown;

  let winner = washBucketFromHint(preferredWashBucket);
  if (!winner) {
    if (iKg !== fKg) winner = iKg > fKg ? 'wash_and_iron' : 'wash_and_fold';
    else if (iQty !== fQty) winner = iQty > fQty ? 'wash_and_iron' : 'wash_and_fold';
    else winner = 'wash_and_iron';
  }
  const loser = winner === 'wash_and_iron' ? 'wash_and_fold' : 'wash_and_iron';
  const winObj = winner === 'wash_and_iron' ? iron : fold;
  const loseObj = loser === 'wash_and_iron' ? iron : fold;
  const winQty = Math.round(toNum(winObj.qty));
  const winKg = roundKg(winObj.kg);
  const loseQty = Math.round(toNum(loseObj.qty));
  const loseKg = roundKg(loseObj.kg);

  const mergedWin = {
    qty: winQty > 0 ? winQty : loseQty,
    kg: winKg > 0 ? winKg : loseKg,
    ...(Array.isArray(winObj.items) || Array.isArray(loseObj.items)
      ? { items: Array.from(new Set([...(winObj.items || []), ...(loseObj.items || [])])) }
      : {}),
  };
  return {
    ...breakdown,
    [winner]: mergedWin,
    [loser]: Array.isArray(loseObj.items) ? { qty: 0, kg: 0, items: [] } : { qty: 0, kg: 0 },
  };
}

export function reconcileExclusiveWashLines(lines = [], preferredWash = null) {
  if (!Array.isArray(lines) || lines.length === 0) return lines || [];
  let hasFold = false;
  let hasIron = false;
  for (const l of lines) {
    const w = washBucketFromHint(l?.group || l?.label || l?.name || '');
    if (w === 'wash_and_fold') hasFold = true;
    else if (w === 'wash_and_iron') hasIron = true;
  }
  if (!hasFold || !hasIron) return lines;

  const winner = washBucketFromHint(preferredWash) || resolvePreferredWashBucket({ lines });
  const loser = winner === 'wash_and_iron' ? 'wash_and_fold' : 'wash_and_iron';
  let loserQty = 0;
  let loserKg = 0;
  const kept = [];
  for (const l of lines) {
    const w = washBucketFromHint(l?.group || l?.label || l?.name || '');
    if (w === loser) {
      loserQty = Math.max(loserQty, toNum(l?.qty));
      loserKg = Math.max(loserKg, roundKg(l?.kg));
    } else {
      kept.push({ ...l });
    }
  }
  const winIdx = kept.findIndex((l) => washBucketFromHint(l?.group || l?.label || l?.name || '') === winner);
  if (winIdx >= 0) {
    if (toNum(kept[winIdx].qty) <= 0 && loserQty > 0) kept[winIdx].qty = loserQty;
    if (toNum(kept[winIdx].kg) <= 0 && loserKg > 0) kept[winIdx].kg = loserKg;
  }
  return kept;
}

export function getAcceptedPickupBuckets(orderDoc) {
  const accepted = new Set();
  if (!orderDoc || typeof orderDoc !== 'object') return accepted;
  if (Array.isArray(orderDoc.riderAcceptedCategories)) {
    for (const c of orderDoc.riderAcceptedCategories) {
      const label = String(c || '').trim();
      if (!label) continue;
      accepted.add(classifyServiceBucket(label));
    }
  }
  if (Array.isArray(orderDoc.bags)) {
    for (const b of orderDoc.bags) {
      if (!b || typeof b !== 'object') continue;
      const svc = String(b.service || '').trim();
      if (svc) accepted.add(classifyServiceBucket(svc));
      if (Array.isArray(b.services)) {
        for (const sub of b.services) {
          const s = String(sub || '').trim();
          if (s) accepted.add(classifyServiceBucket(s, '', '', lookupServiceIdFromMap(orderDoc.serviceIds, s)));
        }
      }
    }
  }
  if (accepted.has('wash_and_fold') && accepted.has('wash_and_iron')) {
    const winner = resolvePreferredWashBucket({ orderDoc });
    accepted.delete(winner === 'wash_and_iron' ? 'wash_and_fold' : 'wash_and_iron');
  }
  return accepted;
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

export const SERVICE_BUCKETS = [
  { key: 'wash_and_iron', label: 'Wash & Iron', lane: 'wash_iron' },
  { key: 'wash_and_fold', label: 'Wash & Fold', lane: 'wash_fold' },
  { key: 'only_iron', label: 'Only Iron', lane: 'iron_only' },
  { key: 'dry_clean', label: 'Dry Clean', lane: 'dry_clean' },
];

export function classifyServiceBucket(label, groupHint = '', noteHint = '', serviceIdHint = '', defaultWashBucket = 'wash_and_fold') {
  const g = String(groupHint || '').toLowerCase().trim();
  const n = String(noteHint || '').toLowerCase().trim();
  const s = String(label || '').toLowerCase().trim();
  const resolvedDefaultWash = defaultWashBucket === 'wash_and_iron' ? 'wash_and_iron' : 'wash_and_fold';

  if (g === 'wash_iron' || g === 'wash_and_iron') return 'wash_and_iron';
  if (g === 'wash_fold' || g === 'wash_and_fold') return 'wash_and_fold';
  if (g === 'iron' || g === 'iron_only' || g === 'only_iron') return 'only_iron';
  if (g === 'dry_clean' || g === 'dryclean' || n.includes('dry')) return 'dry_clean';
  if (g === 'shoes' || g === 'footwear' || g === 'bags') return 'other';
  if (s.startsWith('clothes:')) return resolvedDefaultWash;

  const lane = resolveLaneForItem(label, groupHint || noteHint, null, serviceIdHint);
  switch (lane) {
    case 'wash_iron':
      return 'wash_and_iron';
    case 'iron_only':
      return 'only_iron';
    case 'dry_clean':
      return 'dry_clean';
    case 'shoes':
      return 'other';
    default: {
      const explicitFold = (s.includes('wash') && (s.includes('fold') || s.includes('dry'))) || s === 'wash' || g.includes('fold');
      if (explicitFold) return 'wash_and_fold';
      return resolvedDefaultWash;
    }
  }
}

function lookupServiceIdFromMap(serviceIds, label) {
  if (!serviceIds || typeof serviceIds !== 'object') return '';
  const raw = String(label || '').trim().toLowerCase();
  const noSpeed = raw.replace(/_(regular|instant|premium|express)$/i, '');
  const spaced = noSpeed.replace(/[_–]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [k, v] of Object.entries(serviceIds)) {
    const kl = k.toLowerCase().trim();
    const kNoSpeed = kl.replace(/_(regular|instant|premium|express)$/i, '');
    const kSpaced = kNoSpeed.replace(/[_–]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (kl === raw || kNoSpeed === noSpeed || kSpaced === spaced) {
      return String(v || '').trim();
    }
  }
  return '';
}

function roundKg(v) {
  return Math.round((toNum(v) || 0) * 100) / 100;
}

export function buildOrderServiceBreakdownFromLines(
  lines = [],
  { fallbackBucket = 'wash_and_fold', totalPieces = 0, weightKg = 0, serviceIds = null, preferredWashBucket = null } = {},
) {
  const out = {
    wash_and_iron: { qty: 0, kg: 0, items: [] },
    wash_and_fold: { qty: 0, kg: 0, items: [] },
    only_iron: { qty: 0, kg: 0, items: [] },
    dry_clean: { qty: 0, kg: 0, items: [] },
    other: { qty: 0, kg: 0, items: [] },
  };

  const hasExplicitWashLine = (lines || []).some((l) => Boolean(washBucketFromHint(l?.group || l?.label || l?.name || '')));
  const defaultWash = washBucketFromHint(preferredWashBucket)
    || (hasExplicitWashLine ? resolvePreferredWashBucket({ lines }) : null)
    || washBucketFromHint(fallbackBucket)
    || 'wash_and_fold';

  const resolvedFallbackBucket = washBucketFromHint(fallbackBucket) ? defaultWash : fallbackBucket;

  for (const l of lines || []) {
    const sid = l.serviceId || lookupServiceIdFromMap(serviceIds, l.rawLabel || l.label);
    const key = classifyServiceBucket(l.label, l.group, l.note, sid, defaultWash);
    const b = out[key] || out.other;
    b.qty += Math.max(0, Math.round(toNum(l.qty)));
    b.kg = roundKg(b.kg + Math.max(0, toNum(l.kg)));
    if (l.label) {
      b.items.push(`${l.label}${toNum(l.qty) > 0 ? ` (${toNum(l.qty)})` : ''}${toNum(l.kg) > 0 ? ` ${roundKg(l.kg)}kg` : ''}`);
    }
  }

  let sumQty = Object.values(out).reduce((s, x) => s + x.qty, 0);
  let sumKg = roundKg(Object.values(out).reduce((s, x) => s + x.kg, 0));

  const hasExplicitKgLines =
    out.wash_and_fold.qty > 0 ||
    out.wash_and_fold.kg > 0 ||
    out.wash_and_iron.qty > 0 ||
    out.wash_and_iron.kg > 0;
  const allowKgFallback =
    (lines || []).length === 0 ||
    hasExplicitKgLines ||
    resolvedFallbackBucket === 'wash_and_fold' ||
    resolvedFallbackBucket === 'wash_and_iron';

  if (sumQty === 0 && toNum(totalPieces) > 0) {
    const fb = out[resolvedFallbackBucket] || out[defaultWash];
    fb.qty = Math.round(toNum(totalPieces));
    sumQty = fb.qty;
  }
  const effectiveWeightKg = allowKgFallback ? roundKg(weightKg) : 0;
  if (sumKg === 0 && toNum(effectiveWeightKg) > 0) {
    const fb = out[resolvedFallbackBucket] || out[defaultWash];
    fb.kg = roundKg(effectiveWeightKg);
    sumKg = fb.kg;
  }

  const reconciled = reconcileExclusiveWashBreakdown(out, defaultWash);
  return {
    ...reconciled,
    totalPieces: Math.max(sumQty, Math.round(toNum(totalPieces))),
    totalKg: Math.max(sumKg, effectiveWeightKg),
  };
}

export function buildCompactServiceBreakdown(breakdown = {}, preferredWashBucket = null) {
  const compact = {
    wash_and_iron: { qty: Math.round(toNum(breakdown.wash_and_iron?.qty)), kg: roundKg(breakdown.wash_and_iron?.kg) },
    wash_and_fold: { qty: Math.round(toNum(breakdown.wash_and_fold?.qty)), kg: roundKg(breakdown.wash_and_fold?.kg) },
    only_iron: { qty: Math.round(toNum(breakdown.only_iron?.qty)), kg: roundKg(breakdown.only_iron?.kg) },
    dry_clean: { qty: Math.round(toNum(breakdown.dry_clean?.qty)), kg: roundKg(breakdown.dry_clean?.kg) },
    other: { qty: Math.round(toNum(breakdown.other?.qty)), kg: roundKg(breakdown.other?.kg) },
  };
  return reconcileExclusiveWashBreakdown(compact, preferredWashBucket);
}

export function parseOrderContents(orderDoc, verDoc = null) {
  if (!orderDoc || typeof orderDoc !== 'object') {
    if (verDoc && typeof verDoc === 'object' && Array.isArray(verDoc.lines)) {
      orderDoc = {};
    } else {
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
        areaText: '',
        pickupRider: '',
        deliveryRider: '',
        notes: '',
        serviceBreakdown: buildOrderServiceBreakdownFromLines([]),
      };
    }
  }

  const perKgDetails =
    orderDoc.perKgDetails && typeof orderDoc.perKgDetails === 'object'
      ? orderDoc.perKgDetails
      : orderDoc.perKg && typeof orderDoc.perKg === 'object'
        ? orderDoc.perKg
        : {};

  const lines = [];
  const pushLine = (label, qty = 0, kg = 0, note = '', group = '') => {
    const clean = cleanServiceLabel(label);
    if (!clean) return;
    const pk = perKgDetails[label] || perKgDetails[clean] || null;
    const resolvedKg = toNum(kg) > 0 ? toNum(kg) : toNum(pk?.weight ?? pk?.kg ?? 0);
    const resolvedQty = toNum(qty) > 0 ? toNum(qty) : toNum(pk?.count ?? pk?.pieces ?? 0);
    lines.push({
      rawLabel: String(label || ''),
      label: clean,
      serviceId: lookupServiceIdFromMap(orderDoc.serviceIds, label),
      group: String(group || '').trim(),
      qty: resolvedQty,
      kg: roundKg(resolvedKg),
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
          const grp = item.group || item.category || '';
          if (named) {
            pushLine(named, qty || (toNum(kg) ? 0 : 1), kg, item.category || tag, grp);
          } else {
            const zeroKeys = [];
            let pushedPositive = false;
            for (const [k, v] of Object.entries(item)) {
              if (META_SERVICE_KEYS.has(k)) continue;
              if (v && typeof v === 'object') {
                pushLine(k, v.quantity ?? v.qty ?? v.count ?? 1, v.kg ?? v.weightKg ?? 0, tag, v.group || '');
                pushedPositive = true;
              } else {
                const n = toNum(v);
                if (n > 0) {
                  pushLine(k, n, 0, tag);
                  pushedPositive = true;
                } else if (perKgDetails[k] || perKgDetails[cleanServiceLabel(k)]) {
                  pushLine(k, 0, 0, tag);
                  pushedPositive = true;
                } else if (v === 0 && cleanServiceLabel(k)) {
                  zeroKeys.push(k);
                }
              }
            }
            if (!pushedPositive) {
              for (const k of zeroKeys) pushLine(k, 0, 0, tag);
            }
          }
        }
      }
    } else if (typeof raw === 'object') {
      const zeroKeys = [];
      let pushedPositive = false;
      for (const [k, v] of Object.entries(raw)) {
        if (META_SERVICE_KEYS.has(k)) continue;
        if (v && typeof v === 'object') {
          pushLine(v.name || k, v.quantity ?? v.qty ?? v.pieces ?? v.count ?? 1, v.kg ?? v.weightKg ?? 0, v.category || tag, v.group || '');
          pushedPositive = true;
        } else {
          const n = toNum(v);
          if (n > 0) {
            pushLine(k, n, 0, tag);
            pushedPositive = true;
          } else if (perKgDetails[k] || perKgDetails[cleanServiceLabel(k)]) {
            pushLine(k, 0, 0, tag);
            pushedPositive = true;
          } else if (v === 0 && cleanServiceLabel(k)) {
            zeroKeys.push(k);
          }
        }
      }
      if (!pushedPositive) {
        for (const k of zeroKeys) pushLine(k, 0, 0, tag);
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      pushLine(raw, 1, 0, tag);
    }
  };

  if (Array.isArray(verDoc?.lines) && verDoc.lines.length > 0) {
    for (const vl of verDoc.lines) {
      if (!vl || typeof vl !== 'object') continue;
      pushLine(vl.name || vl.service, vl.qty ?? vl.quantity ?? vl.count ?? 0, vl.kg ?? vl.weight ?? 0, 'Manager Verified', vl.group || '');
    }
  } else {
    ingestCollection(orderDoc.services);
    const seenPrimaryKeys = new Set(lines.map((l) => serviceIdentityKey(l.rawLabel || l.label)).filter(Boolean));
    const extraBeforeCount = lines.length;
    ingestCollection(orderDoc.extraServices, 'Add-on');
    if (seenPrimaryKeys.size > 0 && lines.length > extraBeforeCount) {
      const keptExtras = [];
      for (let idx = extraBeforeCount; idx < lines.length; idx += 1) {
        const key = serviceIdentityKey(lines[idx].rawLabel || lines[idx].label);
        if (!key || !seenPrimaryKeys.has(key)) {
          keptExtras.push(lines[idx]);
          if (key) seenPrimaryKeys.add(key);
        }
      }
      lines.splice(extraBeforeCount, lines.length - extraBeforeCount, ...keptExtras);
    }
    ingestCollection(orderDoc.items);
    ingestCollection(orderDoc.dryCleaningItems, 'Dry Clean');
    if (lines.length === 0 && Object.keys(perKgDetails).length > 0) {
      for (const [k, v] of Object.entries(perKgDetails)) {
        if (META_SERVICE_KEYS.has(k) || !cleanServiceLabel(k)) continue;
        const pk = v && typeof v === 'object' ? v : {};
        pushLine(k, pk.count ?? pk.pieces ?? pk.qty ?? 0, pk.weight ?? pk.kg ?? 0);
      }
    }
    if (lines.length === 0 && orderDoc.service_breakdown && typeof orderDoc.service_breakdown === 'object') {
      for (const bKey of ['wash_and_iron', 'wash_and_fold', 'only_iron', 'dry_clean', 'other']) {
        const cell = orderDoc.service_breakdown[bKey];
        if (!cell || typeof cell !== 'object') continue;
        const q = toNum(cell.qty ?? cell.pieces);
        const w = toNum(cell.kg ?? cell.weight);
        if (q > 0 || w > 0) {
          pushLine(BUCKET_DISPLAY_LABEL[bKey] || 'Wash & Fold', q, w, 'Order Breakdown', bKey);
        }
      }
    }
  }

  const preWashPref = resolvePreferredWashBucket({ orderDoc, verDoc, lines });
  const finalized = isOrderPickupFinalized(orderDoc);
  const acceptedBuckets = getAcceptedPickupBuckets(orderDoc);
  const enforceAccepted = !Array.isArray(verDoc?.lines) && finalized && acceptedBuckets.size > 0;
  if (enforceAccepted) {
    const filtered = lines.filter((l) => {
      const sid = l.serviceId || lookupServiceIdFromMap(orderDoc.serviceIds, l.rawLabel || l.label);
      const b = classifyServiceBucket(l.label, l.group, l.note, sid, preWashPref);
      return acceptedBuckets.has(b);
    });
    lines.length = 0;
    lines.push(...filtered);
    for (const bucket of acceptedBuckets) {
      const hasBucket = lines.some((l) => {
        const sid = l.serviceId || lookupServiceIdFromMap(orderDoc.serviceIds, l.rawLabel || l.label);
        return classifyServiceBucket(l.label, l.group, l.note, sid, preWashPref) === bucket;
      });
      if (!hasBucket) {
        const fallbackLabel = BUCKET_DISPLAY_LABEL[bucket] || 'Wash & Fold';
        pushLine(fallbackLabel, 0, 0, 'Rider Accepted', bucket);
      }
    }
  }

  if (lines.length === 0 && !enforceAccepted && orderDoc.service) {
    pushLine(orderDoc.service, toNum(orderDoc.clothesCount) || toNum(verDoc?.clothes) || 1, 0);
  }
  if (orderDoc.clothes && typeof orderDoc.clothes === 'string' && orderDoc.clothes.trim() && !enforceAccepted) {
    const clothesStr = orderDoc.clothes.trim();
    if (!lines.some((l) => l.label.toLowerCase() === clothesStr.toLowerCase())) {
      pushLine(`Clothes: ${clothesStr}`, /^\d+$/.test(clothesStr) ? Number(clothesStr) : 0, 0, 'Hostel Entry');
    }
  }

  const preferredWashBucket = resolvePreferredWashBucket({ orderDoc, verDoc, lines });
  const reconciledLines = reconcileExclusiveWashLines(lines, preferredWashBucket);
  if (reconciledLines.length !== lines.length) {
    lines.length = 0;
    lines.push(...reconciledLines);
  }

  const linePieces = lines.reduce((sum, l) => sum + (l.qty > 0 ? l.qty : 0), 0);
  const totalPieces =
    toNum(verDoc?.clothes) ||
    toNum(orderDoc.clothesCount) ||
    toNum(orderDoc.totalPieces) ||
    linePieces;

  const hasWashBucket = enforceAccepted
    ? acceptedBuckets.has('wash_and_fold') || acceptedBuckets.has('wash_and_iron')
    : lines.some((l) => {
        const b = classifyServiceBucket(l.label, l.group, l.note, l.serviceId, preferredWashBucket);
        return b === 'wash_and_fold' || b === 'wash_and_iron';
      }) || lines.length === 0;

  const weightKg = hasWashBucket
    ? roundKg(
        toNum(verDoc?.kg) ||
          toNum(
            orderDoc.riderRecordedWeightKg ??
              orderDoc.clothesWeightKg ??
              orderDoc.internalWeightKg ??
              orderDoc.weightKg ??
              orderDoc.weight,
          ),
      )
    : 0;

  const fallbackBucket = classifyServiceBucket(
    lines[0]?.label || (!enforceAccepted ? orderDoc.service : '') || 'Wash & Fold',
    lines[0]?.group || '',
    lines[0]?.note || '',
    lines[0]?.serviceId || lookupServiceIdFromMap(orderDoc.serviceIds, (!enforceAccepted ? orderDoc.service : '') || ''),
    preferredWashBucket,
  );
  const serviceBreakdown = buildOrderServiceBreakdownFromLines(lines, {
    fallbackBucket,
    totalPieces,
    weightKg,
    serviceIds: orderDoc.serviceIds || null,
    preferredWashBucket,
  });

  const amount = toNum(verDoc?.payment?.amount ?? orderDoc.totalCost ?? orderDoc.totalAmount ?? orderDoc.price);
  const originalAmount = toNum(orderDoc.originalTotalCost);
  const customerName = String(orderDoc.userName || orderDoc.customerName || verDoc?.customer || '').trim();
  const customerPhone = String(orderDoc.userMobile || orderDoc.phoneNumber || orderDoc.customerNumber || orderDoc.phone || orderDoc.customerPhone || '').trim();
  const hostelLine = [orderDoc.hostel, orderDoc.room ? `Room ${orderDoc.room}` : ''].filter(Boolean).join(' · ');
  const rawAreaText = String(orderDoc.areaKey || orderDoc.area || hostelLine || '').trim();
  const addressText = String(
    orderDoc.location?.address || orderDoc.location?.userEnteredAddress || orderDoc.address || orderDoc.customerAddress || hostelLine || orderDoc.area || '',
  ).trim();
  const coords = extractOrderCoordinates(orderDoc, null);
  const resolvedActivated = resolveActivatedArea({
    areaKey: orderDoc.areaKey || '',
    text: [rawAreaText, addressText].filter(Boolean).join(', '),
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    allowStoreHqFallback: Boolean(rawAreaText || addressText || coords),
  });
  const areaText = resolvedActivated || rawAreaText;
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
    paymentStatus: String(verDoc?.payment?.status || orderDoc.paymentStatus || '').trim(),
    paymentMethod: String(verDoc?.payment?.method || orderDoc.paymentMethod || '').trim(),
    customerName,
    customerPhone,
    addressText,
    areaText,
    pickupRider,
    deliveryRider,
    notes,
    serviceBreakdown,
  };
}

export function buildBagSyncFieldsFromOrder(
  orderDoc,
  verDoc = null,
  { bag = null, bagId = '', collectionName = 'cartdetails', preferredService = '', preferredLane = '', explicitClothCount = null } = {},
) {
  const parsed = parseOrderContents(orderDoc, verDoc);
  const bd = parsed.serviceBreakdown;
  const compactBreakdown = buildCompactServiceBreakdown(bd);

  const bagIdsToMatch = new Set(
    [bagId, bag?.id, bag?.bag_id, bag?.short_code, bag?.pending_short_code]
      .map((x) => String(x || '').trim().toUpperCase())
      .filter(Boolean),
  );
  const matchingOrderBagEntry = Array.isArray(orderDoc?.bags)
    ? orderDoc.bags.find((b) => bagIdsToMatch.has(String(b?.bagId || b?.bag_id || b?.id || '').trim().toUpperCase()))
    : null;

  const bucketFromBreakdown = (() => {
    const order = [
      ['wash_and_iron', 'Wash & Iron', 'wash_iron'],
      ['wash_and_fold', 'Wash & Fold', 'wash_fold'],
      ['only_iron', 'Only Iron', 'iron_only'],
      ['dry_clean', 'Dry Clean', 'dry_clean'],
    ];
    for (const [key, label, lane] of order) {
      if ((compactBreakdown[key]?.qty || 0) > 0 || (compactBreakdown[key]?.kg || 0) > 0) {
        return { label, lane, key };
      }
    }
    if ((compactBreakdown.other?.qty || 0) > 0 || (compactBreakdown.other?.kg || 0) > 0) {
      const hasShoesLine = parsed.lines.some((l) => resolveLaneForItem(l.label, l.group, null, l.serviceId) === 'shoes');
      if (hasShoesLine) return { label: 'Shoes & Bags', lane: 'shoes', key: 'other' };
    }
    const firstLine = parsed.lines[0];
    if (firstLine?.label) {
      const firstLane = resolveLaneForItem(firstLine.label, firstLine.group || '', null, firstLine.serviceId || '');
      const firstKey = classifyServiceBucket(firstLine.label, firstLine.group || '', firstLine.note || '', firstLine.serviceId || '');
      return { label: canonicalServiceDisplay(firstLane), lane: firstLane, key: firstKey };
    }
    return { label: 'Laundry', lane: 'other', key: 'other' };
  })();

  const preferredOrEntry = String(preferredService || matchingOrderBagEntry?.service || '').trim();
  const effectiveLaneHint = String(preferredLane || matchingOrderBagEntry?.lane || bag?.service_lane || '').trim();
  const existingBagSvc = String(bag?.current_service || '').trim();
  const existingBagSvcLane = existingBagSvc ? resolveLaneForItem(existingBagSvc, '', null, lookupServiceIdFromMap(orderDoc?.serviceIds, existingBagSvc)) : '';
  const existingMatchesHint = existingBagSvc && (!effectiveLaneHint || existingBagSvcLane === effectiveLaneHint);

  let serviceName = String(
    preferredOrEntry ||
      (existingMatchesHint ? existingBagSvc : '') ||
      (effectiveLaneHint ? canonicalServiceDisplay(effectiveLaneHint) : '') ||
      bucketFromBreakdown.label ||
      'Laundry',
  ).trim();
  const activeWashBucket =
    (compactBreakdown.wash_and_iron?.qty || 0) > 0 || (compactBreakdown.wash_and_iron?.kg || 0) > 0
      ? 'wash_and_iron'
      : ((compactBreakdown.wash_and_fold?.qty || 0) > 0 || (compactBreakdown.wash_and_fold?.kg || 0) > 0
          ? 'wash_and_fold'
          : null);
  let bucketKey = classifyServiceBucket(
    serviceName,
    '',
    '',
    lookupServiceIdFromMap(orderDoc?.serviceIds, serviceName),
    activeWashBucket || 'wash_and_fold',
  );
  let laneFromSvc = resolveLaneForItem(
    serviceName,
    '',
    null,
    lookupServiceIdFromMap(orderDoc?.serviceIds, serviceName),
  );
  let serviceLane = String(
    bag?.lane_overridden_by_manager === true && bag?.service_lane
      ? bag.service_lane
      : (preferredLane || matchingOrderBagEntry?.lane || laneFromSvc || 'wash_fold'),
  ).trim();
  if (bag?.lane_overridden_by_manager !== true && activeWashBucket) {
    const activeWashLane = activeWashBucket === 'wash_and_iron' ? 'wash_iron' : 'wash_fold';
    const isConflictingWash =
      (serviceLane === 'wash_fold' || serviceLane === 'wash_iron') && serviceLane !== activeWashLane;
    if (isConflictingWash) {
      serviceLane = activeWashLane;
      serviceName = canonicalServiceDisplay(activeWashLane);
      bucketKey = activeWashBucket;
    }
  }
  if (['wash_fold', 'wash_iron', 'iron_only', 'dry_clean', 'shoes'].includes(serviceName.toLowerCase())) {
    serviceName = canonicalServiceDisplay(serviceLane);
  } else if (
    (serviceLane === 'wash_fold' || serviceLane === 'wash_iron') &&
    resolveLaneForItem(serviceName, '', null, lookupServiceIdFromMap(orderDoc?.serviceIds, serviceName)) !== serviceLane
  ) {
    serviceName = canonicalServiceDisplay(serviceLane);
  }

  const linkedOrderBagCount = Array.isArray(orderDoc?.juteBagIds)
    ? Math.max(1, orderDoc.juteBagIds.length)
    : Array.isArray(orderDoc?.bags)
      ? Math.max(1, orderDoc.bags.length)
      : 1;

  const parsedExplicit = toPositiveIntOrNull(explicitClothCount);
  const matchingEntryCount = toPositiveIntOrNull(matchingOrderBagEntry?.clothCount);
  const bucketQty = toPositiveIntOrNull(compactBreakdown[bucketKey]?.qty);
  const existingBagCount = toPositiveIntOrNull(bag?.cloth_count ?? bag?.cloth_count_verified ?? bag?.verified_cloth_count);
  const orderTotalPieces = toPositiveIntOrNull(parsed.totalPieces);

  const resolvedClothCount =
    parsedExplicit ??
    matchingEntryCount ??
    (linkedOrderBagCount > 1 && bucketQty && bucketQty > 0 ? bucketQty : null) ??
    existingBagCount ??
    (orderTotalPieces && orderTotalPieces > 0 ? orderTotalPieces : null);

  const isPerKgBucket = bucketKey === 'wash_and_fold' || bucketKey === 'wash_and_iron';
  const bucketKg = roundKg(compactBreakdown[bucketKey]?.kg || 0);
  const resolvedWeightKg = isPerKgBucket
    ? (linkedOrderBagCount > 1 && bucketKg > 0 ? bucketKg : roundKg(parsed.weightKg || 0))
    : 0;

  const itemsSummary = parsed.lines
    .slice(0, 8)
    .map((l) => `${l.label}${l.qty > 0 ? ` (${l.qty} pcs)` : ''}${l.kg > 0 ? ` ${l.kg} kg` : ''}`)
    .join(', ');

  const rawSource = String(
    orderDoc?.orderSource || orderDoc?.leadSource || orderDoc?.orderChannel || orderDoc?.source || '',
  ).trim();
  const isSub = Boolean(orderDoc?.subscriptionOrder || orderDoc?.usesSubscription || orderDoc?.isSubscriptionOrder);

  return {
    current_order_id: String(orderDoc?.id || '').trim() || null,
    current_collection: collectionName || 'cartdetails',
    order_global_number: orderDoc?.globalOrderNumber ?? null,
    current_customer_name: parsed.customerName || null,
    current_customer_phone: parsed.customerPhone || null,
    area_zone: parsed.areaText || parsed.addressText || '',
    order_source: rawSource || null,
    subscription_order: isSub,
    current_service: serviceName,
    service_lane: serviceLane,
    ...(resolvedClothCount !== null
      ? {
          cloth_count: resolvedClothCount,
          cloth_count_verified: resolvedClothCount,
          verified_cloth_count: resolvedClothCount,
        }
      : {}),
    order_total_pieces: orderTotalPieces || 0,
    weight_kg: resolvedWeightKg,
    order_total_kg: roundKg(parsed.weightKg || 0),
    service_breakdown: compactBreakdown,
    order_items_summary: itemsSummary || '',
  };
}

function mapNormalizedOrderStageToken(token) {
  switch (token) {
    case 'out for delivery':
    case 'delivery partner on the way':
    case 'delivered':
    case 'delivered at next door':
    case 'completed':
      return { bagStatus: 'out_for_delivery', bagStage: 'out_for_delivery' };
    case 'rescheduled return':
      return { bagStatus: 'at_store', bagStage: 'rescheduled_return' };
    case 'ready for delivery':
    case 'ready for dispatch':
    case 'ready on delivery rack':
      return { bagStatus: 'at_store', bagStage: 'ready_for_dispatch' };
    case 'ironing':
    case 'folding':
    case 'ironing folding':
    case 'ironing & folding':
    case 'in finishing':
    case 'packing':
      return { bagStatus: 'at_store', bagStage: 'in_finishing' };
    case 'ready for finishing':
    case 'drying complete':
    case 'finishing queue':
      return { bagStatus: 'at_store', bagStage: 'ready_for_finishing' };
    case 'sun drying':
      return { bagStatus: 'at_store', bagStage: 'sun_drying' };
    case 'pre treating':
    case 'pre treatment':
    case 'dry clean pre treatment':
      return { bagStatus: 'at_store', bagStage: 'pre_treating' };
    case 'washing':
    case 'drying':
    case 'in wash dry':
    case 'washing & drying':
    case 'processing':
    case 'in progress':
      return { bagStatus: 'at_store', bagStage: 'in_wash_dry' };
    case 'reached store':
    case 'reached laundry facility':
    case 'reached laundry':
    case 'intake':
    case 'at store':
    case 'at store intake':
    case 'at laundry':
    case 'tagging intake':
    case 'sorting pre wash':
      return { bagStatus: 'at_store', bagStage: 'at_store_intake' };
    case 'picked up':
    case 'order picked up':
    case 'pickup':
    case 'pickup done':
    case 'order placed':
    case 'pending':
    case 'pickup pending':
    case 'pending pickup':
    case 'pickup scheduled':
    case 'scheduled':
    case 'confirmed':
    case 'booked':
    case 'placed':
    case 'rider on the way':
    case 'pickup on the way':
      return { bagStatus: 'assigned', bagStage: 'picked_up' };
    default:
      return null;
  }
}

/**
 * Derives canonical `jute_bags` status & bag_stage from an order's `zoneStatus`
 * (checked first) or `status`.
 */
export function deriveBagStageAndStatusFromOrder(orderDoc) {
  const norm = (val) => String(val || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const fromZone = mapNormalizedOrderStageToken(norm(orderDoc?.zoneStatus));
  if (fromZone) return fromZone;
  const fromStatus = mapNormalizedOrderStageToken(norm(orderDoc?.status));
  if (fromStatus) return fromStatus;
  return { bagStatus: 'at_store', bagStage: 'at_store_intake' };
}

/**
 * Builds the full modal form patch when looking up or attaching an order to a bag,
 * ensuring service lane, piece count, bag stage/status, crate cleanup, and order
 * status/zone/note fields all populate instead of staying at defaults.
 */
export function buildOrderLookupFormPatch(
  orderDoc,
  verDoc = null,
  { activeBag = null, collectionName = 'cartdetails', currentSlotId = '' } = {},
) {
  const isSameSavedOrder = Boolean(
    activeBag?.current_order_id &&
      orderDoc?.id &&
      String(activeBag.current_order_id).trim() === String(orderDoc.id).trim(),
  );
  const synced = buildBagSyncFieldsFromOrder(orderDoc, verDoc, {
    bag: isSameSavedOrder ? activeBag : null,
    bagId: activeBag?.id || '',
    collectionName: collectionName || orderDoc?._collection || 'cartdetails',
    preferredService: '',
    preferredLane: '',
  });
  const derived = deriveBagStageAndStatusFromOrder(orderDoc);
  const cleanSlot = String(currentSlotId || '').trim().toUpperCase();
  const nextSlotId = cleanSlot === 'CR1' || cleanSlot === 'CR2' ? '' : String(currentSlotId || '').trim();

  const formPatch = {
    current_order_id: String(orderDoc?.id || '').trim(),
    current_customer_name: synced.current_customer_name || orderDoc?.userName || orderDoc?.customerName || '',
    current_service: synced.current_service || '',
    service_lane: synced.service_lane || 'wash_fold',
    cloth_count: synced.cloth_count !== undefined && synced.cloth_count !== null ? String(synced.cloth_count) : '',
    status: derived.bagStatus,
    bag_stage: derived.bagStage,
    slot_id: nextSlotId,
    orderStatus: orderDoc?.status || '',
    orderZoneStatus: orderDoc?.zoneStatus || '',
    orderNote: orderDoc?.dark_store_note || '',
  };

  return { synced, derived, formPatch };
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
  { id: 'no_break', label: 'No Breaks Allowed (0 min)' },
  { id: 'anytime', label: 'Fixed Duration Anytime' },
  { id: 'window_capped', label: 'Duration Inside Time Window (e.g. 60m in 13:00–14:15)' },
  { id: 'fixed_window', label: 'Strict Time Period Only' },
  { id: 'split_flexible', label: 'Flexible Split Breaks' },
];

export const WORKER_ROLE_LABELS = {
  washer: 'Washer',
  ironing_folding: 'Ironing & Folding Crew',
  shoe_tech: 'Shoes & Bags Care',
  b2b: 'B2B Laundry',
  b2b_delivery: 'B2B Delivery',
  manager: 'Store Manager',
  tagging: 'Tagging / Sorting',
  pickup_delivery: 'Pickup & Delivery',
};

export function inferWorkerRoleId(rawRole = '') {
  const r = String(rawRole || '').toLowerCase().trim();
  if (r === 'b2b_delivery' || (r.includes('b2b') && (r.includes('deliver') || r.includes('rider')))) {
    return 'b2b_delivery';
  }
  if (r === 'pickup_delivery' || r.includes('rider') || r.includes('pickup') || r.includes('delivery')) {
    return 'pickup_delivery';
  }
  if (r.includes('b2b')) return 'b2b';
  if (r.includes('wash') || r.includes('process')) return 'washer';
  if (r.includes('iron') || r.includes('fold')) return 'ironing_folding';
  if (r.includes('shoe')) return 'shoe_tech';
  if (r.includes('manager')) return 'manager';
  if (r.includes('tag')) return 'tagging';
  return 'ironing_folding';
}

export function formatHhmm12(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return String(hhmm || '').trim() || '—';
  const h24 = Number(m[1]);
  const min = m[2];
  if (!Number.isFinite(h24) || h24 < 0 || h24 > 23) return String(hhmm || '').trim();
  return `${String(h24).padStart(2, '0')}:${min}`;
}
export const formatHhmm24 = formatHhmm12;

export function normalizeBreakPolicyPayload(form = {}) {
  const hasExplicitTotal = form.break_duration_mins !== '' && form.break_duration_mins !== undefined && form.break_duration_mins !== null;
  const hasExplicitAllow = form.break_allowance_mins !== '' && form.break_allowance_mins !== undefined && form.break_allowance_mins !== null;
  const rawTotal = hasExplicitTotal ? Number(form.break_duration_mins) : hasExplicitAllow ? Number(form.break_allowance_mins) : 60;
  const safeRawTotal = Number.isFinite(rawTotal) ? rawTotal : 60;
  const isNoBreak = form.break_policy_mode === 'no_break' || (hasExplicitTotal && safeRawTotal <= 0) || (!hasExplicitTotal && hasExplicitAllow && safeRawTotal <= 0);
  if (isNoBreak) {
    return {
      break_duration_mins: 0,
      break_allowance_mins: 0,
      break_policy_mode: 'no_break',
      break_window_start: '',
      break_window_end: '',
      break_window_allowance_mins: 0,
      break_grace_mins: 0,
      break_max_splits: 0,
      break_enforce_window: false,
    };
  }
  const mode = BREAK_POLICY_MODES.some((m) => m.id === form.break_policy_mode) ? form.break_policy_mode : 'anytime';
  const totalMins = Math.max(0, Math.min(240, Math.round(safeRawTotal)));
  const winStart = /^\d{1,2}:\d{2}$/.test(String(form.break_window_start || '').trim()) ? String(form.break_window_start).trim() : '';
  const winEnd = /^\d{1,2}:\d{2}$/.test(String(form.break_window_end || '').trim()) ? String(form.break_window_end).trim() : '';
  const hasWinAllow = form.break_window_allowance_mins !== '' && form.break_window_allowance_mins !== undefined && form.break_window_allowance_mins !== null;
  const winAllow = Math.max(0, Math.min(240, Math.round(hasWinAllow ? Number(form.break_window_allowance_mins) : totalMins) || 0));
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
  const hasTotal = worker.break_duration_mins !== undefined && worker.break_duration_mins !== null && worker.break_duration_mins !== '';
  const hasAllow = worker.break_allowance_mins !== undefined && worker.break_allowance_mins !== null && worker.break_allowance_mins !== '';
  const total = hasTotal ? Number(worker.break_duration_mins) : hasAllow ? Number(worker.break_allowance_mins) : 60;
  const mode = worker.break_policy_mode || 'anytime';
  if (mode === 'no_break' || (Number.isFinite(total) && total <= 0)) {
    return 'No breaks';
  }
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

export function resolveWorkerSchedule(worker = {}) {
  const primaryRole = WORKER_ROLE_LABELS[worker.store_role]
    ? worker.store_role
    : inferWorkerRoleId(worker.store_role || worker.role);
  const primaryStart = String(worker.shift_start || '09:00').trim() || '09:00';
  const primaryEnd = String(worker.shift_end || '19:00').trim() || '19:00';
  const primaryBreakSummary = formatBreakPolicySummary(worker);
  const primaryNoBreak = primaryBreakSummary === 'No breaks';
  const primaryBreakMins = primaryNoBreak
    ? 0
    : Number(worker.break_window_allowance_mins ?? worker.break_duration_mins ?? worker.break_allowance_mins ?? 60);

  const rawBlocks = Array.isArray(worker.shift_blocks) ? worker.shift_blocks : [];
  const shifts = [];
  const firstMatchesPrimary =
    rawBlocks.length > 0 &&
    inferWorkerRoleId(rawBlocks[0]?.role || rawBlocks[0]?.label) === primaryRole &&
    String(rawBlocks[0]?.start || '').trim() === primaryStart &&
    String(rawBlocks[0]?.end || '').trim() === primaryEnd;

  if (!firstMatchesPrimary) {
    shifts.push({
      id: 'shift_1',
      number: 1,
      role: primaryRole,
      label: WORKER_ROLE_LABELS[primaryRole] || worker.role || primaryRole,
      start: primaryStart,
      end: primaryEnd,
      breakMins: Number.isFinite(primaryBreakMins) ? primaryBreakMins : 60,
      noBreak: primaryNoBreak,
      breakText: primaryBreakSummary,
      isPrimary: true,
    });
  }

  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    if (!b || typeof b !== 'object') continue;
    const role = WORKER_ROLE_LABELS[b.role] ? b.role : inferWorkerRoleId(b.role || b.label);
    const start = String(b.start || primaryStart).trim();
    const end = String(b.end || primaryEnd).trim();
    const bm = b.breakMins !== undefined && b.breakMins !== null && b.breakMins !== '' ? Math.max(0, Number(b.breakMins) || 0) : 0;
    const isDupOfPrimary = !firstMatchesPrimary && role === primaryRole && start === primaryStart && end === primaryEnd;
    if (isDupOfPrimary) continue;
    const noBreak = bm <= 0;
    shifts.push({
      id: b.id || `block_${i + 1}`,
      number: shifts.length + 1,
      role,
      label: WORKER_ROLE_LABELS[role] || b.label || role,
      start,
      end,
      breakMins: bm,
      noBreak,
      breakText: noBreak ? 'No break' : `${bm}m break`,
      isPrimary: shifts.length === 0,
    });
  }

  const overviewStart = shifts[0]?.start || primaryStart;
  const overviewEnd = shifts[shifts.length - 1]?.end || primaryEnd;
  return {
    shifts,
    shiftCount: shifts.length,
    isMultiShift: shifts.length > 1,
    overviewStart,
    overviewEnd,
    overviewRangeLabel: `${formatHhmm12(overviewStart)} – ${formatHhmm12(overviewEnd)}`,
    primaryRole,
  };
}
