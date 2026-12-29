/**
 * Pure, zero-Firebase state transition helpers for Andes order & jute bag lifecycle invariants.
 * Mirrors the exact runtime guards in CreateWalkInOrderSheet.jsx, firebase.js,
 * OrderWorkbenchTab.jsx, and ManagerManualBagOrderModal.jsx.
 */
import {
  bagDisplayCode,
  bagIsInCirculation,
  isTerminalOrderStatus,
  stripBagAliasesFromOrderDoc,
} from './darkStore.js';

export const NON_CRATE_SLOT_CAP = 3;
export const CRATE_SLOT_IDS = new Set(['CR1', 'CR2']);

export const ALLOWED_ORDER_TYPES = new Set([
  'walk_in',
  'call',
  'subscription',
  'andes_pass',
  'employee',
  'app',
  'web',
]);

export function isCrateSlot(slotId) {
  return CRATE_SLOT_IDS.has(String(slotId || '').trim().toUpperCase());
}

export function normalizeWashGroup(line = {}) {
  const g = String(line.group || line.bucket || '').trim().toLowerCase();
  if (g === 'wash_fold' || g === 'wash_iron') return g;
  const label = String(line.service || line.name || '').trim().toLowerCase();
  if (label.includes('wash') && label.includes('iron')) return 'wash_iron';
  if (label.includes('wash') && label.includes('fold')) return 'wash_fold';
  return g || '';
}

function getBagAliases(bag) {
  if (!bag || typeof bag !== 'object') return [];
  return [
    bag.id,
    bag.bag_id,
    bag.short_code,
    bag.pending_short_code,
    bagDisplayCode(bag),
  ].filter(Boolean);
}

function slotOccupantList(slot) {
  if (!slot || typeof slot !== 'object') return [];
  const raw = Array.isArray(slot.bagIds) ? slot.bagIds : Array.isArray(slot.bag_ids) ? slot.bag_ids : [];
  return [...new Set(raw.map((x) => String(x || '').trim()).filter(Boolean))];
}

function slotCount(slot) {
  if (!slot) return 0;
  const list = slotOccupantList(slot);
  const used = Number(slot.usedUnits ?? slot.used_units ?? list.length);
  return Math.max(list.length, Number.isFinite(used) ? used : 0);
}

function cloneSlotsMap(slotsMap) {
  const next = new Map();
  if (slotsMap instanceof Map) {
    for (const [k, v] of slotsMap.entries()) next.set(k, v ? { ...v, bagIds: slotOccupantList(v) } : v);
  } else if (slotsMap && typeof slotsMap === 'object') {
    for (const [k, v] of Object.entries(slotsMap)) next.set(k, v ? { ...v, bagIds: slotOccupantList(v) } : v);
  }
  return next;
}

function cloneBagsMap(bagsMap) {
  const next = new Map();
  if (bagsMap instanceof Map) {
    for (const [k, v] of bagsMap.entries()) next.set(k, v ? { ...v } : v);
  } else if (bagsMap && typeof bagsMap === 'object') {
    for (const [k, v] of Object.entries(bagsMap)) next.set(k, v ? { ...v } : v);
  }
  return next;
}

function removeBagFromSlot(slotsMap, slotId, bag) {
  const key = String(slotId || '').trim().toUpperCase();
  if (!key || !slotsMap.has(key)) return;
  const slot = slotsMap.get(key);
  const aliases = new Set(getBagAliases(bag).map((a) => String(a).toUpperCase()));
  const kept = slotOccupantList(slot).filter((id) => !aliases.has(id.toUpperCase()));
  const prevUsed = slotCount(slot);
  const removed = prevUsed - kept.length;
  slotsMap.set(key, {
    ...slot,
    bagIds: kept,
    usedUnits: Math.max(0, Math.min(kept.length, prevUsed - Math.max(0, removed))),
  });
}

