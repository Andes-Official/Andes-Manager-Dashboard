import { areaMatches, directActivatedMatch, extractOrderCoordinates, resolveActivatedArea } from './puneAreas';

export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateShortCode(existingSet = new Set()) {
  for (let i = 0; i < 200; i += 1) {
    let code = '';
    for (let j = 0; j < 4; j += 1) {
      code += SHORT_CODE_ALPHABET[Math.floor(Math.random() * SHORT_CODE_ALPHABET.length)];
    }
    if (!existingSet.has(code)) return code;
  }
  return `9${Date.now().toString(36).toUpperCase().slice(-3)}`;
}

export function isShortCode(val) {
  return /^[2-9A-HJ-NP-Z]{4}$/.test(String(val || '').trim().toUpperCase());
}

export function parseBagCode(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      const d = JSON.parse(s);
      s = String(d.bagId || d.bag_id || d.code || d.id || '').trim();
    } catch { /* ignore */ }
  }
  if (/^https?:/i.test(s) && s.includes('?')) {
    try {
      const u = new URL(s);
      const qId = u.searchParams.get('bag_id') || u.searchParams.get('bagId') || u.searchParams.get('bag') || u.searchParams.get('code');
      if (qId) s = qId.trim();
    } catch { /* ignore */ }
  }
  if (/^andes:\/\/b\//i.test(s)) s = s.replace(/^andes:\/\/b\//i, '').split('/')[0];
  else if (/^andes:\/\/jutebag\//i.test(s)) s = s.replace(/^andes:\/\/jutebag\//i, '').split('/')[0];
  else if (s.includes('/jutebag/')) s = s.split('/jutebag/').pop().split('/')[0];
  if (s.includes('?')) s = s.split('?')[0];
  s = s.replace(/^#+/, '').replace(/\//g, '').trim();
  const compact = s.replace(/\s+/g, '');
  if (isShortCode(compact)) return compact.toUpperCase();
  if (/^jb-\d+/i.test(compact)) return `JB-${compact.slice(3)}`;
  return s;
}

export function bagDisplayCode(bag) {
  if (!bag) return '';
  if (bag.short_code && bag.pasted_confirmed_at) return bag.short_code;
  return bag.short_code || bag.id || bag.bag_id || '';
}

const FREE_BAG_STATUSES = new Set(['unassigned', 'free', 'available', 'returned', 'retired']);

export function bagIsInCirculation(bag) {
  if (!bag || bag.retired_legacy_bag) return false;
  const orderId = String(bag?.current_order_id || bag?.order_id || '').trim();
  if (!orderId) return false;
  const st = String(bag?.status || '').toLowerCase().trim();
  return !FREE_BAG_STATUSES.has(st);
}

export const RACK_PURPOSES = {
  washing_intake: { label: 'Wash Intake (Rack A)', color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' },
  dry_clean_intake: { label: 'Dry Clean Intake (Rack B)', color: '#d97706', bg: '#fffbeb', border: '#fde68a' },
  intake_overflow: { label: 'Wash & Dry Clean Overflow (Rack C)', color: '#475569', bg: '#f1f5f9', border: '#cbd5e1' },
  folding_queue: { label: 'Folding Queue (Rack E)', color: '#4f46e5', bg: '#eef2ff', border: '#c7d2fe' },
  ironing_queue: { label: 'Iron Finishing (Rack D)', color: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe' },
  dry_clean_finish: { label: 'Dry Clean Finish (Rack F)', color: '#b45309', bg: '#fef3c7', border: '#fcd34d' },
  dispatch_ready: { label: 'Delivery Dispatch (Area-Wise · Racks G–J)', color: '#1d4ed8', bg: '#dbeafe', border: '#93c5fd' },
  shoes_intake: { label: 'Shoes & Bags Intake (Upper)', color: '#ea580c', bg: '#fff7ed', border: '#fed7aa' },
  shoes_ready: { label: 'Shoes & Bags Ready (Upper)', color: '#c2410c', bg: '#ffedd5', border: '#fdba74' },
  unassigned_crate: { label: 'Unassigned Bags Crate (Crate 1 / Crate 2)', color: '#1e40af', bg: '#eff6ff', border: '#93c5fd' },
  overflow: { label: 'Overflow / Hold', color: '#475569', bg: '#f8fafc', border: '#cbd5e1' },
};

export const DEFAULT_QUEUE_POLICY = Object.freeze({
  workerNewOrdersOnly: true,
  workerMaxOrderAgeHours: 72,
  workerQueueCutoffAt: null,
  allowWorkersToExpandLegacy: false,
  transitionQuietMode: false,
  suppressLegacyCustomerAlerts: true,
  legacyAlertMaxAgeHours: 72,
});

export const DEFAULT_WORKER_PERMISSIONS = Object.freeze({
  canOverrideRackSlot: true,
  canViewLegacyBacklog: false,
  canEditPieceCount: true,
  canSelfCheckIn: true,
});

export const DEFAULT_RIDER_PERMISSIONS = Object.freeze({
  canUseRackHub: true,
  canOverrideRackSlot: true,
  canInspectAnyBag: true,
  canForceUnassignBag: false,
});

export function purposeMeta(id) {
  return RACK_PURPOSES[id] || RACK_PURPOSES.overflow;
}

export const WORKFLOW_LANES = [
  { id: 'wash_fold', label: 'Wash & Fold', color: '#2563eb', slaHours: 24 },
  { id: 'wash_iron', label: 'Wash & Iron', color: '#4f46e5', slaHours: 24 },
  { id: 'iron_only', label: 'Iron Only', color: '#0284c7', slaHours: 24 },
  { id: 'dry_clean', label: 'Dry Clean', color: '#d97706', slaHours: 24 },
  { id: 'shoes', label: 'Shoes & Bags', color: '#ea580c', slaHours: 48 },
];

export const BAG_STAGES = [
  { id: 'picked_up', label: 'Picked Up (Rider)', color: '#64748b' },
  { id: 'at_store_intake', label: 'At Store Intake', color: '#2563eb' },
  { id: 'pre_treating', label: 'Dry Clean Pre-Treatment', color: '#d97706' },
  { id: 'in_wash_dry', label: 'Washing & Drying', color: '#0284c7' },
  { id: 'ready_for_finishing', label: 'Drying Complete (Finishing)', color: '#4f46e5' },
  { id: 'in_finishing', label: 'Ironing / Folding', color: '#6d28d9' },
  { id: 'sun_drying', label: 'Sun Drying (2-Day SLA)', color: '#ea580c' },
  { id: 'ready_for_dispatch', label: 'Ready on Delivery Rack', color: '#1d4ed8' },
  { id: 'out_for_delivery', label: 'Out for Delivery', color: '#1e3a8a' },
  { id: 'rescheduled_return', label: 'Rescheduled · Back on Delivery Rack', color: '#b91c1c' },
];

const WORKFLOW_LANE_MAP = new Map(WORKFLOW_LANES.map((l) => [l.id, l]));
const BAG_STAGE_MAP = new Map(BAG_STAGES.map((s) => [s.id, s]));

export function laneMeta(id) {
  return WORKFLOW_LANE_MAP.get(id) || WORKFLOW_LANES[0];
}

export function stageMeta(id) {
  return BAG_STAGE_MAP.get(id) || { id: id || 'unknown', label: id || 'In System', color: '#64748b' };
}

const SHOES_AND_BAGS_RX =
  /\b(shoe|shoes|footwear|sneaker|sneakers|loafer|loafers|sandal|sandals|crocs|birkenstock|birkenstocks|boot|boots|slipper|slippers|backpack|backpacks|trolley|trolleys|handbag|hand\s*bag|laptop\s*bag|leather[\s/]*luxury\s*bag|leather\s*bag|luxury\s*bag|travel[\s/]*duffl?e\s*bag|travel\s*bag|duffl?e\s*bag)\b/i;

const DRY_CLEAN_GARMENT_RX =
  /\b(apron|bathrobe|blazer|blazers|blouse|cushion\s*cover|cushion\s*covers|dhoti|door\s*mat|doormat|dupatta|hanky|handkerchief|hoodie|jacket|jerkin|jeans|joggers|kurta|kurti|lehenga|lahenga|gloves|muffler|pagdi|pajama|pyjama|pillow\s*cover|pillow\s*covers|salwar|saree|sharara|shawl|sherwani|shirt\s*\/\s*pant|shirt\s+pant|single\s+blanket|quilt|skirt|suit|sweater|t[\s-]*shirt|t[\s-]*shirts|top|tops|trouser|trousers|coat|carpet|ladies\s*suit|silk|combo\s*deal)\b/i;

const VALID_LANE_IDS = new Set(['wash_fold', 'wash_iron', 'iron_only', 'dry_clean', 'shoes']);

export function canonicalServiceDisplay(laneId) {
  switch (laneId) {
    case 'wash_fold':
      return 'Wash & Fold';
    case 'wash_iron':
      return 'Wash & Iron';
    case 'iron_only':
      return 'Iron Only';
    case 'dry_clean':
      return 'Dry Clean';
    case 'shoes':
      return 'Shoes & Bags';
    default:
      return 'Wash & Fold';
  }
}

export function resolveLaneForItem(itemName, category = '', laneRules = null, serviceIdHint = '') {
  const raw = String(itemName || '')
    .trim()
    .replace(/_(regular|instant|premium|express|fast)$/i, '')
    .trim();
  const n = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  const spaced = n
    .replace(/[_–-]+/g, ' ')
    .replace(/\s+and\s+/g, ' & ')
    .replace(/\s+/g, ' ')
    .trim();
  const cat = String(category || '').trim().toLowerCase();
  const overrides = laneRules?.itemOverrides || {};

  // 1. Direct canonical lane IDs & bag category labels
  if (n === 'dry_clean' || n === 'dryclean' || spaced === 'dry clean' || spaced === 'dry cleaning') {
    return 'dry_clean';
  }
  if (n === 'wash_iron' || spaced === 'wash & iron' || spaced === 'wash iron') {
    return 'wash_iron';
  }
  if (n === 'wash_fold' || spaced === 'wash & fold' || spaced === 'wash fold' || spaced === 'wash & dry' || spaced === 'wash') {
    return 'wash_fold';
  }
  if (
    n === 'iron_only' ||
    n === 'only_iron' ||
    spaced === 'iron only' ||
    spaced === 'only iron' ||
    spaced === 'steam iron' ||
    spaced === 'steam press' ||
    spaced === 'iron' ||
    spaced === 'ironing'
  ) {
    return 'iron_only';
  }
  if (n === 'shoes' || spaced === 'shoes & bags' || spaced === 'footwear' || spaced === 'bags') {
    return 'shoes';
  }

  // 2. Explicit overrides from dark_store_config/lane_rules
  if (overrides[n]) return overrides[n];
  if (overrides[spaced]) return overrides[spaced];

  // 3. Bracketed / prefixed sub-services (before garment keywords!)
  if (/\(dry\s*clean\)/i.test(n) || spaced.includes('dry clean') || n.includes('dryclean') || n.includes('dry_clean')) {
    return 'dry_clean';
  }
  if (/\(wash\s*&\s*iron\)/i.test(n) || (spaced.includes('wash') && spaced.includes('iron'))) {
    return 'wash_iron';
  }
  if (/\(wash(\s*&\s*fold|\s*&\s*dry)?\)/i.test(n) || spaced.includes('wash & fold') || spaced.includes('wash & dry')) {
    return 'wash_fold';
  }
  const isIronExplicit =
    (n.startsWith('iron_') ||
      n.startsWith('iron ') ||
      n.startsWith('iron–') ||
      n.startsWith('iron-') ||
      spaced.startsWith('iron ') ||
      spaced.includes('ironing') ||
      spaced.includes('iron only') ||
      spaced.includes('only iron') ||
      spaced.includes('steam iron') ||
      spaced.includes('steam press')) &&
    !spaced.includes('wash') &&
    !spaced.includes('dry');
  if (isIronExplicit) return 'iron_only';
  if (spaced.includes('curtain') || spaced.includes('starch')) return 'dry_clean';
  if (spaced.includes('peticoat') || spaced.includes('petticoat')) return 'wash_iron';

  // 4. Shoes & Bags
  if (cat === 'shoes' || cat === 'footwear' || cat === 'bags') return 'shoes';
  if (SHOES_AND_BAGS_RX.test(spaced) && !spaced.includes('paper bag') && !spaced.includes('jute bag')) {
    return 'shoes';
  }

  // 5. ServiceId & catalog category check
  const sid = String(serviceIdHint || '').trim().toLowerCase();
  if (sid.startsWith('dryclean') || sid.endsWith('_dry_clean')) return 'dry_clean';
  if (sid.endsWith('_wash_iron')) return 'wash_iron';
  if (sid.endsWith('_wash')) return 'wash_fold';
  if (sid.startsWith('w53cfdicnddjvk8rzpda')) return 'iron_only';

  const defaults = laneRules?.categoryDefaults || {};
  if (cat && cat !== 'general' && defaults[cat]) return defaults[cat];
  if (cat === 'dry cleaning' || cat === 'premium' || cat === 'premiumgeneral' || cat === 'premiumothers') {
    return 'dry_clean';
  }

  // 6. Offline dry-clean garment fallback (all active dry-cleaning catalog items)
  if (spaced === 'shirts') return 'wash_fold';
  if (DRY_CLEAN_GARMENT_RX.test(n) || DRY_CLEAN_GARMENT_RX.test(spaced)) return 'dry_clean';

  if (defaults[cat]) return defaults[cat];
  return 'wash_fold';
}

export function resolveEffectiveBagLane(bag = null, order = null, laneRules = null) {
  const rawSaved = String(bag?.service_lane || '').trim();
  if (bag?.lane_overridden_by_manager === true && VALID_LANE_IDS.has(rawSaved)) {
    return rawSaved;
  }
  const bagIdUpper = String(bag?.id || bag?.bag_id || '').trim().toUpperCase();
  const shortUpper = String(bag?.short_code || bag?.pending_short_code || '').trim().toUpperCase();
  const matchingEntry = Array.isArray(order?.bags)
    ? order.bags.find((b) => {
        const id = String(b?.bagId || b?.bag_id || '').trim().toUpperCase();
        return id && (id === bagIdUpper || (shortUpper && id === shortUpper));
      })
    : null;
  const orderBagSvc = String(matchingEntry?.service || (Array.isArray(matchingEntry?.services) ? matchingEntry.services[0] : '') || '').trim();
  const explicitSvc = String(orderBagSvc || bag?.current_service || '').trim();
  if (explicitSvc) {
    return resolveLaneForItem(explicitSvc, '', laneRules);
  }
  if (VALID_LANE_IDS.has(rawSaved)) return rawSaved;
  if (order?.service && order?.pickupServicesFinalized !== true) return resolveLaneForItem(order.service, '', laneRules);
  return 'wash_fold';
}

export function extractOrderDeliveryArea(order, bag) {
  const parts = [];
  const seen = new Set();
  const pushVal = (v) => {
    const s = String(v || '').trim();
    if (!s) return;
    const low = s.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      parts.push(s);
    }
  };
  if (order) {
    pushVal(order.areaZone);
    pushVal(order.areaKey);
    pushVal(order.area);
    const del = order.deliveryAddress;
    if (del && typeof del === 'object') {
      pushVal(del.area);
      pushVal(del.addressLine);
      pushVal(del.address);
      pushVal(del.userEnteredAddress);
      pushVal(del.pincode);
    } else if (typeof del === 'string') {
      pushVal(del);
    }
    const loc = order.location;
    if (loc && typeof loc === 'object') {
      pushVal(loc.area);
      pushVal(loc.userEnteredAddress);
      pushVal(loc.address);
      pushVal(loc.pincode);
    }
    pushVal(order.address);
    pushVal(order.customerAddress);
    pushVal(order.pincode);
  }
  if (bag) {
    pushVal(bag.area_zone);
  }
  return parts.join(', ');
}

export function matchDeliveryRackForArea(racks = [], deliveryLocation = '', opts = {}) {
  const cleanLoc = String(deliveryLocation || '').trim();
  const { order = null, bag = null, allowStoreHqFallback = false, preResolvedArea = null } = opts || {};
  const areaKey = String(order?.areaKey || '').trim();
  const coords = preResolvedArea ? null : extractOrderCoordinates(order, bag);
  if ((!cleanLoc && !areaKey && !coords && !preResolvedArea) || !Array.isArray(racks)) return null;

  const resolvedCanonical = preResolvedArea || resolveActivatedArea({
    areaKey,
    text: cleanLoc,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    racks,
    allowStoreHqFallback,
  });
  const queryText = resolvedCanonical || cleanLoc;

  for (const r of racks) {
    if (!r || r.excluded) continue;
    if (r.purpose !== 'dispatch_ready') continue;
    const rackCode = String(r.code || '').trim().toUpperCase();
    if (!rackCode) continue;
    const rackLabel = String(r.label || r.name || `Rack ${rackCode}`).trim();
    const rAreas = Array.isArray(r.areas) ? r.areas : [];
    for (const candidate of rAreas) {
      if (
        (resolvedCanonical && (directActivatedMatch(candidate) || candidate).toLowerCase() === resolvedCanonical.toLowerCase()) ||
        areaMatches(candidate, queryText)
      ) {
        return { rackCode, rackLabel, matchedArea: resolvedCanonical || candidate };
      }
    }
    if (r.shelfOverrides && typeof r.shelfOverrides === 'object') {
      for (const [shelfKey, cfg] of Object.entries(r.shelfOverrides)) {
        if (String(shelfKey).toUpperCase() === 'U') continue;
        const sAreas = Array.isArray(cfg?.areas) ? cfg.areas : [];
        for (const candidate of sAreas) {
          if (
            (resolvedCanonical && (directActivatedMatch(candidate) || candidate).toLowerCase() === resolvedCanonical.toLowerCase()) ||
            areaMatches(candidate, queryText)
          ) {
            return { rackCode, rackLabel, matchedArea: resolvedCanonical || candidate };
          }
        }
      }
    }
  }
  return null;
}

export function pickBestSlot({ slots = [], racks = [], purpose, area = '', sizeUnits = 1, preferBottom = false, strictAreaRack = false, order = null, bag = null, preResolvedArea = null }) {
  const rackMap = new Map((racks || []).map((r) => [String(r.code || '').toUpperCase(), r]));
  const areaClean = String(area || '').trim();
  const areaKey = String(order?.areaKey || '').trim();
  const coords = preResolvedArea ? null : extractOrderCoordinates(order, bag);
  const resolvedCanonical = preResolvedArea || resolveActivatedArea({
    areaKey,
    text: areaClean,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    racks,
    allowStoreHqFallback: (purpose === 'dispatch_ready' || purpose === 'shoes_ready') && Boolean(areaClean || areaKey || coords),
  });
  const effectiveAreaQuery = resolvedCanonical || areaClean;

  const slotEffectiveAreas = (s) => {
    if (Array.isArray(s.areas) && s.areas.length > 0) return s.areas;
    const rack = rackMap.get(String(s.rackCode || '').toUpperCase());
    const shelfOvAreas = rack?.shelfOverrides?.[s.shelf]?.areas;
    if (Array.isArray(shelfOvAreas) && shelfOvAreas.length > 0) return shelfOvAreas;
    return Array.isArray(rack?.areas) ? rack.areas : [];
  };

  let anyConfiguredAreaMatch = Boolean(
    strictAreaRack &&
      (effectiveAreaQuery || coords) &&
      matchDeliveryRackForArea(racks, effectiveAreaQuery, { order, bag, preResolvedArea: resolvedCanonical })
  );

  const findForPurpose = (targetPurpose) => {
    const out = [];
    for (const s of slots || []) {
      if (!s || s.archivedLegacy) continue;
      if (targetPurpose !== 'unassigned_crate' && (s.purpose === 'unassigned_crate' || s.kind === 'crate')) continue;
      const rack = rackMap.get(String(s.rackCode || '').toUpperCase());
      if (rack?.excluded || s.excluded) continue;
      if (s.purpose !== targetPurpose) continue;
      const matchedArea = effectiveAreaQuery
        ? slotEffectiveAreas(s).some((x) =>
            resolvedCanonical
              ? (directActivatedMatch(x) || x).toLowerCase() === resolvedCanonical.toLowerCase()
              : areaMatches(x, effectiveAreaQuery)
          )
        : false;
      if (matchedArea) anyConfiguredAreaMatch = true;
      const cap = Number(s.capacity ?? (targetPurpose === 'unassigned_crate' ? 25 : 1));
      const used = Number(s.usedUnits ?? (Array.isArray(s.bagIds) ? s.bagIds.length : 0));
      if (used + sizeUnits <= cap) {
        out.push({ ...s, _matchedArea: matchedArea });
      }
    }
    return out;
  };

  let eligible = findForPurpose(purpose);
  if (strictAreaRack && effectiveAreaQuery && anyConfiguredAreaMatch) {
    eligible = eligible.filter((s) => s._matchedArea);
  }
  if (!eligible.length && (purpose === 'washing_intake' || purpose === 'dry_clean_intake')) {
    eligible = findForPurpose('intake_overflow');
  }
  if (!eligible.length) return null;

  eligible.sort((a, b) => {
    if (effectiveAreaQuery) {
      const aMatch = a._matchedArea ? 0 : 1;
      const bMatch = b._matchedArea ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    if (purpose === 'shoes_intake') {
      const aB = String(a.rackCode || '').toUpperCase() === 'B' ? 0 : 1;
      const bB = String(b.rackCode || '').toUpperCase() === 'B' ? 0 : 1;
      if (aB !== bB) return aB - bB;
    }
    if (preferBottom) {
      const aBot = a.shelf === '1' ? 0 : 1;
      const bBot = b.shelf === '1' ? 0 : 1;
      if (aBot !== bBot) return aBot - bBot;
    }
    const aUsed = Number(a.usedUnits ?? (a.bagIds?.length || 0));
    const bUsed = Number(b.usedUnits ?? (b.bagIds?.length || 0));
    if (aUsed !== bUsed) return aUsed - bUsed;
    return String(a.slotId).localeCompare(String(b.slotId), undefined, { numeric: true });
  });

  return eligible[0];
}

export function recommendBagPlacement({
  bag = null,
  order = null,
  slots = [],
  racks = [],
  stageOverride,
  laneOverride,
  statusOverride,
}) {
  const status = String(statusOverride ?? bag?.status ?? 'unassigned').trim().toLowerCase();
  const orderId = String(bag?.current_order_id || order?.id || '').trim();
  if (status === 'unassigned' || (!order && !orderId)) {
    const crateSlot = pickBestSlot({ slots, racks, purpose: 'unassigned_crate' });
    const slotId = crateSlot?.slotId || 'CR1';
    return {
      slotId,
      displayTarget: slotId === 'CR2' ? 'Crate 2 (CR2)' : 'Crate 1 (CR1)',
      purpose: 'unassigned_crate',
      targetStage: '',
      lane: '',
      reason: `Unassigned Bag · Keep in ${slotId === 'CR2' ? 'Crate 2 (CR2)' : 'Crate 1 (CR1)'}`,
      area: '',
      deliveryRack: '',
      deliveryAreaMatched: '',
      matchedRack: slotId,
      matchedRackFull: false,
      noRackNeeded: false,
    };
  }

  const stage = String(stageOverride ?? bag?.bag_stage ?? '').trim();
  const lane = String(laneOverride || resolveEffectiveBagLane(bag, order)).trim() || 'wash_fold';
  const orderStatus = effectiveOrderStatus(order);
  const rawDeliveryArea = extractOrderDeliveryArea(order, bag);
  const coords = extractOrderCoordinates(order, bag);
  const resolvedCanonicalArea = resolveActivatedArea({
    areaKey: order?.areaKey || '',
    text: rawDeliveryArea,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    racks,
    allowStoreHqFallback: Boolean(rawDeliveryArea || coords || order),
  });
  const deliveryArea = resolvedCanonicalArea || rawDeliveryArea;
  const deliveryMatch = matchDeliveryRackForArea(racks, deliveryArea, {
    order,
    bag,
    allowStoreHqFallback: true,
    preResolvedArea: resolvedCanonicalArea,
  });
  const deliveryRack = deliveryMatch?.rackCode || '';
  const deliveryAreaMatched = deliveryMatch?.matchedArea || '';

  if (stage === 'out_for_delivery' || status === 'out_for_delivery') {
    return {
      slotId: '',
      displayTarget: 'With Delivery Rider',
      purpose: 'dispatch_ready',
      targetStage: 'out_for_delivery',
      lane,
      reason: deliveryRack
        ? `Out for Delivery · Rider carrying (Delivery Rack ${deliveryRack})`
        : 'Out for Delivery · With Delivery Rider (no store rack)',
      area: deliveryArea,
      deliveryRack,
      deliveryAreaMatched,
      matchedRack: '',
      matchedRackFull: false,
      noRackNeeded: true,
    };
  }

  if (stage === 'sun_drying') {
    return {
      slotId: '',
      displayTarget: 'Sun Drying Area',
      purpose: 'shoes_ready',
      targetStage: 'sun_drying',
      lane,
      reason: 'Out for Sun Drying · No store shelf occupied',
      area: deliveryArea,
      deliveryRack,
      deliveryAreaMatched,
      matchedRack: '',
      matchedRackFull: false,
      noRackNeeded: true,
    };
  }

  let purpose = 'washing_intake';
  let strictAreaRack = false;
  let reason = `Rack A · Wash Intake (${laneMeta(lane).label})`;

  if (stage === 'ready_for_dispatch' || stage === 'rescheduled_return' || (!stage && orderStatus.includes('ready for delivery'))) {
    purpose = lane === 'shoes' ? 'shoes_ready' : 'dispatch_ready';
    strictAreaRack = purpose === 'dispatch_ready';
    reason = lane === 'shoes'
      ? 'Shoes Ready Shelf'
      : (deliveryRack
          ? `Ready for Delivery · ${deliveryAreaMatched || deliveryArea} -> Rack ${deliveryRack}`
          : 'Ready for Delivery · Racks G–J');
  } else if (stage === 'ready_for_finishing' || stage === 'in_finishing') {
    purpose = lane === 'wash_fold' ? 'folding_queue' : lane === 'dry_clean' ? 'dry_clean_finish' : 'ironing_queue';
    reason = lane === 'wash_fold' ? 'Rack E · Folding Queue' : lane === 'dry_clean' ? 'Rack F · Dry Clean Finish (Special bag)' : 'Rack D · Iron Finishing';
  } else if (stage === 'pre_treating') {
    purpose = 'dry_clean_intake';
    reason = 'Rack B · Dry Clean Pre-Treatment';
  } else if (stage === 'in_wash_dry') {
    purpose = lane === 'dry_clean' ? 'dry_clean_intake' : lane === 'shoes' ? 'shoes_intake' : lane === 'iron_only' ? 'ironing_queue' : 'washing_intake';
    reason = lane === 'dry_clean' ? 'Rack B · Dry Clean / Wash' : lane === 'shoes' ? 'Shoes Intake Shelf' : lane === 'iron_only' ? 'Rack D · Iron Finishing' : 'Rack A · Washing & Drying';
  } else if (lane === 'shoes') {
    purpose = 'shoes_intake';
    reason = 'Shoes & Bags Intake (Upper Shelf)';
  } else if (lane === 'dry_clean') {
    purpose = 'dry_clean_intake';
    reason = 'Rack B · Dry Clean Intake';
  } else if (lane === 'iron_only') {
    purpose = 'ironing_queue';
    reason = 'Rack D · Iron Finishing';
  }

  let best = pickBestSlot({ slots, racks, purpose, area: deliveryArea, strictAreaRack, order, bag, preResolvedArea: resolvedCanonicalArea });
  if (!best && purpose === 'dispatch_ready' && deliveryMatch) {
    return {
      slotId: '',
      displayTarget: `Rack ${deliveryRack} (Full)`,
      purpose,
      targetStage: stage || 'ready_for_dispatch',
      lane,
      reason: `${deliveryAreaMatched || deliveryArea} -> Rack ${deliveryRack} is full · Pick slot on Rack ${deliveryRack}`,
      area: deliveryArea,
      deliveryRack,
      deliveryAreaMatched,
      matchedRack: deliveryRack,
      matchedRackFull: true,
      noRackNeeded: false,
    };
  }
  if (!best && purpose !== 'dispatch_ready') {
    best = pickBestSlot({ slots, racks, purpose: 'intake_overflow', area: deliveryArea, order, bag, preResolvedArea: resolvedCanonicalArea }) ||
      pickBestSlot({ slots, racks, purpose: 'washing_intake', area: deliveryArea, order, bag, preResolvedArea: resolvedCanonicalArea });
  }

  const slotId = best?.slotId || '';
  return {
    slotId,
    displayTarget: slotId ? `Rack ${slotId}` : '',
    purpose,
    targetStage: stage || 'at_store_intake',
    lane,
    reason,
    area: deliveryArea,
    deliveryRack,
    deliveryAreaMatched,
    matchedRack: slotId ? slotId[0] : deliveryRack,
    matchedRackFull: false,
    noRackNeeded: false,
  };
}

export async function generateQrDataUrl(text, size = 360) {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toDataURL(String(text || ''), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size,
    color: { dark: '#000000', light: '#ffffff' },
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const QR_PRINT_MIN_MM = 45;
export const QR_PRINT_MAX_MM = 80;

export const DEFAULT_QR_PRINT_DIMS = Object.freeze({
  widthMm: 60,
  heightMm: 60,
  marginMm: 1,
});

export function normalizeQrPrintDims(raw = {}) {
  const wRaw = Number(raw?.widthMm);
  const hRaw = Number(raw?.heightMm);
  const widthMm = Number.isFinite(wRaw)
    ? +Math.min(QR_PRINT_MAX_MM, Math.max(QR_PRINT_MIN_MM, wRaw)).toFixed(1)
    : DEFAULT_QR_PRINT_DIMS.widthMm;
  const heightMm = Number.isFinite(hRaw)
    ? +Math.min(QR_PRINT_MAX_MM, Math.max(QR_PRINT_MIN_MM, hRaw)).toFixed(1)
    : DEFAULT_QR_PRINT_DIMS.heightMm;
  const maxMargin = Math.min(10, Math.max(0, Math.floor(((Math.min(widthMm, heightMm) - 8) / 2) * 10) / 10));
  const mRaw = Number(raw?.marginMm);
  const marginMm = Number.isFinite(mRaw)
    ? +Math.min(maxMargin, Math.max(0, mRaw)).toFixed(1)
    : Math.min(maxMargin, DEFAULT_QR_PRINT_DIMS.marginMm);
  return { widthMm, heightMm, marginMm };
}

export function computeQrLabelMetrics(dims, code = 'ABCD') {
  const d = normalizeQrPrintDims(dims);
  const usableW = +(d.widthMm - d.marginMm * 2).toFixed(2);
  const usableH = +(d.heightMm - d.marginMm * 2).toFixed(2);
  const gapMm = +Math.max(0.6, Math.min(2.5, usableH * 0.023)).toFixed(2);
  const qrMm = +Math.max(8, Math.min(usableW * 0.88, (usableH - gapMm) * 0.785)).toFixed(1);
  const availTextMm = Math.max(3, usableH - qrMm - gapMm);
  const basePt = Math.max(7, Math.min(36, availTextMm * 0.63 * 2.8346));
  const maxPtByWidth = (usableW * 2.8346) / Math.max(1, String(code || 'ABCD').length * 0.74);
  const fontPt = +Math.max(6.5, Math.min(basePt, maxPtByWidth)).toFixed(1);
  return { ...d, usableW, usableH, gapMm, qrMm, fontPt };
}

/**
 * Opens a print-ready thermal label sheet (default 60mm x 60mm, 1mm margin, pure black monochrome)
 * with no boundaries: only the QR code and the bag code below.
 */
export async function printBagStickers(stickers, options = {}) {
  const dims = normalizeQrPrintDims(options?.dimensions || options);
  const base = computeQrLabelMetrics(dims, 'ABCD');

  const rendered = await Promise.all(
    (stickers || []).map(async (st) => {
      const code = String(st?.code ?? st ?? '').trim();
      const dataUrl = await generateQrDataUrl(code, 400);
      const metrics = computeQrLabelMetrics(dims, code);
      return { code, dataUrl, fontPt: metrics.fontPt };
    }),
  );

  const win = window.open('', '_blank', 'width=520,height=640');
  if (!win) throw new Error('Popup blocked. Allow popups to print stickers.');

  const cardsHtml = rendered
    .map((s) => `
      <div class="sticker">
        <img class="qr" src="${s.dataUrl}" alt="${escapeHtml(s.code)}" />
        <div class="code" style="font-size:${s.fontPt}pt">${escapeHtml(s.code)}</div>
      </div>`)
    .join('');

  win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Andes Bag QR Labels (${rendered.length})</title>
  <style>
    @page { size: ${dims.widthMm}mm ${dims.heightMm}mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #000000;
      background: #f1f5f9;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 16px;
      background: #ffffff;
      border-bottom: 1px solid #e2e8f0;
    }
    .toolbar button {
      background: #2563eb;
      color: #ffffff;
      border: 0;
      border-radius: 8px;
      padding: 8px 16px;
      font-weight: 700;
      cursor: pointer;
      font-size: 13px;
    }
    .sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 16px;
      justify-content: center;
      background: #f1f5f9;
    }
    .sticker {
      width: ${dims.widthMm}mm;
      height: ${dims.heightMm}mm;
      padding: ${dims.marginMm}mm;
      background: #ffffff;
      border: 0;
      border-radius: 0;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: ${base.gapMm}mm;
      overflow: hidden;
    }
    .qr {
      width: ${base.qrMm}mm;
      height: ${base.qrMm}mm;
      object-fit: contain;
      display: block;
      image-rendering: pixelated;
    }
    .code {
      font-weight: 900;
      line-height: 1;
      letter-spacing: 0.12em;
      color: #000000;
      text-align: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      white-space: nowrap;
      max-width: ${base.usableW}mm;
      overflow: hidden;
      text-transform: uppercase;
    }
    @media print {
      html, body {
        width: ${dims.widthMm}mm;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .toolbar { display: none !important; }
      .sheet {
        display: block !important;
        margin: 0 !important;
        padding: 0 !important;
        gap: 0 !important;
        background: #ffffff !important;
      }
      .sticker {
        margin: 0 !important;
        border: 0 !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        break-inside: avoid;
        page-break-inside: avoid;
        break-after: page;
        page-break-after: always;
      }
      .sticker:last-child {
        break-after: auto;
        page-break-after: auto;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <strong>Andes Bag QR Labels · ${dims.widthMm} × ${dims.heightMm} mm · ${rendered.length} label${rendered.length === 1 ? '' : 's'}</strong>
    <button onclick="window.print()">Print ${dims.widthMm}×${dims.heightMm} mm</button>
  </div>
  <div class="sheet">${cardsHtml}</div>
</body>
</html>`);
  win.document.close();
}

const READY_BAG_STAGES = new Set(['ready_for_dispatch', 'rescheduled_return', 'out_for_delivery']);
const STARTED_BAG_STAGES = new Set([
  'pre_treating',
  'in_wash_dry',
  'sun_drying',
  'ready_for_finishing',
  'in_finishing',
  'ready_for_dispatch',
  'rescheduled_return',
  'out_for_delivery',
]);

export function isBagReadyForDelivery(bag) {
  if (!bag) return false;
  const st = String(bag.bag_stage || '').toLowerCase().trim();
  const bs = String(bag.status || '').toLowerCase().trim();
  return READY_BAG_STAGES.has(st) || bs === 'out_for_delivery';
}

export function isBagProcessingStarted(bag) {
  if (!bag) return false;
  const st = String(bag.bag_stage || '').toLowerCase().trim();
  return STARTED_BAG_STAGES.has(st) || Boolean(bag.wash_started_at);
}

function toIstDayStr(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const s = val.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    if (/^\d{1,9}$/.test(s)) return '';
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      const d = new Date(parsed + 5.5 * 3600e3);
      return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    }
    return '';
  }
  const ms = toAnyMs(val);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 5.5 * 3600e3);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function toAnyMs(val) {
  if (!val) return null;
  if (typeof val?.toMillis === 'function') {
    try {
      const m = val.toMillis();
      return Number.isFinite(m) ? m : null;
    } catch { return null; }
  }
  if (typeof val?.seconds === 'number' && Number.isFinite(val.seconds)) return val.seconds * 1000;
  if (typeof val?._seconds === 'number' && Number.isFinite(val._seconds)) return val._seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  if (typeof val === 'string' && /^\d{1,9}$/.test(val.trim())) return null;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Computes Clarity Q priority score and badges for a bag in circulation.
 * Strict full-delivery readiness counts are calculated across all active sibling bags.
 */
export function computeBagPriorityMeta(bag, order = null, siblingBags = [], nowMs = Date.now(), opts = {}) {
  const todayIst = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  const assignedMs = toAnyMs(
    bag?.assigned_at ||
    bag?.picked_up_at ||
    order?.pickedUpAt ||
    order?.pickupCompletedAt ||
    order?.createdAt ||
    bag?.updated_at,
  ) ?? nowMs;
  const ageHours = Math.max(0, (nowMs - assignedMs) / 3600e3);
  const lane = String(bag?.service_lane || '').toLowerCase().trim() || 'wash_fold';
  const sla = laneMeta(lane).slaHours || 24;
  const orderDelay = opts?.orderDelay || null;
  const isDelayed = Boolean(orderDelay?.isOperationalDelay) || ageHours > sla;
  const isShoes =
    lane === 'shoes' ||
    String(bag?.current_service || '').toLowerCase().includes('shoe') ||
    /^[A-Z]U\d+$/i.test(String(bag?.slot_id || '').trim());

  const prioReason = String(order?.priorityReason || bag?.priorityReason || '').toLowerCase().trim();
  const isAutoSla =
    order?.priorityAutoEscalated === true ||
    prioReason === 'sla_warning' ||
    prioReason === 'sla_overdue' ||
    (String(order?.priority || '').toLowerCase() === 'high' && Boolean(prioReason));
  const waSent = Boolean(order?.slaApologyWhatsAppSent || bag?.slaApologyWhatsAppSent);

  const started = isBagProcessingStarted(bag);
  const pickupDay = toIstDayStr(order?.scheduledPickupDate || order?.pickupDate || order?.pickupTime || bag?.assigned_at || bag?.picked_up_at);
  const dropDay = toIstDayStr(order?.dropDate || order?.deliveryBy?.combined || order?.deliveryBy?.others || order?.deliveryBy?.shoes);

  const isOverdueStart =
    !started &&
    (prioReason === 'sla_overdue' ||
      (pickupDay && pickupDay < todayIst) ||
      (dropDay && dropDay < todayIst) ||
      ageHours > 12);

  // Same-Day Start explicitly includes shoes so footwear never lags until Day 2.
  const isStartToday =
    !started &&
    !isOverdueStart &&
    (pickupDay === todayIst || dropDay === todayIst || isShoes || ageHours >= 2);

  const activeSiblings = Array.isArray(siblingBags) && siblingBags.length > 0
    ? siblingBags.filter((sb) => sb && !sb.retired_legacy_bag && bagIsInCirculation(sb))
    : [bag].filter(Boolean);
  const readyCount = activeSiblings.filter(isBagReadyForDelivery).length;
  const totalCount = Math.max(1, activeSiblings.length);
  const allReady = readyCount >= totalCount;

  const score =
    (bag?.priority_pinned ? 10000 : 0) +
    (isAutoSla ? 10000 : 0) +
    (isOverdueStart ? 6000 : 0) +
    (isDelayed ? 5000 : 0) +
    (bag?.is_express ? 3000 : 0) +
    (isStartToday ? 2500 : 0) +
    ageHours;

  return {
    ageHours,
    sla,
    isDelayed,
    isShoes,
    isAutoSla,
    priorityReason: prioReason,
    waSent,
    isOverdueStart,
    isStartToday,
    readyCount,
    totalCount,
    allReady,
    score,
  };
}

const TERMINAL_STATUS_SET = new Set([
  'delivered',
  'delivered_at_next_door',
  'delivered at next door',
  'completed',
  'cancelled',
  'canceled',
  'archived',
  'abandoned',
  'rejected',
  'refunded',
]);

export function isTerminalOrderStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (!s) return false;
  if (/\b(not|never|un)\s*cancel/i.test(s) || /\buncancell?ed\b/i.test(s)) return false;
  if (s.includes('cancel')) return true;
  return TERMINAL_STATUS_SET.has(s);
}

export function effectiveOrderStatus(order) {
  if (!order || typeof order !== 'object') return '';
  const s = String(order.rawStatus || order.status || '').trim().toLowerCase();
  const z = String(order.zoneStatus || '').trim().toLowerCase();
  if (s.includes('cancel') || z.includes('cancel')) return 'cancelled';
  if (order.isDelivered === true) return s === 'completed' ? 'completed' : 'delivered';
  if (isTerminalOrderStatus(s)) return s;
  if (isTerminalOrderStatus(z)) return z;
  const hasPickupRider = Boolean(String(order.pickupRiderId || order.riderId || '').trim());
  const hasExplicitDeliveryRider = Boolean(
    String(order.deliveryRiderId || order.deliveryRiderName || '').trim() ||
    (String(order.riderId || '').trim() && String(order.riderId || '').trim() !== String(order.pickupRiderId || '').trim()),
  );
  // Guard stale in-transit zoneStatus left behind when an order was unassigned back to pending / ready.
  if (
    (s === 'pending' || order.needsManualAssignment === true || order.unassignedAt) &&
    !hasPickupRider &&
    /pickup partner|out for pickup/i.test(z)
  ) {
    return 'pending';
  }
  if (
    s === 'ready for delivery' &&
    !hasExplicitDeliveryRider &&
    /delivery partner|out for delivery/i.test(z)
  ) {
    return 'ready for delivery';
  }
  return z || s;
}

const HISTORY_PLACEHOLDER_NAMES = new Set([
  'unknown',
  'unknown order',
  'unnamed',
  'n/a',
  'na',
  'null',
  'none',
  'andes customer',
]);

const HISTORY_FREEING_EVENTS = new Set([
  'unassigned',
  'released',
  'force_unassigned',
  'delivered',
  'marked_delivered_from_rack',
  'moved_out',
  'manual_unassign',
]);

const HISTORY_BAG_ONLY_EVENTS = new Set([
  'created',
  'qr_pasted',
  'qr_paste_undone',
  'bag_code_replaced',
]);

export function extractHistoryOrderId(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const direct = String(ev.order_id || ev.previous_order_id || '').trim();
  if (direct) return direct;
  const afterId = String(ev.after?.current_order_id || ev.after?.order_id || '').trim();
  if (afterId) return afterId;
  const beforeId = String(ev.before?.current_order_id || ev.before?.order_id || '').trim();
  if (beforeId) return beforeId;
  return '';
}

export function formatHistoryOrderBadge({ orderNumber = '', customerName = '', fallbackOrderId = '' } = {}) {
  let numStr = String(orderNumber ?? '').trim();
  if (numStr.startsWith('#')) numStr = numStr.slice(1).trim();
  if (!numStr || HISTORY_PLACEHOLDER_NAMES.has(numStr.toLowerCase()) || (numStr.length >= 18 && !/^\d+$/.test(numStr))) {
    numStr = '';
  }
  let nameStr = String(customerName ?? '').trim();
  if (!nameStr || HISTORY_PLACEHOLDER_NAMES.has(nameStr.toLowerCase())) {
    nameStr = '';
  }
  if (numStr && nameStr) return `#${numStr} · ${nameStr}`;
  if (numStr) return `#${numStr}`;
  if (nameStr) return nameStr;
  const fb = String(fallbackOrderId || '').trim();
  if (fb) return `Order #${fb.length > 8 ? fb.slice(0, 8) : fb}`;
  return '';
}

export function resolveBagHistoryOrderLabels(sortedEvents = [], orderMetaMap = new Map()) {
  const labels = [];
  let activeOrderId = '';
  for (const ev of sortedEvents || []) {
    const key = String(ev?.event || ev?.action || '').trim().toLowerCase();
    const explicitId = extractHistoryOrderId(ev);
    const isFreeing = HISTORY_FREEING_EVENTS.has(key) || key.includes('unassign') || key.includes('conflict_resolved');
    const isBagOnly = HISTORY_BAG_ONLY_EVENTS.has(key);

    let effOrderId = '';
    if (isBagOnly && !explicitId) {
      effOrderId = '';
    } else if (isFreeing) {
      effOrderId = explicitId || activeOrderId;
      activeOrderId = '';
    } else {
      if (explicitId) activeOrderId = explicitId;
      effOrderId = explicitId || activeOrderId;
    }

    const meta = effOrderId && orderMetaMap ? orderMetaMap.get(effOrderId) : null;
    const inlineNum = ev?.order_number ?? ev?.order_global_number ?? ev?.globalOrderNumber;
    const inlineName = ev?.customer_name ?? ev?.current_customer_name;
    labels.push(formatHistoryOrderBadge({
      orderNumber: inlineNum !== undefined && inlineNum !== null && String(inlineNum).trim() ? inlineNum : meta?.orderNumber,
      customerName: inlineName !== undefined && inlineName !== null && String(inlineName).trim() ? inlineName : meta?.customerName,
      fallbackOrderId: effOrderId,
    }));
  }
  return labels;
}

export function expandBagAliasSet(rawAliases = []) {
  const out = new Set();
  for (const raw of rawAliases || []) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const upper = s.toUpperCase();
    out.add(upper);
    const compact = upper.replace(/\s+/g, '');
    if (compact) out.add(compact);
    const m = compact.match(/^(?:JB-)?0*(\d+)$/i);
    if (m && m[1]) {
      const n = String(Number(m[1]));
      if (n && n !== 'NaN') {
        out.add(n);
        out.add(`JB-${n}`);
        out.add(`JB-${n.padStart(7, '0')}`);
      }
    }
  }
  return out;
}

export function stripBagAliasesFromOrderDoc(orderDoc = {}, rawAliases = []) {
  const aliasSet = expandBagAliasSet(rawAliases);
  if (aliasSet.size === 0 || !orderDoc || typeof orderDoc !== 'object') {
    return { changed: false, patch: {} };
  }
  const matches = (val) => {
    const s = String(val || '').trim().toUpperCase();
    if (!s) return false;
    const compact = s.replace(/\s+/g, '');
    if (aliasSet.has(s) || aliasSet.has(compact)) return true;
    const m = compact.match(/^(?:JB-)?0*(\d+)$/i);
    if (m && m[1]) {
      const n = String(Number(m[1]));
      if (aliasSet.has(n) || aliasSet.has(`JB-${n}`) || aliasSet.has(`JB-${n.padStart(7, '0')}`)) {
        return true;
      }
    }
    return false;
  };

  const patch = {};
  let changed = false;

  if (Array.isArray(orderDoc.bags)) {
    let bagsChanged = false;
    const kept = orderDoc.bags.filter((entry) => {
      if (entry && typeof entry === 'object') {
        const idVal = entry.bagId || entry.bag_id || entry.id || '';
        if (matches(idVal)) {
          bagsChanged = true;
          return false;
        }
        return true;
      }
      if (typeof entry === 'string' && matches(entry)) {
        bagsChanged = true;
        return false;
      }
      return true;
    });
    if (bagsChanged) {
      patch.bags = kept;
      changed = true;
    }
  }

  for (const field of ['juteBagIds', 'deliveryJuteBagIds', 'readyBagIds', 'receivedJuteBagIds', 'conflictBagIds']) {
    if (!Array.isArray(orderDoc[field])) continue;
    let fieldChanged = false;
    const kept = orderDoc[field].filter((x) => {
      if (matches(x)) {
        fieldChanged = true;
        return false;
      }
      return true;
    });
    if (fieldChanged) {
      patch[field] = kept;
      changed = true;
    }
  }

  return { changed, patch };
}

/**
 * Single source of truth for dark-store rack/crate occupancy and bag circulation
 * shared between OverviewTab and StoreViewHub so numbers never drift.
 */
export function summarizeDarkStoreFloor(bags = [], slots = []) {
  const bagsBySlot = new Map();
  let totalBags = 0;
  let rackBags = 0;
  let totalRackBags = 0;
  let crateBags = 0;
  let activeCrateBags = 0;
  let conflictBags = 0;
  let outBags = 0;
  let freeBags = 0;
  let totalFreeBags = 0;
  let inCircBags = 0;

  for (const b of bags || []) {
    if (!b || b.retired_legacy_bag) continue;
    totalBags += 1;
    const isConflict = Boolean(b.conflict_flag);
    const inCirc = bagIsInCirculation(b);
    const st = String(b.status || '').toLowerCase().trim();
    const slot = String(b.slot_id || b.rack_slot || b.conflict_slot_id || '').trim().toUpperCase();
    const isCrate = slot === 'CR1' || slot === 'CR2';

    if (inCirc) inCircBags += 1;
    if (!inCirc && !isConflict) totalFreeBags += 1;
    if (slot && !isCrate && (inCirc || isConflict)) totalRackBags += 1;
    if (isCrate && inCirc) activeCrateBags += 1;

    if (slot && (isCrate || inCirc || isConflict)) {
      if (!bagsBySlot.has(slot)) bagsBySlot.set(slot, []);
      bagsBySlot.get(slot).push(b);
    }

    if (isConflict) {
      conflictBags += 1;
    } else if (isCrate) {
      crateBags += 1;
    } else if (slot && inCirc) {
      rackBags += 1;
    } else if (st === 'out_for_delivery' || (inCirc && !slot)) {
      outBags += 1;
    } else {
      freeBags += 1;
    }
  }

  let totalCapacity = 0;
  let occupiedSlots = 0;
  let activeSlots = 0;
  for (const s of slots || []) {
    if (!s || s.excluded || s.archivedLegacy) continue;
    const sid = String(s.slotId || s.id || '').trim().toUpperCase();
    if (sid === 'CR1' || sid === 'CR2') continue;
    activeSlots += 1;
    totalCapacity += Number(s.capacity || 3);
    if ((bagsBySlot.get(sid)?.length || 0) > 0) {
      occupiedSlots += 1;
    }
  }

  return {
    totalBags,
    inCircBags,
    rackBags,
    totalRackBags,
    crateBags,
    activeCrateBags,
    conflictBags,
    outBags,
    freeBags,
    totalFreeBags,
    activeSlots,
    occupiedSlots,
    totalCapacity,
    bagsBySlot,
  };
}
