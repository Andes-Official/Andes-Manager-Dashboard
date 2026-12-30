/**
 * Canonical walk-in and test-order detection helpers shared across
 * delayClassification, orders, dispatchTracker, and UI tabs.
 * Pure JS (zero Firebase or React imports).
 */

export const PURE_STORE_ADDR_RE =
  /^(store\s*walk[-\s]*in|walk[-\s]*in|andes(\s+laundry(\s+store)?)?|dark\s*store|self\s*pickup|store\s*pickup|counter|shop|unknown|n\/a|-)$/i;

export const WALK_IN_SOURCE_RE =
  /^(walk[\s_-]*in|store[\s_-]*walk[\s_-]*in|walkin|store[\s_-]*walkin|outlet|counter|store[\s_-]*pickup|self[\s_-]*pickup)$/i;

export function isWalkInOrder(order) {
  if (!order) return false;
  const o = order?.order || order;
  if (!o) return false;
  const id = String(o.id ?? o.orderId ?? order?.id ?? '').toLowerCase().trim();
  if (id.startsWith('walkin_')) return true;
  if (
    o.isWalkIn === true ||
    o.walkIn === true ||
    o.isStorePickup === true ||
    o.storeSelfPickup === true
  ) {
    return true;
  }
  const candidates = [
    o.leadSource,
    o.orderSource,
    o.orderChannel,
    o.source,
    o.channel,
    o.selectionSource,
    o.location?.selectionSource,
    order?.leadSource,
  ];
  for (const raw of candidates) {
    const src = String(raw || '').trim();
    if (src && WALK_IN_SOURCE_RE.test(src)) return true;
  }
  return false;
}

export function isPureStoreWalkIn(order) {
  if (!order) return false;
  const o = order?.order || order;
  if (!o) return false;
  if (o.isStorePickup === true || o.storeSelfPickup === true || o.deliverySelected === false) {
    return true;
  }
  if (!isWalkInOrder(order)) return false;
  const addr = [
    o.location?.userEnteredAddress,
    o.location?.address,
    typeof o.deliveryAddress === 'string'
      ? o.deliveryAddress
      : o.deliveryAddress?.address || o.deliveryAddress?.addressLine,
    o.address,
    o.formattedAddress,
    o.pickupAddress,
    o.customerAddress,
  ].find((c) => typeof c === 'string' && c.trim());
  if (o.deliverySelected === true) return false;
  if (!addr || PURE_STORE_ADDR_RE.test(addr.trim())) return true;
  return false;
}

/** Detect test / QA / demo orders consistently across Overview, Delays, and Orders. */
export function isTestOrderLike(row) {
  const o = row?.order || row || {};
  if (o.isTestOrder === true || o.isTest === true || o.testOrder === true || o.isDemo === true) return true;
  if (o.isTestOrder === false && o.isTest !== true && o.testOrder !== true && o.isDemo !== true) return false;
  const name = String(row?.customer || row?.name || o.userName || o.customerName || o.name || '').trim().toLowerCase();
  const phone = String(row?.phone || o.userMobile || o.customerNumber || o.phoneNumber || o.phone || '').replace(/\D/g, '');
  const phone10 = phone.length > 10 ? phone.slice(-10) : phone;
  const notes = String(o.customerNote || o.dark_store_note || o.notes || o.note || o.internalNote || '').toLowerCase();
  if (/\b(test|qa|dummy|demo)\b|\b(test order|dummy order|qa test|api[\s_-]*connector)\b/.test(name)) return true;
  if (/\[test\]|#test|\btest order\b/.test(notes)) return true;
  if (phone && (/^0{8,}$/.test(phone) || /^9{10}$/.test(phone10) || /^123456789/.test(phone10))) return true;
  return false;
}

/** Detect test / QA / demo rider accounts consistently across Overview, Dispatch, Live Board, Map, and Riders. */
export function isTestRiderLike(rider) {
  if (!rider || typeof rider !== 'object') return false;
  if (rider.isTestRider === true || rider.isTest === true || rider.testRider === true || rider.isDemo === true) {
    return true;
  }
  const name = String(rider.name || rider.fullName || rider.displayName || rider.riderName || '').trim().toLowerCase();
  const email = String(rider.email || '').trim().toLowerCase();
  if (/\b(test|qa|dummy|demo)\b/i.test(name)) return true;
  if (/(^|[._+-])(test|qa|dummy|demo)([._+-]|@)/i.test(email)) return true;
  return false;
}

/** Active non-test field rider predicate shared across all Manager dashboard views. */
export function isActiveDispatchRider(rider) {
  if (!rider || typeof rider !== 'object') return false;
  if (rider.deleted === true || rider.isDeleted === true || rider.removedAt) return false;
  if (rider.isActive === false || rider.active === false) return false;
  const role = String(rider.role || '').toLowerCase().trim();
  if (role === 'ridermanager' || role === 'admin' || role === 'developer') return false;
  if (isTestRiderLike(rider)) return false;
  return true;
}