function addBagToSlot(slotsMap, slotId, bagId) {
  const key = String(slotId || '').trim().toUpperCase();
  if (!key) return { ok: true };
  const existing = slotsMap.get(key) || { id: key, bagIds: [], usedUnits: 0 };
  const list = slotOccupantList(existing);
  const alreadyPresent = list.some((x) => x.toUpperCase() === String(bagId).toUpperCase());
  const nextCount = alreadyPresent ? list.length : slotCount(existing) + 1;
  if (!isCrateSlot(key) && nextCount > NON_CRATE_SLOT_CAP) {
    return {
      ok: false,
      error: `Slot ${key} is full (${slotCount(existing)}/${NON_CRATE_SLOT_CAP}).`,
    };
  }
  const nextList = alreadyPresent ? list : [...list, bagId];
  slotsMap.set(key, {
    ...existing,
    bagIds: nextList,
    usedUnits: nextList.length,
  });
  return { ok: true };
}

export function clearedBagPatch(nowMs = Date.now()) {
  return {
    status: 'unassigned',
    bag_stage: null,
    current_order_id: null,
    current_order_number: null,
    current_customer_name: null,
    current_customer_phone: null,
    current_service: null,
    service_lane: null,
    slot_id: null,
    area_zone: null,
    assigned_at: null,
    picked_up_at: null,
    slot_placed_at: null,
    ready_at: null,
    out_for_delivery_at: null,
    is_express: false,
    is_store_pickup: false,
    priority_pinned: false,
    priority_pin_note: null,
    assigned_worker_id: null,
    assigned_worker_name: null,
    assigned_worker_role: null,
    assigned_worker_at: null,
    delivery_rack_override: false,
    delivery_rack_override_rack: null,
    delivery_rack_override_reason: null,
    bag_notes: [],
    latest_bag_note: null,
    latest_bag_note_at: null,
    latest_bag_note_by: null,
    conflict_flag: false,
    conflict_status: null,
    conflict_reason: null,
    conflict_slot_id: null,
    conflict_order_id: null,
    conflict_order_number: null,
    conflict_customer_name: null,
    conflict_previous_order_id: null,
    conflict_detected_at: null,
    awaiting_crate_return: true,
    updated_at: nowMs,
  };
}

export function validateOrderCreationPayload(payload = {}, { existingBagsMap = new Map(), slotsMap = new Map() } = {}) {
  const errors = [];
  const orderType = String(payload.orderType || payload.orderSource || 'walk_in').toLowerCase().trim();
  const isStoreSelfPickup = Boolean(payload.isStorePickup || payload.storeSelfPickup || payload.deliverySelected === false);

  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  if (lines.length === 0) {
    errors.push('At least one service line is required.');
  }

  // Wash & Fold and Wash & Iron may coexist on the same order; only duplicate lines in the SAME wash group are blocked.
  const seenWashGroups = new Set();
  const normalizedLines = lines.map((line) => {
    const group = normalizeWashGroup(line);
    const isKg = group === 'wash_fold' || group === 'wash_iron' || line.isKg === true;
    if (group === 'wash_fold' || group === 'wash_iron') {
      if (seenWashGroups.has(group)) {
        errors.push(`Duplicate ${group === 'wash_fold' ? 'Wash & Fold' : 'Wash & Iron'} line is not allowed.`);
      }
      seenWashGroups.add(group);
    }
    // Preserve qty: 0 explicitly on kg lines (never coerce 0 -> 1).
    const rawQty = line.qty ?? line.quantity ?? (isKg ? 0 : 1);
    const qtyNum = Number(rawQty);
    const qty = Number.isFinite(qtyNum) && qtyNum >= 0 ? qtyNum : (isKg ? 0 : 1);
    const rate = Math.max(0, Number(line.rate ?? line.price ?? 0) || 0);
    return {
      ...line,
      group,
      isKg,
      qty,
      rate,
      amount: qty * rate,
    };
  });

  const bagIds = Array.isArray(payload.bagIds)
    ? [...new Set(payload.bagIds.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];

  const bagsMap = cloneBagsMap(existingBagsMap);
  const slotMap = cloneSlotsMap(slotsMap);
  const slotCountsPending = new Map();

  for (const bagId of bagIds) {
    const bag = bagsMap.get(bagId);
    if (!bag) {
      errors.push(`Bag ${bagId} not found.`);
      continue;
    }
    if (bagIsInCirculation(bag) && bag.current_order_id) {
      errors.push(`Bag ${bagDisplayCode(bag)} is already active on order ${bag.current_order_id}.`);
      continue;
    }
    const targetSlot = String(payload.slotId || bag.slot_id || '').trim().toUpperCase();
    if (targetSlot && !isCrateSlot(targetSlot)) {
      const slot = slotMap.get(targetSlot);
      const baseCount = slotCount(slot);
      const alreadyInSlot = slot && slotOccupantList(slot).some((x) => x.toUpperCase() === bagId.toUpperCase());
      const added = alreadyInSlot ? 0 : 1;
      const nextTotal = baseCount + (slotCountsPending.get(targetSlot) || 0) + added;
      if (nextTotal > NON_CRATE_SLOT_CAP) {
        errors.push(`Slot ${targetSlot} exceeds ${NON_CRATE_SLOT_CAP}-bag capacity.`);
      } else {
        slotCountsPending.set(targetSlot, (slotCountsPending.get(targetSlot) || 0) + added);
      }
    }
  }

  // Always preserve requested drop schedule even on pure store self-pickup walk-ins.
  const dropDate = payload.dropDate || null;
  const dropDay = payload.dropDay || (dropDate ? String(dropDate).slice(0, 10) : null);
  const dropSlot = payload.dropSlot || null;
  const walkInRequestedTime = payload.walkInRequestedTime || null;
  const slotId = payload.slotId ? String(payload.slotId).trim().toUpperCase() : null;

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      orderType: ALLOWED_ORDER_TYPES.has(orderType) ? orderType : 'walk_in',
      isStorePickup: isStoreSelfPickup,
      lines: normalizedLines,
      juteBagIds: bagIds,
      dropDate,
      dropDay,
      dropSlot,
      walkInRequestedTime,
      slot_id: slotId,
      canProceedWithoutBags: bagIds.length === 0,
    },
  };
}

export function attachBagToOrderState({ order, bag, targetSlotId = '', slotsMap = new Map(), nowMs = Date.now() }) {
  if (!order || !bag) return { ok: false, error: 'Order and bag are required.' };
  if (bagIsInCirculation(bag) && bag.current_order_id && bag.current_order_id !== order.id) {
    return {
      ok: false,
      error: `Bag ${bagDisplayCode(bag)} is already active on order ${bag.current_order_id}.`,
    };
  }
  const nextSlots = cloneSlotsMap(slotsMap);
  const prevSlotId = bag.slot_id ? String(bag.slot_id).trim().toUpperCase() : null;
  const nextSlotId = targetSlotId ? String(targetSlotId).trim().toUpperCase() : prevSlotId;

  if (nextSlotId && nextSlotId !== prevSlotId) {
    const addRes = addBagToSlot(nextSlots, nextSlotId, bag.id);
    if (!addRes.ok) return { ok: false, error: addRes.error };
    if (prevSlotId) removeBagFromSlot(nextSlots, prevSlotId, bag);
  } else if (nextSlotId) {
    const addRes = addBagToSlot(nextSlots, nextSlotId, bag.id);
    if (!addRes.ok) return { ok: false, error: addRes.error };
  }

  const prevIds = Array.isArray(order.juteBagIds) ? [...order.juteBagIds] : [];
  const nextIds = prevIds.includes(bag.id) ? prevIds : [...prevIds, bag.id];
  const prevBagsArr = Array.isArray(order.bags) ? [...order.bags] : [];
  const alreadyEntry = prevBagsArr.some((e) => (typeof e === 'string' ? e : e?.bagId || e?.id) === bag.id);
  const nextBagsArr = alreadyEntry
    ? prevBagsArr
    : [...prevBagsArr, { bagId: bag.id, short_code: bagDisplayCode(bag), slot_id: nextSlotId || null }];

  return {
    ok: true,
    order: { ...order, juteBagIds: nextIds, bags: nextBagsArr, updated_at: nowMs },
    bag: {
      ...bag,
      status: 'in_store',
      bag_stage: bag.bag_stage && bag.bag_stage !== 'unassigned' ? bag.bag_stage : 'awaiting_sort',
      current_order_id: order.id,
      current_order_number: order.orderNumber || order.id,
      slot_id: nextSlotId || null,
      assigned_at: bag.assigned_at || nowMs,
      awaiting_crate_return: false,
      conflict_flag: false,
      conflict_reason: null,
      updated_at: nowMs,
    },
    slotsMap: nextSlots,
  };
}

export function releaseBagFromOrderState({ order, bag, slotsMap = new Map(), nowMs = Date.now() }) {
  if (!bag) return { ok: false, error: 'Bag is required.' };
  const nextSlots = cloneSlotsMap(slotsMap);
  const aliases = getBagAliases(bag);
  if (bag.slot_id) removeBagFromSlot(nextSlots, bag.slot_id, bag);
  // Also purge stale references from any slot document listing this bag or its alias.
  for (const [sid] of nextSlots.entries()) {
    removeBagFromSlot(nextSlots, sid, bag);
  }
  const stripped = order ? stripBagAliasesFromOrderDoc(order, aliases) : { changed: false, patch: {} };
  const nextOrder = order
    ? { ...order, ...(stripped.changed ? stripped.patch : {}), updated_at: nowMs }
    : null;
  return {
    ok: true,
    order: nextOrder,
    bag: { ...bag, ...clearedBagPatch(nowMs) },
    slotsMap: nextSlots,
  };
}

export function swapBagOnOrderState({ order, oldBag, newBag, targetSlotId = '', slotsMap = new Map(), nowMs = Date.now() }) {
  if (!order || !oldBag || !newBag) return { ok: false, error: 'Order, oldBag, and newBag are required.' };
  if (bagIsInCirculation(newBag) && newBag.current_order_id && newBag.current_order_id !== order.id) {
    return {
      ok: false,
      error: `Replacement bag ${bagDisplayCode(newBag)} is already active on order ${newBag.current_order_id}.`,
    };
  }
  const inheritSlot = targetSlotId || oldBag.slot_id || newBag.slot_id || '';
  const rel = releaseBagFromOrderState({ order, bag: oldBag, slotsMap, nowMs });
  const att = attachBagToOrderState({
    order: rel.order,
    bag: newBag,
    targetSlotId: inheritSlot,
    slotsMap: rel.slotsMap,
    nowMs,
  });
  if (!att.ok) return att;
  return {
    ok: true,
    order: att.order,
    oldBag: rel.bag,
    newBag: att.bag,
    slotsMap: att.slotsMap,
  };
}

export function splitAddBagToOrderState({ order, newBag, targetSlotId = '', slotsMap = new Map(), nowMs = Date.now() }) {
  return attachBagToOrderState({ order, bag: newBag, targetSlotId, slotsMap, nowMs });
}

export function moveBagBetweenOrdersState({ bag, fromOrder, toOrder, targetSlotId = '', slotsMap = new Map(), nowMs = Date.now() }) {
  if (!bag || !fromOrder || !toOrder) return { ok: false, error: 'Bag, source order, and target order are required.' };
  if (fromOrder.id === toOrder.id) return { ok: false, error: 'Source and target order are identical.' };
  const rel = releaseBagFromOrderState({ order: fromOrder, bag, slotsMap, nowMs });
  const att = attachBagToOrderState({
    order: toOrder,
    bag: { ...rel.bag, conflict_flag: false, conflict_reason: null },
    targetSlotId: targetSlotId || bag.slot_id || '',
    slotsMap: rel.slotsMap,
    nowMs,
  });
  if (!att.ok) return att;
  return {
    ok: true,
    fromOrder: rel.order,
    toOrder: att.order,
    bag: att.bag,
    slotsMap: att.slotsMap,
  };
}

export function advanceOrderLifecycleState({ order, nextStatus, bagsMap = new Map(), slotsMap = new Map(), nowMs = Date.now() }) {
  if (!order) return { ok: false, error: 'Order is required.' };
  const statusStr = String(nextStatus || '').trim();
  const nextBags = cloneBagsMap(bagsMap);
  const nextSlots = cloneSlotsMap(slotsMap);
  const isTerminal = isTerminalOrderStatus(statusStr);
  const isDelivered = isTerminal && !statusStr.toLowerCase().includes('cancel');

  const activeBagIds = Array.isArray(order.juteBagIds) ? [...order.juteBagIds] : [];
  let nextOrder = {
    ...order,
    status: statusStr,
    isDelivered: isDelivered ? true : Boolean(order.isDelivered),
    updated_at: nowMs,
  };

  if (isTerminal) {
    // Preserve deliveredJuteBagIds audit history when closing a delivered/completed order.
    const existingDelivered = Array.isArray(order.deliveredJuteBagIds) ? order.deliveredJuteBagIds : [];
    const preserved = isDelivered ? [...new Set([...existingDelivered, ...activeBagIds])] : existingDelivered;
    const freedBags = [];

    for (const [bid, b] of nextBags.entries()) {
      const linked = activeBagIds.includes(bid) || b?.current_order_id === order.id;
      if (!linked) continue;
      const rel = releaseBagFromOrderState({ order: nextOrder, bag: b, slotsMap: nextSlots, nowMs });
      nextOrder = rel.order;
      nextBags.set(bid, rel.bag);
      for (const [sid, sVal] of rel.slotsMap.entries()) nextSlots.set(sid, sVal);
      freedBags.push(bid);
    }

    nextOrder = {
      ...nextOrder,
      juteBagIds: [],
      deliveryJuteBagIds: [],
      readyBagIds: [],
      bags: [],
      deliveredJuteBagIds: preserved,
    };
    return { ok: true, order: nextOrder, bagsMap: nextBags, slotsMap: nextSlots, freedBags };
  }

  // Non-terminal transitions explicitly succeed even with 0 bags attached.
  return { ok: true, order: nextOrder, bagsMap: nextBags, slotsMap: nextSlots, freedBags: [] };
}

export function deleteOrderAndFreeBagsState({ order, bagsMap = new Map(), slotsMap = new Map(), nowMs = Date.now() }) {
  if (!order) return { ok: false, error: 'Order is required.' };
  const nextBags = cloneBagsMap(bagsMap);
  const nextSlots = cloneSlotsMap(slotsMap);
  const orderAliases = new Set([
    ...(Array.isArray(order.juteBagIds) ? order.juteBagIds : []),
    ...(Array.isArray(order.deliveryJuteBagIds) ? order.deliveryJuteBagIds : []),
    ...(Array.isArray(order.readyBagIds) ? order.readyBagIds : []),
    ...(Array.isArray(order.conflictBagIds) ? order.conflictBagIds : []),
    ...(Array.isArray(order.bags) ? order.bags.map((e) => (typeof e === 'string' ? e : e?.bagId || e?.id)) : []),
  ].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean));

  const freedBags = [];
  for (const [bid, bag] of nextBags.entries()) {
    if (!bag) continue;
    const bagMatchesOrder = bag.current_order_id === order.id;
    const bagMatchesAlias = getBagAliases(bag).some((a) => orderAliases.has(String(a).toUpperCase()));
    if (!bagMatchesOrder && !bagMatchesAlias) continue;

    if (bag.slot_id) removeBagFromSlot(nextSlots, bag.slot_id, bag);
    for (const [sid] of nextSlots.entries()) removeBagFromSlot(nextSlots, sid, bag);
    nextBags.set(bid, { ...bag, ...clearedBagPatch(nowMs) });
    freedBags.push(bagDisplayCode(bag));
  }

  return {
    ok: true,
    deletedOrderId: order.id,
    freedBags,
    bagsMap: nextBags,
    slotsMap: nextSlots,
  };
}
