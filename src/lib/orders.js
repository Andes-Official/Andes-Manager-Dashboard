// Pure helpers for turning rider orders (`cartdetails`) and manager entries
// into the quantities the dashboard shows. No prices or amounts on purpose:
// revenue lives only in the Admin site.

import { buildCompactServiceBreakdown, buildOrderServiceBreakdownFromLines } from './orderBagDetails';
import { effectiveOrderStatus } from './darkStore';
import { formatSlot24h } from './timeFormat';
import { isWalkInOrder, isPureStoreWalkIn, isTestOrderLike, isTestRiderLike, isActiveDispatchRider } from './walkIn.js';
import { classifyOrderDelay } from './delayClassification.js';
import {
  fmtInrPlain,
  getOrderPartialMeta,
  getOrderPaymentEvents,
  getOrderRevenueEvents,
} from './partialDelivery.js';

export { isWalkInOrder, isPureStoreWalkIn, isTestOrderLike, isTestRiderLike, isActiveDispatchRider };

const RAW_STATUS_DISPLAY_MAP = {
  pending: 'Pending',
  'order placed': 'Order Placed',
  order_placed: 'Order Placed',
  placed: 'Order Placed',
  confirmed: 'Confirmed',
  assigned: 'Assigned',
  'pickup partner on the way': 'Pickup on the Way',
  pickup_partner_on_the_way: 'Pickup on the Way',
  'out for pickup': 'Out for Pickup',
  out_for_pickup: 'Out for Pickup',
  'order picked up': 'Picked Up (Transit)',
  'picked up': 'Picked Up (Transit)',
  picked_up: 'Picked Up (Transit)',
  'reached laundry facility': 'At Store',
  'reached store': 'At Store',
  reached_store: 'At Store',
  reached_laundry: 'At Store',
  at_store: 'At Store',
  in_store: 'At Store',
  processing: 'Processing',
  washing: 'Washing',
  drying: 'Drying',
  ironing: 'Ironing',
  folding: 'Folding',
  packing: 'Packing',
  'ready for delivery': 'Ready for Delivery',
  ready_for_delivery: 'Ready for Delivery',
  ready: 'Ready for Delivery',
  'delivery partner on the way': 'Out for Delivery',
  delivery_partner_on_the_way: 'Out for Delivery',
  'out for delivery': 'Out for Delivery',
  out_for_delivery: 'Out for Delivery',
  partially_delivered: 'Partially Delivered',
  'partially delivered': 'Partially Delivered',
  partial_delivery: 'Partially Delivered',
  delivered: 'Delivered',
  delivered_at_next_door: 'Delivered',
  'delivered at next door': 'Delivered',
  completed: 'Completed',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
};

/** Converts raw Firestore status strings into clean human-readable labels. */
export function humanizeOrderStatus(rawStatus, { isCustomerHold = false, isDelivered = false } = {}) {
  if (isDelivered) return 'Delivered';
  if (isCustomerHold) return 'Customer Delayed';
  const raw = String(rawStatus || '').trim();
  if (!raw) return 'Pending';
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  if (RAW_STATUS_DISPLAY_MAP[key]) return RAW_STATUS_DISPLAY_MAP[key];
  const under = key.replace(/\s+/g, '_');
  if (RAW_STATUS_DISPLAY_MAP[under]) return RAW_STATUS_DISPLAY_MAP[under];
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export const SERVICE_GROUPS = [
  { id: 'wash_iron', label: 'Wash & Iron', byKg: true },
  { id: 'wash_fold', label: 'Wash & Fold', byKg: true },
  { id: 'dry_clean', label: 'Dry Cleaning', byKg: false },
  { id: 'iron', label: 'Only Iron', byKg: false },
  { id: 'shoes', label: 'Footwear & Bags', byKg: false },
  { id: 'household', label: 'Household & Bedding', byKg: false },
  { id: 'other', label: 'Other', byKg: false },
];

export const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
export const round1 = (n) => Math.round(num(n) * 10) / 10;

export function formatPieces(n) {
  const count = Math.round(num(n));
  return `${count} ${count === 1 ? 'pc' : 'pcs'}`;
}

export function formatInrSigned(n) {
  const v = Math.round(num(n));
  if (v < 0) return `-₹${Math.abs(v).toLocaleString('en-IN')}`;
  return `₹${v.toLocaleString('en-IN')}`;
}

export function resolveOrderNumberDisplay(order) {
  if (!order) return '#—';
  const gn = order.globalOrderNumber;
  if (gn !== null && gn !== undefined && Number(gn) > 0) return `#${gn}`;
  const on = order.orderNumber;
  if (on !== null && on !== undefined && /^\d+$/.test(String(on).trim())) return `#${String(on).trim()}`;
  const id = String(order.id || '').trim();
  return id ? `#${id.slice(-6).toUpperCase()}` : '#—';
}

export function isPlaceholderPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits || digits.length < 7) return true;
  if (/^(\d)\1+$/.test(digits)) return true;
  if (/^0{5,}/.test(digits)) return true;
  return false;
}

const SNAKE_SERVICE_NAMES = {
  wash_fold: 'Wash & Fold',
  wash_and_fold: 'Wash & Fold',
  wash_iron: 'Wash & Iron',
  wash_and_iron: 'Wash & Iron',
  dry_clean: 'Dry Cleaning',
  dry_cleaning: 'Dry Cleaning',
  iron_only: 'Only Iron',
  only_iron: 'Only Iron',
  steam_iron: 'Steam Iron',
  shoes: 'Footwear & Bags',
  footwear: 'Footwear & Bags',
};

export function cleanServiceName(raw) {
  let k = String(raw ?? '').trim();
  if (!k) return '';
  if (k.toLowerCase().endsWith('_piece')) k = k.slice(0, -6);
  if (k.startsWith('Iron_')) {
    const last = k.lastIndexOf('_');
    if (last > 4) k = k.slice(5, last) || 'Iron';
  }
  k = k.replace(/_(regular|instant|premium|express|deal)$/i, '').trim();
  const snakeHit = SNAKE_SERVICE_NAMES[k.toLowerCase().replace(/\s+/g, '_')];
  if (snakeHit) return snakeHit;
  if (/^[a-z]+(_[a-z]+)+$/i.test(k)) {
    k = k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  const lower = k.toLowerCase();
  if (lower === 'wash & iron (wash & steam iron)' || lower === 'wash & iron (steam iron)') {
    return 'Wash & Steam Iron';
  }
  if (lower.startsWith('wash & iron (') && k.endsWith(')')) {
    return k.slice('wash & iron ('.length, -1).trim() || k;
  }
  return k;
}

const META_KEYS = new Set([
  'piece', 'pieces', 'price', 'total', 'note', 'quantity', 'unit', 'unitName',
  'rate', 'pricePerKg', 'perKg', 'addedAt', 'updatedAt', 'service', 'serviceName', 'name',
]);

const qtyOf = (val) => {
  if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : 1;
  if (typeof val === 'string') return num(val) || 1;
  if (val && typeof val === 'object') {
    const q = num(val.qty ?? val.quantity ?? val.pieces ?? val.piece ?? val.count);
    return q > 0 ? q : 1;
  }
  return 1;
};

// "Iron_Saree Ironing_regular" -> "Saree Ironing"
// "Wash & Iron (Wash & Steam Iron)_regular" -> "Wash & Steam Iron"
export function cleanName(key) {
  return cleanServiceName(key);
}

// Same formats the server's normalizeServices() accepts.
function parseServices(raw) {
  const out = [];
  if (!raw) return out;
  if (Array.isArray(raw)) {
    raw.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const svc = String(item.service ?? item.serviceName ?? item.name ?? '').trim();
      if (svc) {
        const rawQ = item.qty ?? item.quantity ?? item.pieces ?? item.piece ?? item.count;
        const parsedQ = (rawQ === 0 || rawQ === '0') ? 0 : (num(rawQ) || 1);
        out.push({ key: svc, qty: parsedQ });
        return;
      }
      Object.entries(item).forEach(([k, v]) => { if (!META_KEYS.has(k)) out.push({ key: k, qty: qtyOf(v) }); });
    });
  } else if (typeof raw === 'object') {
    Object.entries(raw).forEach(([k, v]) => out.push({ key: k, qty: qtyOf(v) }));
  }
  return out;
}

function washGroup(name) {
  const n = name.toLowerCase().replace(/_/g, ' ').replace(/\s+and\s+/g, ' & ')
    .replace(/\s*\((general|regular)\)\s*$/, '').replace(/\s+/g, ' ').trim();
  if (n === 'wash & fold' || n === 'wash fold') return 'wash_fold';
  if (
    n === 'wash & iron' ||
    n === 'wash iron' ||
    n === 'wash & steam iron' ||
    n === 'wash steam iron' ||
    n === 'wash & iron (wash & steam iron)' ||
    n === 'wash & iron (steam iron)'
  ) return 'wash_iron';
  return null;
}

/** Service group for a line name; `categories` maps lower-case price name -> price category. */
export function groupOf(rawKey, categories = {}) {
  const cleaned = cleanName(rawKey);
  const wash = washGroup(cleaned);
  if (wash) return wash;
  const name = cleaned.toLowerCase();
  const cat = String(categories[name] || '').toLowerCase();
  if (name.includes('wash & iron') || name.includes('wash and iron')) return 'wash_iron';
  if (name.includes('wash & fold') || name.includes('wash and fold')) return 'wash_fold';
  if (cat.includes('dry') || name.includes('dry clean')) return 'dry_clean';
  if (String(rawKey).startsWith('Iron_') || cat.includes('iron') || /\b(iron|ironing|press)\b/.test(name)) return 'iron';
  if (/\b(shoe|shoes|sneaker|sneakers|boot|boots|sandal|loafer|heels|footwear|bag|handbag|backpack|suitcase|luggage)\b/.test(name)) return 'shoes';
  if (/\b(bed\s*sheet|bedsheet|blanket|duvet|quilt|comforter|curtain|pillow|towel|linen|bedding|carpet|rug|sofa)\b/.test(name)) return 'household';
  return 'other';
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** 'YYYY-MM-DD' of a Date in India time. */
export const istDay = (d) => {
  if (!d || !(d instanceof Date) || isNaN(d.getTime())) return '';
  try {
    return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
  } catch {
    return '';
  }
};

const toDate = (v) => {
  if (!v) return null;
  if (typeof v.toDate === 'function') {
    try {
      const d = v.toDate();
      return (d instanceof Date && !isNaN(d.getTime())) ? d : null;
    } catch {
      return null;
    }
  }
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === 'object' && typeof v.seconds === 'number' && Number.isFinite(v.seconds)) {
    const d = new Date(v.seconds * 1000 + Math.floor((Number(v.nanoseconds) || 0) / 1e6));
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === 'object' && typeof v._seconds === 'number' && Number.isFinite(v._seconds)) {
    const d = new Date(v._seconds * 1000 + Math.floor((Number(v._nanoseconds) || 0) / 1e6));
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v < 10000000000 ? v * 1000 : v);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed || /^\d{1,9}$/.test(trimmed)) return null;
    if (/^\d{10,}$/.test(trimmed)) {
      const n = Number(trimmed);
      const d = new Date(n < 10000000000 ? n * 1000 : n);
      return isNaN(d.getTime()) ? null : d;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = new Date(`${trimmed}T12:00:00+05:30`);
      return isNaN(d.getTime()) ? null : d;
    }
    const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (dmy) {
      const hh = (dmy[4] || '12').padStart(2, '0');
      const mm = (dmy[5] || '00').padStart(2, '0');
      const d = new Date(`${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}T${hh}:${mm}:00+05:30`);
      return isNaN(d.getTime()) ? null : d;
    }
    // Never pass yearless "DD Mon" strings (e.g. "29 Dec") to Date.parse(): V8 defaults to year 2001.
    if (!/\b20\d{2}\b/.test(trimmed) && /\b\d{1,2}\s+[A-Za-z]{3}\b/.test(trimmed)) return null;
    const parsed = Date.parse(trimmed);
    if (!isNaN(parsed)) return new Date(parsed);
  }
  return null;
};

/**
 * Pickup day of a rider order. The apps store it in several shapes:
 * scheduledPickupDate (Timestamp/Date/String), pickupDate ('YYYY-MM-DD' or 'DD/MM/YYYY'),
 * pickupTime (Timestamp, ISO string, or text like "Tue, 14 Oct · 6:00 PM - 10:00 PM"),
 * date / orderDate, or createdAt / orderTimestamp / updatedAt fallback.
 */
export function pickupDay(o) {
  if (!o) return '';
  // 1. scheduledPickupDate (e.g. advance bookings) — fast-path ISO/DMY strings before toDate()
  if (typeof o.scheduledPickupDate === 'string') {
    const trimmed = o.scheduledPickupDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const sched = toDate(o.scheduledPickupDate);
  if (sched) return istDay(sched);

  // 2. pickupDate
  if (o.pickupDate) {
    if (typeof o.pickupDate === 'string') {
      const pd = o.pickupDate.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(pd)) return pd;
      const dmy = pd.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
      if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    const d = toDate(o.pickupDate);
    if (d) return istDay(d);
  }

  // 3. pickupTime
  const pt = o.pickupTime;
  if (typeof pt === 'string') {
    const trimmed = pt.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    const ptDate = toDate(pt);
    if (ptDate) return istDay(ptDate);
    const m = trimmed.match(/\b(\d{1,2})\s+([A-Za-z]{3})/);
    const created = toDate(o.createdAt) || toDate(o.orderTimestamp) || toDate(o.updatedAt);
    if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
      let year = created ? created.getFullYear() : new Date().getFullYear();
      const month = MONTHS[m[2].toLowerCase()];
      if (created && month < created.getMonth() - 6) year += 1;
      return `${year}-${String(month + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    }
  } else {
    const ptDate = toDate(pt);
    if (ptDate) return istDay(ptDate);
  }

  // 4. date or orderDate
  if (o.date || o.orderDate) {
    const rawD = o.date || o.orderDate;
    if (typeof rawD === 'string') {
      const trimmed = rawD.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
      const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
      if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    const d = toDate(rawD);
    if (d) return istDay(d);
  }

  // 5. fallback: createdAt, orderTimestamp, or updatedAt
  const created = toDate(o.createdAt) || toDate(o.orderTimestamp) || toDate(o.updatedAt);
  if (created) return istDay(created);

  return '';
}

export const safeString = (val) => {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const s = val.trim();
    return s || null;
  }
  if (typeof val === 'number') return String(val);
  if (typeof val === 'object') {
    const s = val.name || val.slot || val.label || val.title;
    if (typeof s === 'string' && s.trim()) return s.trim();
  }
  return null;
};

/** Expected drop/delivery day of a rider order in 'YYYY-MM-DD' IST format. */
export function getDropDay(o) {
  if (!o) return '';
  // 1. Explicit dropDate
  if (o.dropDate) {
    const dd = String(o.dropDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dd)) return dd;
    const dmy = dd.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    const d = toDate(o.dropDate);
    if (d) return istDay(d);
  }

  // 2. deliveryBy object from Flutter user app (e.g. { combined: '...', others: '...', shoes: '...' })
  if (o.deliveryBy && typeof o.deliveryBy === 'object') {
    const rawBy = o.deliveryBy.combined || o.deliveryBy.others || o.deliveryBy.shoes;
    const d = toDate(rawBy);
    if (d) return istDay(d);
  }

  // 3. dropTime / deliveryTime / dropSlot — fast-path ISO/DMY strings before toDate()
  const dt = o.dropTime || o.deliveryTime || o.dropSlot;
  if (typeof dt === 'string') {
    const trimmed = dt.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    const dtDate = toDate(dt);
    if (dtDate) return istDay(dtDate);
    const m = trimmed.match(/\b(\d{1,2})\s+([A-Za-z]{3})/);
    const created = toDate(o.createdAt) || toDate(o.orderTimestamp) || toDate(o.updatedAt);
    if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
      let year = created ? created.getFullYear() : new Date().getFullYear();
      const month = MONTHS[m[2].toLowerCase()];
      if (created && month < created.getMonth() - 6) year += 1;
      return `${year}-${String(month + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    }
  } else {
    const dtDate = toDate(dt);
    if (dtDate) return istDay(dtDate);
  }

  return '';
}

/** Rider-recorded order weight, newest field first. */
/** Assumed average weights (in kg) for bedsheets and per-piece items. Easily editable. */
export const ITEM_AVERAGE_WEIGHTS = {
  'single bedsheet': 0.47,
  'single bed sheet': 0.47,
  'double bedsheet': 0.87,
  'double bed sheet': 0.87,
  'bedsheet': 0.47,
  'duvet cover single': 0.92,
  'single duvet cover': 0.92,
  'duvet cover double': 1.5,
  'double duvet cover': 1.5,
  'duvet cover': 1.0,
  'pillow cover': 0.175,
  'pillow': 0.5,
  'bath towel': 0.72,
  'towel': 0.72,
  'hand towel': 0.15,
  'face towel': 0.1,
  'bath mat': 0.3,
  'blanket': 1.8,
  'quilt': 2.0,
  'curtain': 1.0,
  'door mat': 0.4,
  'shirt': 0.25,
  't-shirt': 0.2,
  'pant': 0.45,
  'trousers': 0.45,
  'jeans': 0.6,
  'kurta': 0.3,
  'saree': 0.45,
  'suit': 1.0,
  'blazer': 0.8,
  'coat': 0.8,
  'jacket': 0.7,
  'chef coat': 0.4,
  'apron': 0.2,
  'wiping cloth': 0.05,
  'napkin': 0.05,
  'cap': 0.1,
};

export function getEstimatedItemWeight(name) {
  if (!name) return 0;
  const n = String(name).toLowerCase().trim();
  if (ITEM_AVERAGE_WEIGHTS[n] !== undefined) return ITEM_AVERAGE_WEIGHTS[n];
  for (const [key, wt] of Object.entries(ITEM_AVERAGE_WEIGHTS)) {
    if (n.includes(key)) return wt;
  }
  return 0;
}

/** Standard order / lead types: other, whatsapp, user app, walk in, call, website */
export const LEAD_SOURCE_TYPES = [
  { id: 'all', label: 'All Leads' },
  { id: 'user_app', label: 'User App' },
  { id: 'website', label: 'Website' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'walk_in', label: 'Walk In' },
  { id: 'call', label: 'Phone Call' },
  { id: 'other', label: 'Other' },
];

export function getOrderLeadSource(order) {
  if (!order) return 'other';
  // 1. Explicit leadSource / orderSource / source field (set by Rider app or system)
  const raw = String(order.leadSource || order.orderSource || order.source || '').toLowerCase().trim();
  if (raw === 'whatsapp') return 'whatsapp';
  if (raw === 'walk in' || raw === 'walk_in' || raw === 'walkin' || raw === 'outlet' || raw === 'counter' || raw === 'store_pickup' || raw === 'self_pickup' || raw === 'store_walk_in') return 'walk_in';
  if (raw === 'call' || raw === 'phone_call' || raw === 'phone' || raw === 'phone call') return 'call';
  if (raw === 'online_missed' || raw === 'missed_online') return 'user_app';
  if (raw === 'website' || raw === 'web') return 'website';
  if (raw === 'user app' || raw === 'user_app' || raw === 'app') return 'user_app';
  if (raw === 'other') return 'other';

  // 2. Detection from order location / selectionSource
  const locSource = String(order.location?.selectionSource || '').toLowerCase();
  if (locSource === 'website' || order.selectionSource === 'website') return 'website';
  if (locSource === 'outlet' || locSource === 'walk_in') return 'walk_in';
  if (locSource === 'call' || locSource === 'phone_call') return 'call';
  if (locSource === 'whatsapp') return 'whatsapp';

  // 3. User app orders vs rider-created orders without leadSource
  if (order.riderId && !order.paymentMethod && !order.paymentData) {
    return 'other';
  }

  return 'user_app';
}

/** Rider-recorded order weight, newest field first. */
const orderWeight = (o) => num(o.riderRecordedWeightKg ?? o.clothesWeightKg ?? o.internalWeightKg ?? o.weightKg ?? o.weight);

export const DEFAULT_DELIVERY_POLICY = {
  mode: 'threshold',
  minOrderValue: 149,
  deliveryFee: 30,
  freeDeliveryAbove: 300,
  passFreeDeliveryAbove: 149,
  passDeliveryFee: 30,
  subscriberMinOrderValue: 0,
  passPlanOrderFreeDelivery: true,
};

/** Mirrors backend `delivery_policy.ts` fee resolution. */
export function resolveDeliveryFeeForOrder(order, itemSubtotal = 0, policy = null) {
  const p = { ...DEFAULT_DELIVERY_POLICY, ...(policy && typeof policy === 'object' ? policy : {}) };
  const existingFee = Math.max(num(order?.deliveryFee), num(order?.deliveryCharge));
  if (order?.isStorePickup === true || isPureStoreWalkIn(order)) {
    return { deliveryFee: 0, freeDeliveryApplied: true, reason: 'store_pickup' };
  }
  if (order?.deliveryFeeManuallyOverridden === true) {
    return { deliveryFee: existingFee, freeDeliveryApplied: existingFee <= 0, reason: 'manual_override' };
  }
  if (
    isFreeDeliveryCoupon(order) ||
    order?.passCovered === true ||
    order?.unlimitedDelivery === true ||
    order?.breakdown?.subscription
  ) {
    return { deliveryFee: 0, freeDeliveryApplied: true, reason: 'perk_or_coupon' };
  }
  if (itemSubtotal <= 0 && (order?.weightPending === true || order?.breakdown?.weightPending === true) && existingFee > 0) {
    return { deliveryFee: existingFee, freeDeliveryApplied: false, reason: 'weight_pending' };
  }
  const passActive = Boolean(order?.passApplied || order?.andesPassApplied || String(order?.passPlanId || '').trim());
  const baseFee = Math.max(0, num(p.deliveryFee) || 30);
  const freeAbove = passActive
    ? Math.max(0, num(p.passFreeDeliveryAbove) || 149)
    : Math.max(0, num(p.freeDeliveryAbove ?? p.free_delivery_threshold) || 300);
  const applicableFee = passActive ? (num(p.passDeliveryFee) > 0 ? num(p.passDeliveryFee) : baseFee) : baseFee;

  if (p.mode === 'always_free') {
    return { deliveryFee: 0, freeDeliveryApplied: true, reason: 'always_free' };
  }
  if (p.mode === 'slabs' && Array.isArray(p.slabs) && p.slabs.length > 0) {
    const sorted = [...p.slabs].sort((a, b) => num(a.minOrder) - num(b.minOrder));
    let fee = applicableFee;
    for (const s of sorted) {
      if (itemSubtotal >= num(s.minOrder)) fee = Math.max(0, num(s.fee));
    }
    return { deliveryFee: fee, freeDeliveryApplied: fee <= 0, reason: 'slabs' };
  }
  const fee = itemSubtotal >= freeAbove ? 0 : applicableFee;
  return { deliveryFee: fee, freeDeliveryApplied: fee <= 0, reason: fee <= 0 ? 'threshold_met' : 'below_threshold' };
}

/** Lines as the rider recorded them: [{ name, group, kg, qty, rate, amount, isKg }]. */
export function riderLines(order, categories) {
  const details = order.perKgDetails || {};
  const scMap = order.serviceClothesCount && typeof order.serviceClothesCount === 'object' ? order.serviceClothesCount : {};
  const ratesMap = order.serviceRates && typeof order.serviceRates === 'object' ? order.serviceRates : {};
  const costsMap = order.serviceItemCosts && typeof order.serviceItemCosts === 'object' ? order.serviceItemCosts : {};
  const sb = order.service_breakdown && typeof order.service_breakdown === 'object' ? order.service_breakdown : {};
  const bdKgItems = Array.isArray(order.breakdown?.perKg?.items) ? order.breakdown.perKg.items : [];
  const bdPcItems = Array.isArray(order.breakdown?.perPiece?.items) ? order.breakdown.perPiece.items : [];
  const findBd = (arr, disp) => arr.find((it) => cleanName(it?.name || it?.service || '').toLowerCase() === disp.toLowerCase());

  const parsed = parseServices(order.services);
  const kgCount = parsed.filter((s) => washGroup(cleanName(s.key))).length;
  const seen = new Set();

  const out = parsed.map(({ key, qty }) => {
    const name = cleanName(key);
    const norm = name.toLowerCase();
    seen.add(norm);
    const group = groupOf(key, categories);
    if (group === 'wash_fold' || group === 'wash_iron') {
      const d = details[key] || details[name] || Object.entries(details)
        .find(([k]) => washGroup(k) === group)?.[1] || {};
      const sbBucket = sb[group === 'wash_iron' ? 'wash_and_iron' : 'wash_and_fold'] || {};
      const bdIt = findBd(bdKgItems, name);
      const arrItem = Array.isArray(order.services)
        ? order.services.find((s) => s && typeof s === 'object' && cleanName(s.serviceName || s.service || s.name || '').toLowerCase() === norm)
        : null;
      const kg = num(d.weight) || num(bdIt?.weight) || num(arrItem?.weight) || (kgCount === 1
        ? (orderWeight(order) || num(sbBucket.kg ?? sbBucket.weight))
        : num(sbBucket.kg ?? sbBucket.weight));
      const rawQtyNum = num(arrItem?.pieces ?? arrItem?.quantity ?? qty);
      const rawQtyInt = Number.isInteger(rawQtyNum) && rawQtyNum > 0 ? rawQtyNum : 0;
      const clothes = num(d.count) || (kgCount === 1
        ? (num(order.clothesCount) || num(sbBucket.qty ?? sbBucket.pieces) || num(scMap[key]) || num(scMap[name]) || rawQtyInt)
        : (num(sbBucket.qty ?? sbBucket.pieces) || num(scMap[key]) || num(scMap[name]) || rawQtyInt));
      const rate = num(bdIt?.rate ?? arrItem?.rate ?? arrItem?.price ?? lookupOrderMapRateOrCost(ratesMap, key, norm));
      const amount = num(bdIt?.subtotal ?? bdIt?.amount ?? lookupOrderMapRateOrCost(costsMap, key, norm)) || (rate > 0 && kg > 0 ? Math.round(kg * rate) : 0);
      return { name, group, isKg: true, kg: round1(kg), qty: clothes, rate, amount };
    }
    const bdIt = findBd(bdPcItems, name);
    const arrItem = Array.isArray(order.services)
      ? order.services.find((s) => s && typeof s === 'object' && cleanName(s.serviceName || s.service || s.name || '').toLowerCase() === norm)
      : null;
    const rate = num(bdIt?.rate ?? arrItem?.rate ?? arrItem?.price ?? lookupOrderMapRateOrCost(ratesMap, key, norm));
    const finalQty = Math.max(
      num(bdIt?.quantity ?? bdIt?.qty ?? bdIt?.pieces),
      num(arrItem?.quantity ?? arrItem?.qty ?? arrItem?.pieces),
      num(scMap[key] ?? scMap[name]),
      num(qty),
    ) || num(qty);
    const amount = num(bdIt?.subtotal ?? bdIt?.amount ?? lookupOrderMapRateOrCost(costsMap, key, norm)) || (rate > 0 ? Math.round(finalQty * rate) : 0);
    return { name, group, isKg: false, kg: 0, qty: finalQty, rate, amount };
  });

  // Merge extraServices (e.g. Shirt/Pant added from Manager Web or Rider App)
  if (Array.isArray(order.extraServices)) {
    for (const extra of order.extraServices) {
      if (!extra || typeof extra !== 'object') continue;
      const rawName = extra.name || extra.serviceName || extra.service || '';
      const name = cleanName(rawName);
      const norm = name.toLowerCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      const group = groupOf(name, categories);
      const bdKg = findBd(bdKgItems, name);
      const bdPc = findBd(bdPcItems, name);
      const isKg = Boolean(bdKg) || String(extra.unit || '').toLowerCase() === 'kg';
      const qty = num(extra.quantity ?? extra.qty ?? extra.pieces ?? bdPc?.quantity ?? 1) || 1;
      const kg = isKg ? round1(num(extra.weight ?? extra.weightKg ?? bdKg?.weight)) : 0;
      const rate = num(extra.rate ?? extra.price ?? bdKg?.rate ?? bdPc?.rate ?? lookupOrderMapRateOrCost(ratesMap, rawName, norm));
      const amount = num(bdKg?.subtotal ?? bdKg?.amount ?? bdPc?.subtotal ?? bdPc?.amount ?? lookupOrderMapRateOrCost(costsMap, rawName, norm)) ||
        (rate > 0 ? Math.round((isKg ? kg : qty) * rate) : 0);
      out.push({ name, group, isKg, isExtra: true, kg, qty, rate, amount });
    }
  }

  // Merge any remaining billed breakdown lines missing from services / extraServices
  for (const [isKg, arr] of [[true, bdKgItems], [false, bdPcItems]]) {
    for (const bdIt of arr) {
      const name = cleanName(bdIt?.name || bdIt?.service || '');
      const norm = name.toLowerCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      const group = groupOf(name, categories);
      const qty = num(bdIt?.quantity ?? bdIt?.qty ?? bdIt?.pieces ?? (isKg ? 0 : 1));
      const kg = isKg ? round1(num(bdIt?.weight ?? bdIt?.kg)) : 0;
      const rate = num(bdIt?.rate);
      const amount = num(bdIt?.subtotal ?? bdIt?.amount) || (rate > 0 ? Math.round((isKg ? kg : qty) * rate) : 0);
      out.push({ name, group, isKg, isExtra: Boolean(bdIt?.isExtra), kg, qty, rate, amount });
    }
  }

  return out;
}

export const linesSig = (lines) => lines.map((l) => `${l.name}|${Math.round(num(l.kg) * 100) / 100}|${num(l.qty)}`).sort().join(';');

export const sumKg = (lines) => Math.round(lines.reduce((s, l) => s + num(l.kg), 0) * 100) / 100;
export const sumQty = (lines) => lines.reduce((s, l) => s + num(l.qty), 0);

export const isCancelledOrder = (o) => {
  if (!o) return false;
  const st = String(o.zoneStatus || o.status || o.rawStatus || '').trim().toLowerCase();
  if (!st || /\b(not|never|un)\s*cancel/i.test(st) || /\buncancell?ed\b/i.test(st)) return false;
  return /cancel/i.test(st);
};

export const DELIVERED_STATUSES = new Set([
  'completed',
  'delivered',
  'delivered_at_next_door',
  'archived',
]);

export const CLOSED_STATUSES = new Set([
  ...DELIVERED_STATUSES,
  'cancelled',
  'canceled',
]);

export function isOrderDelivered(status) {
  const s = String(status || '').toLowerCase().trim();
  return DELIVERED_STATUSES.has(s);
}

export function isOrderClosed(status) {
  const s = String(status || '').toLowerCase().trim();
  return CLOSED_STATUSES.has(s);
}

/**
 * Calculates how many days an active order is delayed past its scheduled date.
 * Returns 0 if already delivered/completed/cancelled or not yet overdue.
 */
const DELAYED_CLEARED_BEFORE = '2026-11-17';

export function getOrderDelay(order, referenceDay = istDay(new Date())) {
  if (!order || isOrderClosed(effectiveOrderStatus(order)) || isWalkInOrder(order)) return 0;

  const info = classifyOrderDelay(order, { referenceDay });
  if (!info.isOperationalDelay) return 0;

  const targetDay = info.category === 'pickup_delay'
    ? info.pickupDay
    : (info.dropDay || info.pickupDay);
  // Backlog cleared on 2026-11-17: orders due before this day are no longer
  // flagged as delayed. Order status is untouched.
  if (targetDay && targetDay < DELAYED_CLEARED_BEFORE) return 0;

  return Math.max(1, info.delayDays || Math.ceil((info.delayHours || 0) / 24));
}

/** Canonical in-store statuses across Manager Dashboard, Store App & Admin Portal. */
export const IN_STORE_STATUSES = new Set([
  'order picked up',
  'picked up',
  'picked_up',
  'reached store',
  'reached_store',
  'reached laundry facility',
  'reached_laundry',
  'at_store',
  'in_store',
  'store_intake',
  'tagging intake',
  'sorting pre-wash',
  'washing',
  'drying',
  'ironing',
  'folding',
  'packing',
  'processing',
]);

/** Canonical active-leg and rider resolver used across B2C, All Orders, and Riders tabs. */
export function resolveActiveLegAndRider(order) {
  if (!order || order.deleted === true || order.isDeleted === true || order.archived === true) {
    return { leg: null, riderId: '', riderName: '' };
  }
  const st = String(effectiveOrderStatus(order) || order.rawStatus || order.status || order.zoneStatus || '')
    .toLowerCase()
    .trim();
  if (!st || (!st.includes('partial') && CLOSED_STATUSES.has(st)) || isCancelledOrder(order)) {
    return { leg: null, riderId: '', riderName: '' };
  }
  if (order.isStorePickup === true || isPureStoreWalkIn(order)) {
    return { leg: null, riderId: '', riderName: '' };
  }
  const meta = getOrderPartialMeta(order);
  const isPartReady = meta.isPartReady || order.partialDeliveryReady === true;
  if (!isPartReady && IN_STORE_STATUSES.has(st)) {
    return { leg: null, riderId: '', riderName: '' };
  }
  const isDelivery =
    isPartReady ||
    st.includes('ready for delivery') ||
    st.includes('out for delivery') ||
    st.includes('delivery partner') ||
    st === 'out_for_delivery' ||
    (st.includes('partial') && (meta.isRestReady || order.readyOnRack === true || meta.isOfd));
  if (st.includes('partial') && !isDelivery) {
    return { leg: null, riderId: '', riderName: '' };
  }
  if (isDelivery) {
    const explicitDelivId = String(order.deliveryRiderId || '').trim();
    const explicitDelivName = String(order.deliveryRiderName || '').trim();
    const rawGenericId = String(order.riderId || '').trim();
    const pickupId = String(order.pickupRiderId || '').trim();
    const rawBaseSt = String(order.status || '').toLowerCase().trim();
    const isStaleReadyOrPartial =
      rawBaseSt.includes('ready for delivery') ||
      st.includes('ready for delivery') ||
      st.includes('partial');
    const isActiveOutForDeliv =
      !rawBaseSt.includes('ready for delivery') &&
      (st.includes('out for delivery') || st.includes('delivery partner'));
    // Never blame a stale pickup-only riderId for an unassigned ready/partial delivery order.
    if (
      isStaleReadyOrPartial &&
      !isActiveOutForDeliv &&
      !explicitDelivId &&
      !explicitDelivName &&
      !order.deliveryRiderAssignedAt &&
      pickupId &&
      rawGenericId === pickupId
    ) {
      return { leg: 'delivery', riderId: '', riderName: '' };
    }
    const rid = explicitDelivId || rawGenericId;
    const rname = explicitDelivName || (explicitDelivId ? '' : String(order.riderName || '').trim());
    return { leg: 'delivery', riderId: rid, riderName: rname };
  }
  const rid = String(order.riderId || order.pickupRiderId || '').trim();
  const rname = String(order.riderName || order.pickupRiderName || '').trim();
  return { leg: 'pickup', riderId: rid, riderName: rname };
}

export function resolveOrderRiderDisplay(order, ridersByKey = null) {
  const st = String(effectiveOrderStatus(order) || order?.status || order?.zoneStatus || '')
    .toLowerCase()
    .trim();
  const lookup = (id) => {
    const k = String(id || '').trim();
    if (!k || !ridersByKey) return '';
    const r = ridersByKey instanceof Map ? ridersByKey.get(k) : ridersByKey[k];
    return String(r?.name || r?.fullName || '').trim();
  };
  const pickupName = String(
    order?.pickupRiderName || lookup(order?.pickupRiderId) || ''
  ).trim();
  const deliveryName = String(
    order?.deliveryRiderName || lookup(order?.deliveryRiderId) || ''
  ).trim();
  const genericName = String(
    order?.riderName || lookup(order?.riderId) || (typeof order?.rider === 'string' ? order.rider : order?.rider?.name) || ''
  ).trim();

  if (!st.includes('partial') && (CLOSED_STATUSES.has(st) || st.includes('cancel'))) {
    const p = pickupName || genericName;
    const rawGenId = String(order?.riderId || '').trim();
    const rawDelId = String(order?.deliveryRiderId || '').trim();
    const d = deliveryName || (rawDelId ? lookup(rawDelId) : '') || (rawGenId ? (lookup(rawGenId) || genericName) : genericName);
    return {
      leg: null,
      phase: 'closed',
      riderId: rawDelId || rawGenId || '',
      name: d || p || '',
      label: [p ? `Picked: ${p}` : '', d ? `Delivered: ${d}` : ''].filter(Boolean).join(' · ') || '—',
      pickupName: p,
      deliveryName: d,
    };
  }
  const riderMeta = getOrderPartialMeta(order);
  const riderIsPartReady = riderMeta.isPartReady || order?.partialDeliveryReady === true;
  if (!riderIsPartReady && (IN_STORE_STATUSES.has(st) || (st.includes('partial') && !riderMeta.isRestReady && !order?.readyOnRack && !riderMeta.isOfd))) {
    const p = pickupName || genericName;
    return {
      leg: null,
      phase: 'in_store',
      riderId: '',
      name: p || deliveryName || '',
      label: [
        'In Store',
        p ? `Picked: ${p}` : '',
        deliveryName ? `Delivery: ${deliveryName}` : '',
      ].filter(Boolean).join(' · '),
      pickupName: p,
      deliveryName,
    };
  }
  const isDelivery =
    riderIsPartReady ||
    st.includes('ready for delivery') ||
    st.includes('out for delivery') ||
    st.includes('delivery partner') ||
    st === 'out_for_delivery' ||
    st.includes('partial');
  if (isDelivery) {
    const rawDelId = String(order?.deliveryRiderId || '').trim();
    const rawDelName = String(order?.deliveryRiderName || '').trim();
    const rawGenId = String(order?.riderId || '').trim();
    const rawPickId = String(order?.pickupRiderId || '').trim();
    const isStalePickupOnly =
      !rawDelId &&
      !rawDelName &&
      !order?.deliveryRiderAssignedAt &&
      Boolean(rawGenId) &&
      Boolean(rawPickId) &&
      rawGenId === rawPickId;
    const rid = rawDelId || (isStalePickupOnly ? '' : rawGenId);
    const nm = deliveryName || (rid && rid === rawGenId ? genericName : '') || lookup(rid);
    return {
      leg: 'delivery',
      phase: 'delivery',
      riderId: rid,
      name: nm,
      label: nm ? `Delivery: ${nm}` : 'Delivery: Unassigned',
      pickupName: pickupName || (rid !== rawPickId ? lookup(order?.pickupRiderId) : ''),
      deliveryName: nm,
    };
  }
  const rid = String(order?.riderId || order?.pickupRiderId || '').trim();
  const nm = pickupName || genericName || lookup(rid);
  return {
    leg: 'pickup',
    phase: 'pickup',
    riderId: rid,
    name: nm,
    label: nm ? `Pickup: ${nm}` : 'Pickup: Unassigned',
    pickupName: nm,
    deliveryName,
  };
}

/** Statuses that mean the rider has collected the bags (or the order is further along). */
const PICKED_STATUSES = new Set([
  ...IN_STORE_STATUSES,
  'ready for delivery', 'ready_for_delivery', 'ready for dispatch', 'ready_for_dispatch',
  'ready for pickup', 'ready_for_pickup', 'order ready', 'ready',
  'rescheduled_return', 'rescheduled return',
  'partial', 'partially delivered', 'partially_delivered',
  'qc', 'quality check', 'quality_check',
  'delivery partner on the way', 'delivery_partner_on_the_way',
  'dispatched for delivery', 'dispatched_for_delivery',
  'out for delivery', 'out_for_delivery',
  'delivered', 'delivered_at_next_door', 'completed',
]);
export const hasBeenPickedUp = (status) => {
  const s = String(status || '').toLowerCase().trim();
  const norm = s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return PICKED_STATUSES.has(s) || PICKED_STATUSES.has(norm);
};

/** Bags the rider recorded at pickup: the intake bags, else the bags on the order. */
function pickedBagCount(order) {
  const ids = (a) => (Array.isArray(a) ? a.filter(Boolean) : []);
  const intake = ids(order.receivedJuteBagIds);
  if (intake.length) return intake.length;
  const onOrder = ids(order.juteBagIds);
  if (onOrder.length) return onOrder.length;
  return Array.isArray(order.bags) ? order.bags.length : 0;
}

/** Extracts the best online payment / transaction reference ID from an order. */
export function extractPaymentId(order, verification) {
  const vPay = verification?.payment || {};
  const pd = (order && typeof order.paymentData === 'object' && order.paymentData) || {};
  const candidates = [
    vPay.paymentId,
    vPay.transactionId,
    order?.paymentId,
    order?.zohoPaymentId,
    order?.phonepeTransactionId,
    order?.phonePeTransactionId,
    order?.razorpayPaymentId,
    order?.razorpay_payment_id,
    order?.merchantTransactionId,
    order?.merchantOrderId,
    order?.transactionId,
    order?.txnId,
    order?.utr,
    order?.upiRef,
    order?.paymentRef,
    pd.paymentId,
    pd.zohoPaymentId,
    pd.phonePeTransactionId,
    pd.phonepeTransactionId,
    pd.merchantTransactionId,
    pd.merchantOrderId,
    pd.transactionId,
    pd.txnId,
    pd.utr,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

function safeSlotPart(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) {
    const d = toDate(val);
    return d ? istDay(d) : String(val);
  }
  const d = toDate(val);
  if (d) return istDay(d);
  if (typeof val === 'object') {
    if (typeof val.label === 'string' && val.label.trim()) return val.label.trim();
    if (typeof val.text === 'string' && val.text.trim()) return val.text.trim();
    if (typeof val.value === 'string' && val.value.trim()) return val.value.trim();
    if (typeof val.slot === 'string' && val.slot.trim()) return val.slot.trim();
    const start = typeof val.start === 'string' ? val.start.trim() : '';
    const end = typeof val.end === 'string' ? val.end.trim() : '';
    if (start && end) return `${start} - ${end}`;
    if (start || end) return start || end;
  }
  return '';
}

/**
 * Crash-proof formatter for an order's current pickup or delivery slot/date.
 * Safely converts Firestore Timestamps, Dates, slot objects, numbers, strings, or null/undefined
 * into a plain string so React never throws "Objects are not valid as a React child".
 */
export function formatRescheduleCurrentSlot(row, leg = 'pickup') {
  const o = row?.order || row || {};
  const isDelivery = leg === 'delivery';
  const day = isDelivery
    ? (safeSlotPart(row?.dropDay) || safeSlotPart(o.dropDate) || safeSlotPart(o.deliveryDate))
    : (safeSlotPart(row?.pickupDay) || safeSlotPart(o.pickupDate) || safeSlotPart(o.scheduledPickupDate));
  const rawSlot = isDelivery
    ? (safeSlotPart(row?.dropSlot) || safeSlotPart(o.dropSlot) || safeSlotPart(o.dropTime) || safeSlotPart(o.deliveryTime))
    : (safeSlotPart(row?.pickupSlot) || safeSlotPart(o.pickupSlot) || safeSlotPart(o.pickupTime));
  const slot = rawSlot ? (formatSlot24h(rawSlot) || rawSlot) : '';
  if (day && slot && !slot.includes(day)) return `${day} · ${slot}`;
  return slot || day || '';
}

/** Normalizes payment info from cartdetails + manager overrides */
export function getPaymentInfo(order, verification) {
  const vPay = verification?.payment;
  const pd = (order && typeof order.paymentData === 'object' && order.paymentData) || {};

  const orderPayUpdatedMs = toDate(order?.paymentUpdatedAt)?.getTime() || 0;
  const vPayUpdatedMs = toDate(vPay?.updatedAt)?.getTime() || 0;
  const preferOrderPay = orderPayUpdatedMs > 0 && (vPayUpdatedMs === 0 || orderPayUpdatedMs > vPayUpdatedMs + 2000);

  const rawStatus = String(
    (preferOrderPay ? (order?.paymentStatus || vPay?.status) : (vPay?.status || order?.paymentStatus))
    || (order?.paymentDoneOnDelivery ? 'completed' : '')
    || 'pending',
  ).toLowerCase().trim();
  const validMethod = (m) => {
    const s = String(m || '').toLowerCase().trim();
    return s && s !== 'pending' && s !== 'unpaid' && s !== 'none' ? s : '';
  };
  const rawMethod = (preferOrderPay
    ? (
      validMethod(order?.paymentMethodOnDelivery) ||
      validMethod(order?.paymentMethod) ||
      validMethod(order?.payment_method) ||
      validMethod(vPay?.method)
    )
    : (
      validMethod(vPay?.method) ||
      validMethod(order?.paymentMethodOnDelivery) ||
      validMethod(order?.paymentMethod) ||
      validMethod(order?.payment_method)
    )) || 'upi';
  const normalizedMethod = (rawMethod === 'cash' || rawMethod === 'cod' || rawMethod.includes('doorstep')) ? 'upi' : rawMethod;
  const hasVPayAmt = vPay?.amount !== undefined && vPay?.amount !== null && vPay?.amount !== '';
  const hasOrderCost = order?.totalCost !== undefined && order?.totalCost !== null && order?.totalCost !== '';
  const hasOrderTotalAmt = order?.totalAmount !== undefined && order?.totalAmount !== null && order?.totalAmount !== '';
  const bdTotal = num(order?.breakdown?.total);
  const orderAmtCandidate = hasOrderCost ? num(order.totalCost) : (hasOrderTotalAmt ? num(order.totalAmount) : 0);
  // Ignore stale vPay.amount === 0 saved before weighing when manualAmountOverride isn't set and real total exists.
  const ignoreZeroVPay = hasVPayAmt && num(vPay.amount) === 0 && order?.manualAmountOverride !== true && (orderAmtCandidate > 0 || bdTotal > 0);
  const amount = num(
    preferOrderPay && (hasOrderCost || hasOrderTotalAmt)
      ? (hasOrderCost ? order.totalCost : order.totalAmount)
      : (hasVPayAmt && !ignoreZeroVPay ? vPay.amount : (hasOrderCost ? order.totalCost : (hasOrderTotalAmt ? order.totalAmount : bdTotal))),
  );
  const walletUsed = num(order?.walletAmountUsed);
  const paymentId = extractPaymentId(order, verification);
  const rawGateway = String(order?.paymentGateway || pd.gateway || '').toLowerCase().trim();

  const hasExplicitTotal = hasVPayAmt || hasOrderCost || hasOrderTotalAmt || order?.manualAmountOverride === true;
  const partialMeta = getOrderPartialMeta(order, {
    totalOverride: hasExplicitTotal ? amount : null,
    verification,
  });
  const rawPaidFlag = rawStatus === 'paid' || rawStatus === 'completed' || rawStatus === 'success' || rawStatus === 'captured' || order?.paymentDoneOnDelivery === true;
  const isPaid = partialMeta.amountDue > 0 && partialMeta.hasExplicitSplitDue
    ? false
    : (partialMeta.isFullyPaid || rawPaidFlag);
  const status = isPaid
    ? 'paid'
    : (partialMeta.isPartPaid && partialMeta.amountPaid > 0
      ? 'part_paid'
      : (rawStatus === 'failed' ? 'failed' : 'unpaid'));

  // Identify exact gateway / payment method
  let gateway = '';
  if (rawGateway.includes('zoho') || rawMethod.includes('zoho') || /^zoho/i.test(paymentId) || order?.zohoPaymentId) {
    gateway = 'Zoho';
  } else if (rawGateway.includes('phonepe') || rawMethod.includes('phonepe') || order?.phonepeTransactionId || order?.phonePeTransactionId || /^(MT|OM|ANDES_|TXN)/i.test(paymentId)) {
    gateway = 'PhonePe';
  } else if (rawGateway.includes('razorpay') || rawMethod.includes('razorpay') || /^pay_/i.test(paymentId)) {
    gateway = 'Razorpay';
  }

  let methodLabel = 'UPI';
  if (normalizedMethod === 'wallet' || (walletUsed > 0 && amount === 0 && isPaid)) {
    methodLabel = 'Wallet';
  } else if (gateway) {
    methodLabel = walletUsed > 0 ? `Wallet + ${gateway}` : gateway;
  } else if (normalizedMethod === 'upi' || normalizedMethod.includes('qr')) {
    methodLabel = walletUsed > 0 ? 'Wallet + UPI' : 'UPI';
  } else if (normalizedMethod.includes('online')) {
    methodLabel = walletUsed > 0 ? 'Wallet + Online' : 'Online';
  } else if (normalizedMethod.includes('card')) {
    methodLabel = walletUsed > 0 ? 'Wallet + Card' : 'Card';
  } else if (normalizedMethod.includes('wallet')) {
    methodLabel = 'Wallet';
  } else {
    methodLabel = walletUsed > 0 ? 'Wallet + UPI' : 'UPI';
  }

  return {
    status, // 'paid' | 'unpaid' | 'failed'
    rawStatus,
    method: normalizedMethod,
    methodLabel,
    gateway,
    paymentId,
    walletUsed,
    amount,
    amountPaid: partialMeta.amountPaid,
    amountDue: partialMeta.amountDue,
    isPartPaid: partialMeta.isPartPaid,
    hasExplicitSplitDue: partialMeta.hasExplicitSplitDue,
    moneySplitLabel: partialMeta.moneySplitLabel,
    partialBill: partialMeta.partialBill,
    partialDeliveries: partialMeta.trips,
    isPaid,
    notes: vPay?.notes || '',
    updatedAt: vPay?.updatedAt || order?.paymentUpdatedAt || order?.paymentRecordedAt || null,
    updatedBy: vPay?.updatedBy || order?.paymentUpdatedBy || order?.paymentRecordedBy || null,
  };
}

/**
 * Joins a rider order with its manager verification doc.
 * status: pending | verified | changed (rider edited after verify) | cancelled
 */
export function buildB2cRow(order, verification, categories, referenceDay = istDay(new Date())) {
  const rider = riderLines(order, categories);
  const v = verification || {};
  const sig = linesSig(rider);
  const cancelled = isCancelledOrder(order);
  const effStatus = effectiveOrderStatus(order);
  let status = v.status || (cancelled ? 'cancelled' : 'pending');
  if (status === 'verified' && v.riderSig && v.riderSig !== sig) status = 'changed';
  const lines = Array.isArray(v.lines) && status !== 'changed' ? v.lines : rider;
  const leadSource = getOrderLeadSource(order);
  const pickup = pickupDay(order);
  const drop = getDropDay(order);
  const isDelivered = isOrderDelivered(effStatus);
  const delayedDays = (isOrderClosed(effStatus) || isWalkInOrder(order))
    ? 0
    : getOrderDelay(order, referenceDay);
  const isDelayed = delayedDays > 0;
  const partialMeta = getOrderPartialMeta(order, { verification: v });
  const payment = getPaymentInfo(order, verification);
  const riderInfo = resolveOrderRiderDisplay(order);
  const pickupRider = safeString(riderInfo.pickupName || riderInfo.name || null);
  const deliveryRider = safeString(riderInfo.deliveryName || null);
  const riderName = safeString(riderInfo.name || riderInfo.pickupName || riderInfo.deliveryName || null);
  const riderPhone = safeString(
    order.riderPhone ||
    order.pickupRiderPhone ||
    order.deliveryRiderPhone ||
    order.riderMobile ||
    (typeof order.rider === 'object' ? order.rider?.phone || order.rider?.mobile : null) ||
    null
  );

  // Pickup -> store receipt: what the rider collected against what the store counted.
  const pickedUp = !cancelled && hasBeenPickedUp(effStatus || order.status);
  const pickedBags = pickedUp ? pickedBagCount(order) : 0;
  const receipt = v.storeReceipt && Number.isFinite(Number(v.storeReceipt.bags)) ? v.storeReceipt : null;
  const bagDiff = receipt && pickedBags > 0 ? Number(receipt.bags) - pickedBags : 0;
  const receiptState = !pickedUp ? 'none' : !receipt ? 'pending' : bagDiff < 0 ? 'short' : bagDiff > 0 ? 'extra' : 'ok';

  const pickupSlot = formatSlot24h(safeString(order.pickupSlot) || (typeof order.pickupTime === 'string' ? order.pickupTime.trim() : '')) || null;
  const dropSlot = formatSlot24h(safeString(order.dropSlot) || (typeof order.dropTime === 'string' ? order.dropTime.trim() : (typeof order.deliveryTime === 'string' ? order.deliveryTime.trim() : ''))) || null;

  const kgTotal = sumKg(lines);
  const clothesTotal = sumQty(lines);
  const rowAddress = safeString(
    order.address
    || order.location?.userEnteredAddress
    || order.location?.address
    || order.formattedAddress
    || order.pickupAddress
    || order.customerAddress
    || (typeof order.deliveryAddress === 'string' ? order.deliveryAddress : order.deliveryAddress?.address)
    || ''
  );
  const serviceBreakdown = lines.length > 0
    ? buildCompactServiceBreakdown(
      buildOrderServiceBreakdownFromLines(
        lines.map((l) => ({ ...l, label: l.name })),
        { totalPieces: clothesTotal, weightKg: kgTotal },
      ),
    )
    : buildCompactServiceBreakdown(order.service_breakdown || verification?.service_breakdown || {});

  const weightPending =
    !isDelivered &&
    !cancelled &&
    kgTotal <= 0 &&
    (order?.breakdown?.weightPending === true ||
      (lines.some((l) => l.group === 'wash_fold' || l.group === 'wash_iron') &&
        num(order?.breakdown?.perKg?.subtotal) <= 0 &&
        num(order?.breakdown?.perPiece?.subtotal) <= 0));
  const delFee = num(order?.deliveryFee);
  const walletAmt = num(order?.walletAmountUsed);
  const feeOnlyParts = [
    delFee > 0 ? `₹${delFee} delivery` : '',
    walletAmt > 0 ? `−₹${walletAmt} wallet` : '',
  ].filter(Boolean);
  const feeOnlyExplanation = weightPending
    ? (feeOnlyParts.length > 0
      ? `Weight pending (0.0 kg) · Showing fees only (${feeOnlyParts.join(' ')}); laundry cost updates once weighed.`
      : 'Weight pending (0.0 kg) · Laundry cost updates once weighed.')
    : '';

  return {
    id: order.id,
    order,
    globalOrderNumber: order.globalOrderNumber || null,
    leadSource,
    pickupDay: pickup,
    dropDay: drop,
    pickupSlot,
    dropSlot,
    pickupRider,
    deliveryRider,
    riderDisplay: riderInfo,
    riderName,
    riderPhone,
    createdAt: order.createdAt || null,
    delayedDays,
    isDelayed,
    // Set by a manager with the Delayed button: the new delivery date.
    managerDelay: v.managerDelay?.deliveryDate ? v.managerDelay : null,
    isDelivered,
    pickedUp,
    pickedBags,
    receipt,
    bagDiff,
    receiptState,
    payment,
    partialMeta,
    isPartReady: partialMeta.isPartReady,
    isPartDelivered: partialMeta.isPartDelivered,
    hadPartialDeliveries: partialMeta.hadPartialDeliveries,
    isPartPaid: partialMeta.isPartPaid,
    amountPaid: partialMeta.amountPaid,
    amountDue: partialMeta.amountDue,
    customer: String(order.customerName || order.userName || order.name || 'Customer').trim(),
    phone: String(order.userMobile || order.customerNumber || order.phoneNumber || ''),
    address: rowAddress,
    orderStatus: String(effStatus || order.status || ''),
    effectiveOrderStatus: String(effStatus || ''),
    weightPending,
    feeOnlyExplanation,
    rider,
    riderSig: sig,
    lines,
    corrected: Array.isArray(v.lines) && linesSig(v.lines) !== sig,
    status,
    verification: verification || null,
    locked: !!v.adminLockedAt,
    kg: kgTotal,
    clothes: clothesTotal,
    serviceBreakdown,
    rewash: rewashInfo(order),
    // Booked services the rider removed because they weren't handed over.
    removedServices: Array.isArray(order.removedServices)
      ? [...new Set(order.removedServices.map((r) => safeString(r?.name)).filter(Boolean))]
      : [],
  };
}

const REWASH_REASONS = { stain: 'Stain not removed', smell: 'Bad smell', damp: 'Still damp', other: 'Other' };

/**
 * Rewash: a free redo of a delivered order, created by the rider app
 * (createRewash). Null for ordinary orders. `requestedFor` marks an order
 * that has been rewashed.
 */
export function rewashInfo(order) {
  if (order.isRewash === true) {
    return {
      isRewash: true,
      parent: order.parentOrderNumber ?? order.parentOrderId ?? null,
      reason: REWASH_REASONS[order.rewashReason] || order.rewashReason || null,
      garments: order.rewashGarmentCount ?? null,
      note: safeString(order.rewashNote),
      photos: Array.isArray(order.rewashPhotoUrls) ? order.rewashPhotoUrls : [],
    };
  }
  if (order.rewashOrderId) return { isRewash: false, requestedFor: order.rewashOrderId };
  return null;
}

/**
 * Calculates updated B2C price when weights or quantities are edited.
 * Uses order breakdown rates, order.services rates, order.ratePerKg, or prices catalog.
 */
/**
 * Free promo-campaign units per line (kg for kg lines), from the share the
 * server writes on the order (`order.campaign`, customer repo
 * function/campaign.ts). Those units are ₹0, as on the server bill.
 */
function campaignFreeUnits(order) {
  const free = new Map();
  const c = order?.campaign;
  if (!c || c.state === 'released' || !Array.isArray(c.lines)) return free;
  for (const l of c.lines) {
    const qty = num(l?.freeQty);
    if (qty <= 0 || !l.cartKey) continue;
    const key = cleanName(l.cartKey).toLowerCase();
    free.set(key, (free.get(key) || 0) + (l.baseUnit === 'g' ? qty / 1000 : qty));
  }
  return free;
}

// ── Subscription cover ──────────────────────────────────────────────────────
// Same rules as the server bill (rider functions, subscription_cover.ts): the
// plan pays for its kg service and its piece services, up to what was left for
// this order; Instant / Premium lines and other services cost the normal price.
// The server's bill (breakdown.subscription) says what this order may use:
// what it covered plus what is left after it.
const SUB_PIECE_KEYS = ['iron', 'dry_cleaning', 'shoe_cleaning'];
const subBase = (name) => String(name || '').toLowerCase()
  .replace(/_(regular)$/i, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/_/g, ' ')
  .replace(/\s+and\s+/g, ' & ').replace(/\s+/g, ' ').trim();
const subExpress = (name) => /_(instant|premium)$/i.test(String(name || '').trim());
function subKgKey(name) {
  if (subExpress(name)) return null;
  const n = subBase(name);
  if (n === 'wash & iron' || n === 'wash iron' || n === 'wash & steam iron' || n === 'wash steam iron') return 'wash_iron';
  if (n === 'wash & fold' || n === 'wash fold') return 'wash_fold';
  return null;
}
function subPieceKey(name, category) {
  if (subExpress(name) || subKgKey(name)) return null;
  const cat = String(category || '').trim().toLowerCase();
  if (cat === 'dry cleaning' || cat === 'dry_cleaning' || cat === 'drycleaning') return 'dry_cleaning';
  if (cat === 'shoes' || cat === 'footwear') return 'shoe_cleaning';
  return /\biron(ing)?\b|\bpress(ing)?\b/.test(subBase(name)) ? 'iron' : null;
}

/** ₹ the subscription covers on these (edited) lines; 0 for other orders. */
export function subscriptionCoverDiscount(order, items, pricesCatalog = {}) {
  const sub = order?.breakdown?.subscription;
  if (!sub || typeof sub !== 'object') return 0;
  const itemsTotal = items.reduce((s, it) => s + (Number(it.amount) || 0), 0);
  // Cover recorded under an earlier subscription: keep it, capped at the bill.
  if (!sub.kgService && sub.kgLeft == null) return Math.min(num(sub.discount), itemsTotal);

  let kgLeft = num(sub.coveredKg) + num(sub.kgLeft);
  const piecesLeft = {};
  for (const k of SUB_PIECE_KEYS) {
    piecesLeft[k] = num(sub.coveredPieces?.[k]) + num(sub.piecesLeft?.[k]);
  }
  let discount = 0;
  for (const it of items) {
    const amount = Number(it.amount) || 0;
    if (amount <= 0) continue;
    if (it.isKg) {
      const weight = Number(it.weight) || 0;
      if (kgLeft <= 0 || weight <= 0 || sub.kind === 'piece' || subKgKey(it.name) !== (sub.kgService || 'wash_iron')) continue;
      const covered = Math.min(kgLeft, weight);
      kgLeft -= covered;
      discount += Math.min(amount, (amount / weight) * covered);
    } else {
      const pDoc = pricesCatalog[cleanName(it.name).toLowerCase()] || pricesCatalog[String(it.name).toLowerCase()];
      const key = subPieceKey(it.name, pDoc?.category);
      const qty = Math.floor(Number(it.qty) || 0);
      if (!key || !(piecesLeft[key] > 0) || qty <= 0) continue;
      const covered = Math.min(piecesLeft[key], qty);
      piecesLeft[key] -= covered;
      discount += Math.min(amount, (amount / qty) * covered);
    }
  }
  return Math.round(discount);
}

export function isFreeDeliveryCoupon(order) {
  if (!order || typeof order !== 'object') return false;
  const deliveryCharge = Math.max(num(order.deliveryFee), num(order.deliveryCharge));
  if (deliveryCharge > 0) return false;
  const couponMeta = order.breakdown?.coupon && typeof order.breakdown.coupon === 'object' ? order.breakdown.coupon : {};
  const couponType = String(order.couponType ?? couponMeta.type ?? '').toLowerCase().trim();
  const couponCode = String(order.couponCode ?? couponMeta.code ?? '').trim();
  return (
    order.freeDeliveryApplied === true ||
    couponType === 'free_delivery' ||
    couponType === 'freedelivery' ||
    /^free[_\s-]*del/i.test(couponCode)
  );
}

function lookupOrderMapRateOrCost(rawMap, rawKey, cleanLowerKey) {
  if (!rawMap || typeof rawMap !== 'object') return 0;
  if (rawKey && Object.prototype.hasOwnProperty.call(rawMap, rawKey)) {
    const v = num(rawMap[rawKey]);
    if (v > 0) return v;
  }
  const rawLower = String(rawKey || '').toLowerCase();
  for (const [k, v] of Object.entries(rawMap)) {
    if (k.toLowerCase() === rawLower || cleanName(k).toLowerCase() === cleanLowerKey) {
      const n = num(v);
      if (n > 0) return n;
    }
  }
  return 0;
}

function lookupOrderOriginalQty(order, rawKey, cleanLowerKey) {
  const services = order?.services;
  if (services && typeof services === 'object' && !Array.isArray(services)) {
    const rawLower = String(rawKey || '').toLowerCase();
    for (const [k, v] of Object.entries(services)) {
      if (k === rawKey || k.toLowerCase() === rawLower || cleanName(k).toLowerCase() === cleanLowerKey) {
        const q = num(v);
        if (q > 0) return q;
      }
    }
  } else if (Array.isArray(services)) {
    for (const s of services) {
      if (!s || typeof s !== 'object') continue;
      const nm = String(s.service ?? s.serviceName ?? s.name ?? '');
      if (nm === rawKey || cleanName(nm).toLowerCase() === cleanLowerKey) {
        const q = num(s.quantity ?? s.qty ?? s.pieces);
        if (q > 0) return q;
      }
    }
  }
  return 0;
}

export function calculateB2cPrice(order, lines, pricesCatalog = {}, deliveryPolicy = null) {
  if (!order) return { subtotal: 0, total: 0, perKgRate: 79, items: [], perKgItems: [], perPieceItems: [] };
  const campaignFree = campaignFreeUnits(order);
  const takeFree = (name, units) => {
    const key = cleanName(name).toLowerCase();
    const n = Math.max(0, Math.min(campaignFree.get(key) || 0, units));
    if (n > 0) campaignFree.set(key, campaignFree.get(key) - n);
    return n;
  };
  let campaignDiscount = 0;

  // 1. Determine rate per kg for wash lines
  let perKgRate = num(order.ratePerKg);
  if (!perKgRate && order.breakdown?.perKg?.items?.length) {
    perKgRate = num(order.breakdown.perKg.items[0]?.rate);
  }
  if (!perKgRate && Array.isArray(order.services)) {
    for (const s of order.services) {
      if (typeof s === 'object' && s) {
        const r = num(s.pricePerKg ?? s.rate ?? s.price);
        const name = String(s.service ?? s.serviceName ?? s.name ?? '').toLowerCase();
        const unit = String(s.unit ?? s.unitName ?? '').toLowerCase();
        if (r > 0 && (unit.includes('kg') || name.includes('wash'))) {
          perKgRate = r;
          break;
        }
      }
    }
  }
  if (!perKgRate && order.serviceRates) {
    perKgRate = lookupOrderMapRateOrCost(order.serviceRates, 'Wash & Fold', 'wash & fold');
  }
  if (!perKgRate) {
    const wf = pricesCatalog['wash & fold'] || pricesCatalog['wash and fold'] || pricesCatalog['wash_fold'];
    if (wf) perKgRate = num(wf.pricePerKg ?? wf.rate ?? wf.price);
  }
  if (!perKgRate) perKgRate = 79; // standard default rate

  let perKgSubtotal = 0;
  let perPieceSubtotal = 0;
  const items = [];
  const perKgItems = [];
  const perPieceItems = [];

  const billedByKg = new Set(
    (order.breakdown?.perKg?.items || []).map((it) => cleanName(it.name).toLowerCase())
  );
  const serviceUnitsMap = order.serviceUnits && typeof order.serviceUnits === 'object' ? order.serviceUnits : {};

  for (const l of lines) {
    const rawKey = String(l.rawKey || l.name || '');
    const displayName = cleanName(l.name || rawKey);
    const lineKey = displayName.toLowerCase();
    const mappedUnit = String(l.unit || serviceUnitsMap[rawKey] || serviceUnitsMap[l.name] || '').toLowerCase().trim();
    const isExplicitPiece = mappedUnit === 'piece' || mappedUnit === 'pc' || mappedUnit === 'pair';
    const isKg = !isExplicitPiece && (
      mappedUnit === 'kg' ||
      l.isKg === true ||
      l.group === 'wash_fold' ||
      l.group === 'wash_iron' ||
      billedByKg.has(lineKey)
    );
    if (isKg) {
      const wt = round1(l.kg);
      let rate = num(l.rate) > 0 ? num(l.rate) : 0;
      const bItem = order.breakdown?.perKg?.items?.find((it) => cleanName(it.name).toLowerCase() === lineKey);
      if (!rate && bItem && num(bItem.rate) > 0) rate = num(bItem.rate);
      if (!rate && order.serviceRates) rate = lookupOrderMapRateOrCost(order.serviceRates, rawKey, lineKey);
      if (!rate && order.serviceItemCosts) {
        const existingCost = lookupOrderMapRateOrCost(order.serviceItemCosts, rawKey, lineKey);
        const origWt = num(order.clothesWeightKg ?? order.weight);
        if (existingCost > 0 && origWt > 0 && lines.filter((x) => x?.isKg || x?.group === 'wash_fold' || x?.group === 'wash_iron').length <= 1) {
          rate = Math.round(existingCost / origWt);
        }
      }
      if (!rate) {
        const pDoc = pricesCatalog[lineKey] || pricesCatalog[String(l.name).toLowerCase()];
        if (num(pDoc?.pricePerKg ?? pDoc?.rate ?? pDoc?.price) > 0) rate = num(pDoc.pricePerKg ?? pDoc.rate ?? pDoc.price);
      }
      if (!rate) {
        const topSvcLower = String(order.service || '').toLowerCase();
        const topIsIron = topSvcLower.includes('wash') && topSvcLower.includes('iron');
        rate = l.group === 'wash_iron' ? 89 : (l.group === 'wash_fold' && topIsIron ? 59 : perKgRate);
      }
      const freeKg = takeFree(displayName, wt);
      const lineAmt = Math.round((wt - freeKg) * rate);
      campaignDiscount += Math.round(freeKg * rate);
      perKgSubtotal += lineAmt;
      items.push({ name: displayName, rawKey, group: l.group, isKg: true, rate, weight: wt, qty: num(l.qty), amount: lineAmt, ...(freeKg > 0 ? { campaignQuantity: freeKg } : {}) });
      perKgItems.push({ name: displayName, rate, weight: wt, subtotal: lineAmt, amount: lineAmt });
    } else {
      const qty = num(l.qty);
      let pieceRate = num(l.rate) > 0 ? num(l.rate) : 0;
      const bItem = order.breakdown?.perPiece?.items?.find((it) => cleanName(it.name).toLowerCase() === lineKey);
      if (!pieceRate && bItem && num(bItem.rate) > 0) pieceRate = num(bItem.rate);
      if (!pieceRate && order.serviceRates) pieceRate = lookupOrderMapRateOrCost(order.serviceRates, rawKey, lineKey);
      if (!pieceRate && order.serviceItemCosts) {
        const existingCost = lookupOrderMapRateOrCost(order.serviceItemCosts, rawKey, lineKey);
        if (existingCost > 0) {
          const origQty = lookupOrderOriginalQty(order, rawKey, lineKey);
          pieceRate = Math.round(existingCost / (origQty > 0 ? origQty : (qty > 0 ? qty : 1)));
        }
      }
      if (!pieceRate && Array.isArray(order.services)) {
        const s = order.services.find((it) => typeof it === 'object' && it && cleanName(it.service ?? it.serviceName ?? it.name).toLowerCase() === lineKey);
        if (s) pieceRate = num(s.price ?? s.rate);
      }
      if (!pieceRate) {
        const pDoc = pricesCatalog[lineKey] || pricesCatalog[String(l.name).toLowerCase()];
        if (pDoc) pieceRate = num(pDoc.price ?? pDoc.rate ?? pDoc.pricePerPiece);
      }
      const freeQty = takeFree(displayName, qty);
      const lineAmt = Math.round((qty - freeQty) * pieceRate);
      campaignDiscount += Math.round(freeQty * pieceRate);
      perPieceSubtotal += lineAmt;
      items.push({ name: displayName, rawKey, group: l.group, isKg: false, rate: pieceRate, qty, amount: lineAmt, ...(freeQty > 0 ? { campaignQuantity: freeQty } : {}) });
      perPieceItems.push({ name: displayName, rate: pieceRate, quantity: qty, subtotal: lineAmt, amount: lineAmt });
    }
  }

  const subtotal = perKgSubtotal + perPieceSubtotal;
  const delRes = resolveDeliveryFeeForOrder(order, subtotal, deliveryPolicy);
  const deliveryCharge = delRes.deliveryFee;
  const convenienceFee = num(order.convenienceFee);
  const riderTip = num(order.riderTip);
  const passSteamDiscount = num(order.passSteamIroningDiscount);
  const couponDiscount = num(order.couponDiscount ?? order.coupon_discount);
  const effectiveCouponDiscount = isFreeDeliveryCoupon(order) ? 0 : couponDiscount;
  const promotionDiscount = num(order.promotionDiscount ?? order.promoDiscount);
  const walletAmountUsed = num(order.walletAmountUsed);
  const subscriptionDiscount = subscriptionCoverDiscount(order, items, pricesCatalog);

  const total = Math.max(
    0,
    Math.round(
      subtotal + deliveryCharge + convenienceFee + riderTip -
      passSteamDiscount - effectiveCouponDiscount - promotionDiscount - walletAmountUsed - subscriptionDiscount
    ),
  );

  return {
    subtotal,
    total,
    perKgRate: perKgItems.length > 0 ? (num(perKgItems[0]?.rate) || perKgRate) : 0,
    perKgSubtotal,
    perPieceSubtotal,
    deliveryFee: deliveryCharge,
    deliveryCharge,
    freeDeliveryApplied: deliveryCharge <= 0,
    convenienceFee,
    riderTip,
    passSteamDiscount,
    couponDiscountApplied: effectiveCouponDiscount,
    promotionDiscount,
    walletAmountUsed,
    discounts: effectiveCouponDiscount + promotionDiscount + walletAmountUsed + passSteamDiscount,
    subscriptionDiscount,
    campaignDiscount,
    campaignLabel: campaignDiscount > 0 ? (order.campaign?.campaignName || 'Offer') : null,
    items,
    perKgItems,
    perPieceItems,
  };
}

export const HOSTEL_99_MONTHLY_REVENUE = 28000;

export const ONE8_RATE_MAP = {
  'Yellow Wiping Cloth': 9,
  'White Wiping Cloth': 9,
  'Wiping Cloth': 9,
  'White Chef Coat': 13,
  'Black Chef Coat': 13,
  'Chef Coat': 13,
  'Beanie Chef Cap': 5,
  'Cap': 5,
  'T-Shirt': 13,
  'Pant': 13,
  'Apron': 9,
  'Napkin': 6,
  'Blazer': 200,
};

export const ONE8_ITEM_WEIGHTS = {
  'Yellow Wiping Cloth': 0.11,
  'White Wiping Cloth': 0.135,
  'Wiping Cloth': 0.11,
  'White Chef Coat': 0.32,
  'Black Chef Coat': 0.5,
  'Chef Coat': 0.32,
  'Beanie Chef Cap': 0.05,
  'Cap': 0.05,
  'T-Shirt': 0.2,
  'Pant': 0.4,
  'Apron': 0.15,
  'Napkin': 0.05,
  'Blazer': 0.8,
};

export const ZOLO_RATE_MAP = {
  'Towel': 12,
  'Bath towel': 12,
  'Bath Towel': 12,
  'Single Bedsheet': 13,
  'Single Bed Sheet': 13,
  'Double Bedsheet': 15,
  'Double Bed Sheet': 15,
  'Pillow Cover': 10,
  'Single Duvet Cover': 30,
  'Double Duvet Cover': 35,
  'King Duvet Cover': 35,
  'Duvet Cover': 35,
  'Blanket': 110,
  'Curtain': 75,
  'Door mat': 49,
};

export const ITEM_RATE_MAP = {
  'Single Bedsheet': 30,
  'Double Bedsheet': 45,
  'Duvet Cover': 30,
  'Pillow Cover': 10,
  'Bath towel': 20,
  'Blanket': 110,
  'Curtain': 75,
  'Door mat': 49,
  ...ONE8_RATE_MAP,
  ...ZOLO_RATE_MAP,
};

export const LINEN_ITEM_WEIGHTS = {
  'Single Bedsheet': 0.47,
  'Single Bed Sheet': 0.47,
  'Double Bedsheet': 0.87,
  'Double Bed Sheet': 0.87,
  'Single Duvet Cover': 0.92,
  'Duvet Cover Single': 0.92,
  'Double Duvet Cover': 1.5,
  'Duvet Cover Double': 1.5,
  'King Duvet Cover': 1.5,
  'Duvet Cover': 1.5,
  'Pillow Cover': 0.175,
  'Towel': 0.72,
  'Bath towel': 0.72,
  'Bath Towel': 0.72,
};

export function calculateBatchWeight(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  let totalWeight = 0;
  for (const it of items) {
    const qty = num(it.qty ?? it.quantity);
    if (qty <= 0) continue;
    const rawName = String(it.name || '').trim();
    const nameLower = rawName.toLowerCase();
    let unitWeight = 0;

    if (ONE8_ITEM_WEIGHTS[rawName] !== undefined) {
      unitWeight = ONE8_ITEM_WEIGHTS[rawName];
    } else if (LINEN_ITEM_WEIGHTS[rawName] !== undefined) {
      unitWeight = LINEN_ITEM_WEIGHTS[rawName];
    } else if (nameLower.includes('yellow') && (nameLower.includes('wiping') || nameLower.includes('cloth'))) {
      unitWeight = 0.11;
    } else if (nameLower.includes('white') && (nameLower.includes('wiping') || nameLower.includes('cloth'))) {
      unitWeight = 0.135;
    } else if (nameLower.includes('wiping') || (nameLower.includes('cloth') && !nameLower.includes('table'))) {
      unitWeight = 0.11;
    } else if (nameLower.includes('white') && nameLower.includes('chef')) {
      unitWeight = 0.32;
    } else if (nameLower.includes('black') && nameLower.includes('chef')) {
      unitWeight = 0.5;
    } else if (nameLower.includes('chef') || nameLower.includes('coat')) {
      unitWeight = 0.32;
    } else if (nameLower.includes('beanie') || nameLower.includes('cap')) {
      unitWeight = 0.05;
    } else if (nameLower.includes('apron')) {
      unitWeight = 0.15;
    } else if (nameLower.includes('napkin')) {
      unitWeight = 0.05;
    } else if (nameLower.includes('pant') || nameLower.includes('trouser')) {
      unitWeight = 0.4;
    } else if (nameLower.includes('t-shirt') || nameLower.includes('tshirt')) {
      unitWeight = 0.2;
    } else if (nameLower.includes('blazer')) {
      unitWeight = 0.8;
    } else if (nameLower.includes('pillow')) {
      unitWeight = 0.175;
    } else if (nameLower.includes('towel')) {
      unitWeight = 0.72;
    } else if (nameLower.includes('single duvet') || nameLower.includes('duvet cover single')) {
      unitWeight = 0.92;
    } else if (nameLower.includes('double duvet') || nameLower.includes('king duvet') || nameLower.includes('duvet cover')) {
      unitWeight = 1.5;
    } else if (nameLower.includes('single bedsheet') || nameLower.includes('single bed sheet')) {
      unitWeight = 0.47;
    } else if (nameLower.includes('double bedsheet') || nameLower.includes('double bed sheet')) {
      unitWeight = 0.87;
    }

    totalWeight += qty * unitWeight;
  }
  return round1(totalWeight);
}

export function isHostel99Client(clientName) {
  const c = String(clientName || '').trim().toLowerCase();
  return c.includes('hostel 99') || c.includes('hostel99') || /^99(?:\s*(?:hostel|pg|residenc\w*|stays?|coliv\w*|homes?))?$/i.test(c);
}

export function isAalayClient(clientName) {
  const c = String(clientName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return c.includes('meera') && c.includes('karve');
}

/**
 * Aaalay (Meera Hostel Karve Nagar) follows a 25th-of-previous-month to 24th-of-selected-month
 * billing cycle — ONLY when viewing "This month" (capped at today if before the 24th)
 * or a full calendar month (1st to last day of that month, e.g. Last month or 1 Sep – 30 Sep).
 * Partial custom ranges (e.g. 1 Sep – 28 Sep) return null and use normal billing.
 */
export function getAalayCycleRange(range) {
  if (!range?.from || !range?.to) return null;
  if (!range.from.endsWith('-01') || range.from === range.to) return null;
  if (range.from.slice(0, 7) !== range.to.slice(0, 7)) return null;

  const [y, m] = range.from.split('-').map(Number);
  if (!y || !m) return null;

  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const lastDayOfSelectedMonth = fmt(new Date(y, m, 0));
  const today = istDay(new Date());
  const isFullMonth = range.to === lastDayOfSelectedMonth;
  const isThisMonth = range.to === today && range.from === `${today.slice(0, 8)}01`;

  if (!isFullMonth && !isThisMonth) return null;

  const cycleStart = fmt(new Date(y, m - 2, 25));
  const cycle24th = fmt(new Date(y, m - 1, 24));
  const cycleEnd = isThisMonth && today < cycle24th ? today : cycle24th;

  return { from: cycleStart, to: cycleEnd };
}

export function getDaysInMonth(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  }
  const dStr = dateStr.split('T')[0];
  const parts = dStr.split(/[-/]/);
  if (parts.length >= 2) {
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    if (!isNaN(year) && !isNaN(month) && month >= 1 && month <= 12) {
      return new Date(year, month, 0).getDate();
    }
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
}

export function hasManualB2bAmount(entry) {
  return (
    entry?.manualAmount !== undefined &&
    entry?.manualAmount !== null &&
    entry?.manualAmount !== '' &&
    Number.isFinite(Number(entry.manualAmount)) &&
    Number(entry.manualAmount) >= 0
  );
}

export function calculateB2bBatchRevenue(entry, countOnDate = 1, { ignoreManual = false } = {}) {
  if (!ignoreManual && hasManualB2bAmount(entry)) {
    return Math.round(Number(entry.manualAmount) * 100) / 100;
  }

  const clientLower = String(entry.client || '').toLowerCase();

  // Hostel 99 orders have a combined fixed monthly revenue of ₹28,000 across all properties.
  // For each order daily, divide 28,000 by (number of days in month * count of batches on that day).
  if (isHostel99Client(clientLower)) {
    const daysInMonth = getDaysInMonth(entry.date);
    const dailyTotal = HOSTEL_99_MONTHLY_REVENUE / daysInMonth;
    const safeCount = Math.max(1, countOnDate || 1);
    return parseFloat((dailyTotal / safeCount).toFixed(2));
  }

  const isOne8 = clientLower.includes('one 8') || clientLower.includes('one8');
  const isZolo = clientLower.includes('zolo');

  let total = 0;
  let hasItemRevenue = false;

  const items = entry.items || entry.itemsList;
  if (Array.isArray(items) && items.length > 0) {
    items.forEach((it) => {
      const qty = Number(it.qty ?? it.quantity) || 0;
      if (qty <= 0) return;
      const nameLower = String(it.name || '').trim().toLowerCase();
      let rate = 0;
      if (isOne8) {
        rate = ONE8_RATE_MAP[it.name] ||
          (nameLower.includes('wiping') ? 9 :
           nameLower.includes('chef') ? 13 :
           nameLower.includes('t-shirt') || nameLower.includes('tshirt') ? 13 :
           nameLower.includes('pant') || nameLower.includes('trouser') ? 13 :
           nameLower.includes('apron') ? 9 :
           nameLower.includes('napkin') ? 6 :
           nameLower.includes('blazer') ? 200 :
           nameLower.includes('cap') ? 5 : 0);
      } else if (isZolo) {
        rate = ZOLO_RATE_MAP[it.name] ||
          (nameLower.includes('pillow') ? 10 :
           nameLower.includes('towel') ? 12 :
           nameLower.includes('single bedsheet') || nameLower.includes('single bed sheet') ? 13 :
           nameLower.includes('double bedsheet') || nameLower.includes('double bed sheet') ? 15 :
           nameLower.includes('single duvet') ? 30 :
           nameLower.includes('double duvet') || nameLower.includes('king duvet') ? 35 :
           (ITEM_RATE_MAP[it.name] || 0));
      } else {
        rate = ITEM_RATE_MAP[it.name] ||
          (nameLower.includes('bedsheet') ? 30 :
           nameLower.includes('towel') ? 20 :
           nameLower.includes('blanket') ? 110 :
           nameLower.includes('cover') ? 25 : 15);
      }

      if (rate > 0) {
        total += qty * rate;
        hasItemRevenue = true;
      }
    });
  }

  if (!hasItemRevenue && Number(entry.calculatedRevenue) > 0) {
    return Number(entry.calculatedRevenue);
  }

  const weight = Number(entry.kg ?? entry.weight) || 0;
  if (!hasItemRevenue && weight > 0) {
    const kgRate = 35;
    total = weight * kgRate;
  }

  return Math.round(total);
}

/** True when an order is covered under the internal Employee Benefit perk (distinct from paid customer plans). */
export function isEmployeeBenefitOrder(rowOrOrder) {
  const o = rowOrOrder?.order || rowOrOrder || {};
  const pid = String(
    o.subscriptionCover?.planId
    || o.breakdown?.subscription?.planId
    || o.subscriptionPlanId
    || o.planId
    || '',
  ).trim().toLowerCase();
  const label = String(
    o.subscriptionCover?.label
    || o.breakdown?.subscription?.label
    || o.subscriptionPlanLabel
    || o.planLabel
    || '',
  ).trim();
  return Boolean(
    o.isEmployeeBenefit === true
    || o.employeeBenefit === true
    || o.isUnlimitedBenefit === true
    || o.subscriptionCover?.isEmployeeBenefit === true
    || o.subscriptionCover?.employeeBenefit === true
    || o.subscriptionCover?.unlimited === true
    || o.breakdown?.subscription?.employeeBenefit === true
    || o.breakdown?.subscription?.isEmployeeBenefit === true
    || o.breakdown?.subscription?.unlimited === true
    || pid === 'soc_employee_benefit'
    || pid.startsWith('emp_')
    || /employee\s*benefit/i.test(label),
  );
}

/** True when an order doc carries any Andes Pass flag or benefit, even if stacked with a subscription. */
export function hasAndesPassSignal(rowOrOrder) {
  const o = rowOrOrder?.order || rowOrOrder || {};
  return Boolean(
    o.passApplied
    || o.andesPassApplied
    || o.hasAndesPass
    || o.passActive
    || o.freeDeliveryByPass
    || o.deliveryFeeWaivedByPass
    || o.passPlanId
    || o.passTier
    || num(o.passSteamIroningDiscount) > 0
    || num(o.passDiscount) > 0
    || num(o.andesPassDiscount) > 0,
  );
}

function formatPlanIdHuman(rawId) {
  const s = String(rawId || '').trim();
  if (!s) return '';
  if (s.toLowerCase() === 'soc_employee_benefit' || s.toLowerCase().startsWith('emp_')) return 'Employee Benefit';
  if (s.toLowerCase().includes('soc_andes_pass')) return 'Legacy Andes Plan (Iron + Dry Clean)';
  if (s.toLowerCase() === 'plan_premium_sub_999') return 'Premium Subscription';
  if (s.toLowerCase() === 'plan_plus_sub_499') return 'Plus Subscription';
  if (s.toLowerCase() === 'plan_starter_pass') return 'Starter Pass';
  return s
    .replace(/^(plan_|soc_|stu_)/i, '')
    .replace(/_m[a-z0-9]{7,}$/i, '')
    .replace(/_/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Extracts rider-added or post-booking `extraServices` entries so managers see 100%
 * of items (e.g. uncovered Door Mat added by rider after booking).
 */
export function extractExtraServicesSummary(order) {
  const o = order?.order || order || {};
  const raw = o.extraServices;
  if (!raw) return [];
  const items = [];
  const pushOne = (entry, fallbackName = '') => {
    if (!entry || typeof entry !== 'object') return;
    const rawName = String(entry.name || entry.serviceName || entry.service || entry.item || fallbackName || '').trim();
    if (!rawName) return;
    const qty = Math.max(0, num(entry.qty ?? entry.quantity ?? entry.count ?? entry.pieces ?? 1));
    const kg = Math.max(0, num(entry.kg ?? entry.weight));
    const unitPrice = Math.max(0, num(entry.price ?? entry.rate ?? entry.unitPrice));
    const totalPrice = Math.max(0, num(entry.amount ?? entry.total ?? entry.totalCost ?? (unitPrice > 0 ? unitPrice * (kg > 0 ? kg : qty || 1) : 0)));
    const addedAtMs = anyTsToMs(entry.addedAt ?? entry.timestamp ?? entry.createdAt ?? entry.at);
    items.push({
      name: cleanServiceName(rawName),
      rawName,
      qty: qty || 1,
      kg,
      unitPrice: Math.round(unitPrice),
      amount: Math.round(totalPrice),
      addedAtMs,
      addedBy: String(entry.addedBy || entry.by || '').trim(),
      isIronOrDryClean: /iron|dry[_\s-]*clean/i.test(rawName),
    });
  };
  if (Array.isArray(raw)) {
    raw.forEach((entry) => pushOne(entry));
  } else if (typeof raw === 'object') {
    Object.entries(raw).forEach(([k, v]) => {
      if (v && typeof v === 'object') pushOne(v, k);
      else if (num(v) > 0) pushOne({ name: k, qty: num(v) }, k);
    });
  }
  return items;
}

/**
 * Classifies an order's subscription / employee benefit / Andes Pass coverage
 * and produces human-readable reasons for any remaining due or delivery fee.
 */
export function classifyOrderCoverage(row, overrides = {}) {
  const o = row?.order || row || {};
  const isEmp = isEmployeeBenefitOrder(o);
  const subCoverObj = o.subscriptionCover && typeof o.subscriptionCover === 'object' ? o.subscriptionCover : null;
  const bdSubObj = o.breakdown?.subscription && typeof o.breakdown.subscription === 'object' ? o.breakdown.subscription : null;

  const isPlanApplied = Boolean(
    isEmp
    || o.usesSubscription === true
    || o.source === 'subscription_form'
    || String(o.type || '').toLowerCase() === 'subscription'
    || num(subCoverObj?.discount) > 0
    || num(subCoverObj?.covered) > 0
    || num(bdSubObj?.discount) > 0
    || num(o.subscriptionDiscount) > 0,
  );
  const hasSubscription = Boolean(
    isPlanApplied
    || o.subscriptionOrder === true
    || o.isSubscriptionOrder === true
    || subCoverObj
    || bdSubObj,
  );
  const hasAndesPass = hasAndesPassSignal(o);
  const extraServices = extractExtraServicesSummary(o);

  const planId = String(subCoverObj?.planId || bdSubObj?.planId || o.subscriptionPlanId || o.planId || '').trim();
  const planLabel = isEmp
    ? 'Employee Benefit'
    : String(subCoverObj?.label || bdSubObj?.label || o.subscriptionPlanLabel || '').trim()
      || formatPlanIdHuman(planId)
      || (hasSubscription ? 'Monthly Subscription' : '');

  const bdItemsSubtotal = Math.round(num(o?.breakdown?.perKg?.subtotal) + num(o?.breakdown?.perPiece?.subtotal));
  const rawCoveredDiscount = Math.round(Math.max(
    num(subCoverObj?.discount),
    num(bdSubObj?.discount),
    num(o.subscriptionDiscount),
  ));
  const passDiscount = Math.round(Math.max(
    num(o.passSteamIroningDiscount),
    num(o.passDiscount),
    num(o.andesPassDiscount),
  ));

  const deliveryFee = Math.round(Math.max(num(o.deliveryFee), num(o.deliveryCharge)));
  const totalAmountField = num(o.totalAmount);
  const totalCostField = num(o.totalCost ?? o.total ?? o.payableAmount ?? o.breakdown?.total ?? row?.payment?.amount ?? 0);
  const effectiveTotal = Math.round(Math.max(
    0,
    totalAmountField > 0 && totalCostField > 0 && totalAmountField === deliveryFee
      ? totalAmountField
      : (num(o.totalCost) > 0 ? num(o.totalCost) : totalCostField),
  ));
  const due = Math.round(
    overrides.due !== undefined
      ? num(overrides.due)
      : (row?.payment?.isPaid ? 0 : Math.max(0, num(row?.amountDue ?? o.amountDue ?? effectiveTotal))),
  );
  const itemsSubtotal = Math.round(overrides.itemsSubtotal !== undefined ? num(overrides.itemsSubtotal) : bdItemsSubtotal);

  // Detect stale breakdown vs post-booking rider extraServices (e.g. Geetanjali #3788)
  const calcAtMs = anyTsToMs(o?.breakdown?.calculatedAt);
  const hasPostCalcExtras = extraServices.length > 0 && (calcAtMs <= 0 || extraServices.some((x) => x.addedAtMs > calcAtMs));
  const uncoveredExtras = extraServices.filter((x) => !x.isIronOrDryClean || x.amount > 0);
  const extraServicesSum = extraServices.reduce((s, x) => s + x.amount, 0);

  // Compute implied covered discount when plan zeroed item prices (e.g. Haresh #3769 or Aryan #283169)
  const coveredDiscount = rawCoveredDiscount > 0
    ? rawCoveredDiscount
    : ((isEmp || isPlanApplied) && itemsSubtotal > 0 && effectiveTotal <= deliveryFee
      ? itemsSubtotal
      : 0);

  let dueReason = '';
  let deliveryFeeReason = '';

  if (deliveryFee > 0) {
    if (hasSubscription && !hasAndesPass) {
      deliveryFeeReason = `₹${deliveryFee} delivery fee applies (plan is not an active Andes Pass free-delivery tier, or free deliveries / ₹300 threshold not met).`;
    } else if (hasAndesPass && itemsSubtotal > 0 && itemsSubtotal < 149) {
      deliveryFeeReason = `₹${deliveryFee} delivery fee applies because order subtotal (₹${itemsSubtotal}) is below the ₹149 Andes Pass free-delivery minimum.`;
    } else if (itemsSubtotal > 0 && itemsSubtotal < 300) {
      deliveryFeeReason = `₹${deliveryFee} delivery fee applies (below ₹300 free-delivery threshold).`;
    } else {
      deliveryFeeReason = `₹${deliveryFee} delivery fee applied on this order.`;
    }
  } else if (hasAndesPass) {
    deliveryFeeReason = 'Free delivery via Andes Pass (₹149+ order perk).';
  } else if (isEmp) {
    deliveryFeeReason = 'Free delivery (Employee Benefit).';
  } else if (isPlanApplied) {
    deliveryFeeReason = 'Free delivery under subscription plan.';
  }

  if (due > 0 && hasSubscription) {
    const isDeliveryOnly = deliveryFee > 0 && (Math.abs(effectiveTotal - deliveryFee) <= 2 || Math.abs(due - deliveryFee) <= 2 || (totalAmountField === deliveryFee && totalAmountField > 0));
    if (isDeliveryOnly) {
      dueReason = `Items covered under plan; ₹${deliveryFee} delivery fee applies because this order/plan fell outside free-delivery eligibility.`;
    } else if (hasPostCalcExtras && uncoveredExtras.length > 0) {
      const names = uncoveredExtras.slice(0, 2).map((x) => `${x.name}${x.amount > 0 ? ` (₹${x.amount})` : ''}`).join(', ');
      dueReason = `Rider added ${names} after initial booking. Items outside the plan quota were billed separately.`;
    } else if (!isPlanApplied && o.subscriptionOrder === true) {
      dueReason = 'Customer holds a subscription, but plan cover was not applied when this order was billed (regular rates charged). Verify quota & eligible services before collecting.';
    } else if (coveredDiscount > 0) {
      dueReason = `Plan covered ₹${coveredDiscount.toLocaleString('en-IN')}; remaining ₹${due.toLocaleString('en-IN')} is for uncovered items, over-quota pieces, or delivery fee.`;
    } else if (extraServicesSum > 0) {
      dueReason = `Includes rider-added extra items (₹${extraServicesSum.toLocaleString('en-IN')}) outside plan cover.`;
    } else {
      dueReason = `Subscription order has ₹${due.toLocaleString('en-IN')} due (uncovered items, quota limit, or delivery fee).`;
    }
  }

  const kind = isEmp && due <= 0
    ? 'employee_benefit'
    : (isPlanApplied && due <= 0)
      ? 'plan_covered'
      : (hasSubscription && due > 0)
        ? (isPlanApplied ? 'plan_partial' : 'subscriber_regular')
        : hasAndesPass
          ? 'pass'
          : 'regular';

  const piecesLeft = subCoverObj?.piecesLeft || bdSubObj?.piecesLeft || null;

  return {
    kind,
    isEmployeeBenefit: isEmp,
    hasSubscription,
    isPlanApplied,
    hasAndesPass,
    planId,
    planLabel,
    coveredDiscount,
    passDiscount,
    piecesLeft,
    deliveryFee,
    dueReason,
    deliveryFeeReason,
    extraServices,
    hasPostCalcExtras,
    passBadge: hasAndesPass
      ? { label: 'Andes Pass', detail: 'Free delivery ≥₹149 · ₹10 steam iron' }
      : null,
  };
}

/**
 * Single canonical payment & coverage pill used across All Orders, B2C cards,
 * Order Details Drawer, and Customer Drawer.
 */
export function getCanonicalPaymentPill(row) {
  const isCanc = row?.status === 'cancelled' || isCancelledOrder(row?.order || {});
  const cov = classifyOrderCoverage(row);
  const amt = Math.round(Number(row?.payment?.amount ?? 0));
  const methodLabel = row?.payment?.methodLabel || 'UPI';
  if (isCanc) {
    return {
      tone: 'danger',
      label: row?.payment?.isPaid && amt > 0 ? 'Cancelled · Paid' : 'Cancelled',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: null,
      tooltip: '',
    };
  }
  if (row?.weightPending) {
    return {
      tone: 'warn',
      label: 'Weight pending',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: cov.isEmployeeBenefit ? { tone: 'blue', label: 'Employee Benefit' } : (cov.hasSubscription ? { tone: 'violet', label: 'Plan' } : null),
      tooltip: cov.dueReason || cov.deliveryFeeReason || '',
    };
  }
  if (cov.isEmployeeBenefit && amt <= 0) {
    return {
      tone: 'blue',
      label: 'Employee Benefit',
      badgeSub: 'Staff perk · ₹0',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: null,
      tooltip: 'Covered under internal Andes Employee Benefit (not a paid customer subscription).',
    };
  }
  if (cov.isPlanApplied && amt <= 0 && !row?.partialMeta?.hasExplicitSplitDue) {
    return {
      tone: 'violet',
      label: 'Plan Covered',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: null,
      tooltip: cov.coveredDiscount > 0 ? `Plan covered ₹${cov.coveredDiscount.toLocaleString('en-IN')}` : 'Covered by monthly subscription plan.',
    };
  }
  if (row?.partialMeta?.hasExplicitSplitDue && row.partialMeta.amountDue > 0) {
    return {
      tone: 'warn',
      label: row.partialMeta.moneySplitLabel,
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: cov.isEmployeeBenefit
        ? { tone: 'blue', label: 'Employee Benefit' }
        : cov.hasSubscription
          ? { tone: 'violet', label: cov.isPlanApplied ? 'Plan' : 'Sub' }
          : null,
      tooltip: cov.dueReason || '',
    };
  }
  const statusRaw = String(row?.payment?.status || '').toLowerCase();
  if (statusRaw === 'failed') {
    return {
      tone: 'danger',
      label: 'Payment Failed',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: cov.hasSubscription ? { tone: 'violet', label: 'Plan' } : null,
      tooltip: cov.dueReason || '',
    };
  }
  if (row?.payment?.isPaid || statusRaw === 'paid') {
    if (amt <= 0) {
      return {
        tone: cov.isEmployeeBenefit ? 'blue' : 'ok',
        label: cov.isEmployeeBenefit ? 'Employee Benefit' : '₹0 Covered',
        coverage: cov,
        passBadge: cov.passBadge,
        planChip: null,
        tooltip: cov.dueReason || cov.deliveryFeeReason || '',
      };
    }
    return {
      tone: 'ok',
      label: `${methodLabel} Paid`,
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: cov.isEmployeeBenefit
        ? { tone: 'blue', label: 'Employee Benefit' }
        : cov.hasSubscription
          ? { tone: 'violet', label: cov.isPlanApplied ? 'Plan' : 'Sub' }
          : null,
      tooltip: cov.deliveryFeeReason || '',
    };
  }
  if (amt <= 0) {
    return {
      tone: 'neutral',
      label: '₹0',
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: null,
      tooltip: '',
    };
  }
  if (cov.hasSubscription) {
    const prefix = cov.isEmployeeBenefit ? 'Employee · Due' : (cov.isPlanApplied ? 'Plan + Due' : 'Sub · Due');
    return {
      tone: 'warn',
      label: `${prefix} ₹${amt.toLocaleString('en-IN')}`,
      coverage: cov,
      passBadge: cov.passBadge,
      planChip: null,
      tooltip: cov.dueReason || '',
    };
  }
  return {
    tone: 'warn',
    label: `${methodLabel} Due ₹${amt.toLocaleString('en-IN')}`,
    coverage: cov,
    passBadge: cov.passBadge,
    planChip: null,
    tooltip: cov.deliveryFeeReason || '',
  };
}

/** An order that belongs to a subscription customer's plan (not a regular paid order). */
export function isSubscriptionRow(r) {
  const o = r?.order || {};
  return (
    o.subscriptionOrder === true ||
    o.isSubscriptionOrder === true ||
    o.usesSubscription === true ||
    o.isEmployeeBenefit === true ||
    o.isUnlimitedBenefit === true ||
    num(o.subscriptionCover?.discount) > 0 ||
    num(o.breakdown?.subscription?.discount) > 0 ||
    o.source === 'subscription_form' ||
    String(o.type || '').toLowerCase() === 'subscription'
  );
}

/** True when an order uses Andes Pass perks (separate from monthly laundry subscriptions). */
export function isAndesPassOrderRow(r) {
  if (isSubscriptionRow(r)) return false;
  const o = r?.order || {};
  return Boolean(
    o.passApplied ||
    o.andesPassApplied ||
    o.hasAndesPass ||
    o.passActive ||
    o.freeDeliveryByPass ||
    o.deliveryFeeWaivedByPass ||
    o.passPlanId ||
    o.passTier ||
    num(o.passSteamIroningDiscount) > 0 ||
    num(o.passDiscount) > 0 ||
    num(o.andesPassDiscount) > 0,
  );
}

/** Canonical priority flag check matching Store App `isPriorityOrder` and backend `priority: "high"`. */
export function isPriorityOrder(orderOrRow) {
  if (!orderOrRow) return false;
  const o = orderOrRow?.order || orderOrRow;
  if (o.isPriority === true || o.priorityPinned === true || o.priority_pinned === true) return true;
  const p = o.priority;
  if (p === true) return true;
  const s = String(p ?? '').toLowerCase().trim();
  return s === 'high' || s === 'true' || s === 'urgent' || s === '1';
}

const CLOSED_PRIORITY_STATUSES = new Set([
  'delivered',
  'completed',
  'delivered_at_next_door',
  'cancelled',
  'canceled',
  'archived',
  'refunded',
  'abandoned',
]);

export function isActivePriorityOrder(row) {
  if (!row || !isPriorityOrder(row)) return false;
  const o = row?.order || row;
  if (o.deleted === true || o.isDeleted === true || o.archived === true) return false;
  if (isTestOrderLike(o) || row.status === 'cancelled' || isCancelledOrder(o) || row.isDelivered || o.isDelivered === true) return false;
  const rawSt = String(o.status || row.status || '').toLowerCase().trim();
  const rawZs = String(o.zoneStatus || '').toLowerCase().trim();
  if (CLOSED_PRIORITY_STATUSES.has(rawSt) || CLOSED_PRIORITY_STATUSES.has(rawZs)) return false;
  const pStage = row?.order ? classifyPipelineStage(row) : null;
  if (pStage === 'delivered') return false;
  return true;
}

export function getPriorityMeta(orderOrRow) {
  const o = orderOrRow?.order || orderOrRow || {};
  const isPriority = isPriorityOrder(orderOrRow);
  const active = isActivePriorityOrder(orderOrRow);
  const rawStage = String(o.priorityStage || '').toLowerCase().trim();
  const stage = rawStage === 'delivery' || rawStage === 'pickup'
    ? rawStage
    : (orderOrRow?.order
      ? (() => {
        const ps = classifyPipelineStage(orderOrRow);
        if (ps === 'at_store' || ps === 'ready' || ps === 'out_for_delivery') return 'delivery';
        if (ps === 'placed' || ps === 'picked_up') return 'pickup';
        return null;
      })()
      : null);
  const byDate = toDate(o.priorityPickupBy);
  const byTimeLabel = byDate
    ? byDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
    : '';
  const label = stage === 'delivery'
    ? 'Priority · Deliv'
    : stage === 'pickup'
      ? 'Priority · Pickup'
      : 'Priority';
  return { isPriority, active, stage, label, byTimeLabel };
}

/**
 * Canonical 6-stage Shift Pipeline classifier shared across Overview, App, and B2CTab.
 * Returns null for cancelled or rewash orders.
 */
export function classifyPipelineStage(r) {
  if (!r) return null;
  if (
    r.status === 'cancelled' ||
    isCancelledOrder(r.order || {}) ||
    /cancel/i.test(String(r.effectiveOrderStatus || r.orderStatus || ''))
  ) {
    return null;
  }
  if (r.rewash?.isRewash) return null;
  if (r.isDelivered) return 'delivered';
  const st = String(r.effectiveOrderStatus || r.orderStatus || r.order?.zoneStatus || r.order?.status || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/out for delivery|delivery partner|dispatched for delivery/.test(st)) return 'out_for_delivery';
  if (r.isPartReady || r.order?.partialDeliveryReady === true) return 'ready';
  if (/ready for delivery|ready for dispatch|ready for pickup|\border ready\b|^ready$|rescheduled return/.test(st)) return 'ready';
  if (/reached laundry|reached store|at store|in store|washing|drying|ironing|folding|processing|tagging|sorting|packing|quality check|\bqc\b|partial/.test(st)) return 'at_store';
  if (r.pickedUp || /picked up|order picked/.test(st)) {
    return r.receipt ? 'at_store' : 'picked_up';
  }
  return 'placed';
}

/**
 * Which tab a B2C order sits in: exact coarsening of classifyPipelineStage().
 * 'confirmed', 'pickup partner on the way', 'out for pickup', 'assigned', 'pending', 'placed' -> 'placed'.
 */
export const stageOf = (r) => {
  if (
    r?.status === 'cancelled' ||
    isCancelledOrder(r?.order || {}) ||
    /cancel/i.test(String(r?.effectiveOrderStatus || r?.orderStatus || ''))
  ) {
    return 'cancelled';
  }
  if (r?.isDelivered) return 'delivered';
  const p = classifyPipelineStage(r);
  if (!p || p === 'placed') return 'placed';
  if (p === 'delivered') return 'delivered';
  return 'pickedup';
};

/** IST YYYY-MM-DD when an order was actually delivered/completed, falling back to dropDay / pickupDay. */
export function actualDeliveredDayOf(row) {
  const o = row?.order || row || {};
  const candidates = [
    o.deliveredAt,
    o.deliveryCompletedAt,
    o.deliveredMarkedAt,
    o.completedAt,
    o.juteBagsDeliveredAt,
  ];
  for (const val of candidates) {
    const d = toDate(val);
    if (d) return istDay(d);
  }
  const zt = o.zoneTimes;
  if (zt && typeof zt === 'object') {
    for (const [k, v] of Object.entries(zt)) {
      const kl = String(k || '').toLowerCase().trim();
      if (kl === 'delivered' || kl === 'delivered_at_next_door' || kl === 'completed') {
        const d = toDate(v);
        if (d) return istDay(d);
      }
    }
  }
  return row?.dropDay || row?.pickupDay || '';
}

/** Shared backdated manual-cleanup heuristic used by Overview, Orders, and Dispatch. */
export function isManualBackdatedCleanupOrder(order, isDelivered, actualDeliveredDay, dropDay, bookedDay) {
  if (!isDelivered || !order) return false;
  if (order.manualDeliveredBackdated === true || order.deliverySource === 'manual_cleanup') {
    return true;
  }
  if (
    !order.deliverySource &&
    !order.deliveredMarkedBy &&
    !order.deliveryOtpVerified &&
    !order.deliveryOtpVerifiedAt &&
    actualDeliveredDay
  ) {
    const baseline = dropDay || bookedDay;
    if (baseline) {
      const a = Date.parse(`${String(baseline).slice(0, 10)}T12:00:00+05:30`);
      const b = Date.parse(`${String(actualDeliveredDay).slice(0, 10)}T12:00:00+05:30`);
      if (Number.isFinite(a) && Number.isFinite(b) && Math.round((b - a) / 86400e3) >= 3) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strict stage-specific date-range membership.
 * Never leaks yesterday's pending/picked-up orders into tomorrow via dropDay.
 * Delivered orders match strictly on actualDeliveredDayOf(row).
 */
export function isRowInDateRange(row, range, todayRef = istDay(new Date())) {
  if (!range?.from || !range?.to) return true;
  const inRange = (d) => Boolean(d && d >= range.from && d <= range.to);
  const st = stageOf(row);
  if (st === 'delivered') return inRange(actualDeliveredDayOf(row));
  if (st === 'cancelled') return inRange(row.pickupDay);
  if (range.from > todayRef && inRange(row.dropDay)) return true;
  if (st === 'placed') return inRange(row.pickupDay);
  return row.pickupDay ? inRange(row.pickupDay) : inRange(row.dropDay);
}

/**
 * Single source of truth partitioning date-range orders into Rider orders, Walk-Ins,
 * Subscriptions, Pipeline counts, and Orders tab badge counts.
 */
export function partitionRangeOrders(mappedRows = [], range = null) {
  const todayRef = istDay(new Date());
  const hasRange = Boolean(range?.from && range?.to);
  const inRangeRows = hasRange
    ? mappedRows.filter((r) => isRowInDateRange(r, range, todayRef))
    : [...mappedRows];
  const nonTest = inRangeRows.filter((r) => !isTestOrderLike(r));
  const isBackdatedCleanup = (r) => {
    if (!r?.isDelivered) return false;
    const o = r.order || {};
    const bDate = toDate(o.createdAt || o.orderTimestamp);
    const bDay = bDate ? istDay(bDate) : '';
    return isManualBackdatedCleanupOrder(o, true, actualDeliveredDayOf(r), r.dropDay, bDay);
  };
  const walkInRows = [];
  const deliveredCleanupRows = [];
  const riderRows = [];
  for (let i = 0; i < nonTest.length; i += 1) {
    const r = nonTest[i];
    if (r.rewash?.isRewash) continue;
    if (isWalkInOrder(r.order || r)) {
      walkInRows.push(r);
    } else if (isBackdatedCleanup(r)) {
      deliveredCleanupRows.push(r);
    } else {
      riderRows.push(r);
    }
  }
  const subInRangeCheck = (r) => {
    if (!hasRange) return true;
    if (isRowInDateRange(r, range, todayRef)) return true;
    if (r.isDelivered) {
      const dd = actualDeliveredDayOf(r);
      return Boolean(dd && dd >= range.from && dd <= range.to);
    }
    return false;
  };
  const subRows = mappedRows.filter((r) => !isTestOrderLike(r) && isSubscriptionRow(r) && !r.rewash?.isRewash && subInRangeCheck(r));

  const pipelineCounts = {
    placed: 0,
    picked_up: 0,
    at_store: 0,
    ready: 0,
    out_for_delivery: 0,
    delivered: 0,
    total: 0,
  };
  for (const r of riderRows) {
    const p = classifyPipelineStage(r);
    if (p && pipelineCounts[p] !== undefined) {
      pipelineCounts[p] += 1;
    }
  }
  pipelineCounts.total =
    pipelineCounts.placed +
    pipelineCounts.picked_up +
    pipelineCounts.at_store +
    pipelineCounts.ready +
    pipelineCounts.out_for_delivery +
    pipelineCounts.delivered;

  const stageCounts = {
    placed: pipelineCounts.placed,
    pickedup:
      pipelineCounts.picked_up +
      pipelineCounts.at_store +
      pipelineCounts.ready +
      pipelineCounts.out_for_delivery,
    delivered: pipelineCounts.delivered,
  };

  const walkInActiveCount = walkInRows.filter((r) => stageOf(r) !== 'cancelled').length;
  const subStageCounts = { placed: 0, pickedup: 0, delivered: 0 };
  for (const r of subRows) {
    const st = stageOf(r);
    if (subStageCounts[st] !== undefined) subStageCounts[st] += 1;
  }
  const subActiveCount = subRows.filter((r) => stageOf(r) !== 'cancelled').length;

  return {
    inRangeRows: nonTest,
    riderRows,
    deliveredCleanupRows,
    deliveredCleanupCount: deliveredCleanupRows.length,
    walkInRows,
    subRows,
    pipelineCounts,
    stageCounts,
    walkInActiveCount,
    subActiveCount,
    subStageCounts,
  };
}

/** True when an order has server-verified prepaid online payment proof. */
export function hasVerifiedOnlinePayment(row) {
  const o = row?.order || {};
  return Boolean(
    o.paymentVerifiedByServer === true ||
    o.reconciledByWebhook === true ||
    (row?.payment?.paymentId && String(row.payment.paymentId).trim()),
  );
}

/**
 * Financial truth: whether money has genuinely been collected for this order.
 * Excludes pending, unweighed (without verified online prepayment), cancelled, rewash, test, and ₹0 orders.
 */
export function isPaymentCollected(row) {
  if (!row) return false;
  if (
    row.status === 'cancelled' ||
    isCancelledOrder(row.order || {}) ||
    row.rewash?.isRewash ||
    isTestOrderLike(row)
  ) {
    return false;
  }
  if (!row.payment?.isPaid || num(row.payment?.amount) <= 0) return false;
  if (row.isDelivered === true) return true;
  if (hasVerifiedOnlinePayment(row)) return true;
  if (row.weightPending === true) return false;
  if (stageOf(row) === 'placed') return false;
  return true;
}

/** IST YYYY-MM-DD when payment was collected. */
export function paymentCollectedDayOf(row) {
  const candidates = [
    row?.order?.paidAt,
    row?.verification?.payment?.paidAt,
    row?.order?.paymentRecordedAt,
    row?.payment?.updatedAt,
    row?.order?.paymentUpdatedAt,
  ];
  for (const val of candidates) {
    const d = toDate(val);
    if (d) return istDay(d);
  }
  if (row?.isDelivered) return actualDeliveredDayOf(row);
  return row?.pickupDay || '';
}

/** True when a non-cancelled, non-rewash, non-test, non-subscription order counts toward revenue (Ready, Out for delivery, or Delivered). */
export function isRevenueEligibleOrder(row) {
  if (!row) return false;
  if (
    row.status === 'cancelled' ||
    isCancelledOrder(row.order || {}) ||
    row.rewash?.isRewash ||
    isTestOrderLike(row) ||
    isSubscriptionRow(row)
  ) {
    return false;
  }
  const p = classifyPipelineStage(row);
  return p === 'ready' || p === 'out_for_delivery' || p === 'delivered';
}

/**
 * Canonical order bill calculation shared by OrderRow cards and OrderDetailsDrawer
 * so line items, fees, discounts, wallet, total, paid, and due always agree.
 */
export function computeCanonicalOrderBill(row) {
  const o = row?.order || {};
  const lines = Array.isArray(row?.lines) ? row.lines : [];
  const lineSum = lines.reduce((s, l) => {
    const isKg = l.isKg || l.group === 'wash_fold' || l.group === 'wash_iron';
    if (isKg && num(l.kg) <= 0) return s;
    const amt = num(l.amount) || (num(l.rate) > 0 ? Math.round((isKg ? num(l.kg) : num(l.qty)) * num(l.rate)) : 0);
    return s + amt;
  }, 0);
  const bdKg = num(o?.breakdown?.perKg?.subtotal);
  const bdPc = num(o?.breakdown?.perPiece?.subtotal);
  const hasUnweighedKg = lines.some((l) => (l.isKg || l.group === 'wash_fold' || l.group === 'wash_iron') && num(l.kg) <= 0);
  const itemsSubtotal = Math.round(
    (row?.verification?.lines?.length > 0 && lineSum > 0)
      ? lineSum
      : ((bdKg + bdPc) > 0 ? (bdKg + bdPc) : lineSum),
  );
  const deliveryFee = Math.round(Math.max(num(o?.deliveryFee), num(o?.deliveryCharge)));
  const convenienceFee = Math.round(num(o?.convenienceFee));
  const riderTip = Math.round(num(o?.riderTip ?? o?.breakdown?.fees?.riderTip));
  const couponDisc = Math.max(num(o?.couponDiscount ?? o?.coupon_discount), num(o?.breakdown?.coupon?.discount));
  const subDisc = Math.max(
    num(o?.subscriptionCover?.discount),
    num(o?.breakdown?.subscription?.discount),
    num(o?.subscriptionDiscount),
  );
  const campaignDisc = num(o?.breakdown?.campaign?.discount);
  const planPctDisc = num(o?.planPercentOff?.discount);
  const promoDisc = num(o?.promotionDiscount ?? o?.promoDiscount);
  const passDisc = num(o?.passSteamIroningDiscount);
  const itemizedDisc = couponDisc + promoDisc + passDisc + subDisc + campaignDisc + planPctDisc;
  const fallbackFlatDisc = num(o?.discount ?? o?.discountAmount);
  const discount = Math.round(itemizedDisc > 0 ? itemizedDisc : fallbackFlatDisc);
  const walletUsed = Math.round(num(row?.payment?.walletUsed ?? o?.walletAmountUsed));
  const weightPending = Boolean(row?.weightPending || (!row?.isDelivered && hasUnweighedKg && itemsSubtotal <= 0));
  const hasManualZero =
    o?.manualAmountOverride === true &&
    num(o?.totalCost ?? o?.total ?? row?.verification?.payment?.amount) === 0;
  const vPayRaw = row?.verification?.payment?.amount;
  const bdTotalVal = num(o?.breakdown?.total);
  const vPayUsable =
    vPayRaw !== undefined && vPayRaw !== null && vPayRaw !== '' &&
    !(num(vPayRaw) === 0 && o?.manualAmountOverride !== true && (num(o?.totalCost) > 0 || bdTotalVal > 0 || itemsSubtotal > 0));
  const rawCanonicalCandidate = (vPayUsable ? vPayRaw : undefined) ?? o?.totalCost ?? o?.total ?? o?.finalAmount ?? o?.payableAmount ?? o?.breakdown?.total ?? row?.payment?.amount ?? 0;
  const rawCanonical = Math.round(num(rawCanonicalCandidate));
  const computedGross = Math.max(0, itemsSubtotal + deliveryFee + convenienceFee + riderTip - discount - walletUsed);
  const partialMetaRaw = getOrderPartialMeta(o, { verification: row?.verification });
  const partialSum = Math.round(num(partialMetaRaw.amountPaid) + num(partialMetaRaw.amountDue));
  const hasRealPaymentEvidence =
    num(partialMetaRaw.amountPaid) > 0 ||
    num(partialMetaRaw.amountDue) > 0 ||
    partialMetaRaw.hadPartialDeliveries ||
    num(o?.amountPaid) > 0 ||
    num(o?.manualPaidAmount) > 0;
  const isEmployeeBenefit = isEmployeeBenefitOrder(o);
  const isPlanCovered = isSubscriptionRow(row) && !hasRealPaymentEvidence && num(o?.totalCost ?? row?.payment?.amount ?? 0) <= 0;
  const total = hasManualZero
    ? 0
    : (rawCanonical > 0
      ? rawCanonical
      : (isPlanCovered ? 0 : (partialSum > 0 ? partialSum : computedGross)));
  const isPaid = Boolean(row?.payment?.isPaid && num(row?.amountDue ?? row?.payment?.amountDue) <= 0);
  const partialMeta = getOrderPartialMeta(o, { totalOverride: total, verification: row?.verification });
  const paid = isPaid
    ? total
    : (partialMeta.hasExplicitSplitDue
      ? Math.max(0, Math.round(partialMeta.amountPaid))
      : Math.max(0, Math.min(total, Math.round(num(o?.manualPaidAmount) > 0 ? num(o.manualPaidAmount) : num(o?.amountPaid)))));
  const due = isPaid
    ? 0
    : (partialMeta.hasExplicitSplitDue
      ? Math.max(0, Math.round(partialMeta.amountDue))
      : Math.max(0, total - paid));
  const coverage = classifyOrderCoverage(row, { due, itemsSubtotal });
  const extraServicesSum = coverage.extraServices.reduce((s, x) => s + x.amount, 0);
  const explainedByPlanOrExtras =
    Boolean(
      coverage.isEmployeeBenefit
      || (coverage.hasSubscription && (coverage.coveredDiscount > 0 || (deliveryFee > 0 && Math.abs(total - deliveryFee) <= 2) || (coverage.hasPostCalcExtras && extraServicesSum > 0)))
      || (coverage.hasPostCalcExtras && Math.abs(extraServicesSum - total) <= 2),
    );
  const hasSubtotalMismatch =
    !weightPending &&
    !explainedByPlanOrExtras &&
    itemsSubtotal > 0 &&
    rawCanonical > 0 &&
    Math.abs(itemsSubtotal - total) > 2 &&
    Math.abs(itemsSubtotal - rawCanonical) > 2 &&
    Math.abs(computedGross - rawCanonical) > 2;
  return {
    itemsSubtotal,
    deliveryFee,
    convenienceFee,
    discount,
    planDiscount: coverage.coveredDiscount,
    passDiscount: coverage.passDiscount,
    walletUsed,
    total,
    paid,
    due,
    isPaid,
    isPartPaid: Boolean(!isPaid && partialMeta.hasExplicitSplitDue),
    hasExplicitSplitDue: partialMeta.hasExplicitSplitDue,
    moneySplitLabel: partialMeta.moneySplitLabel,
    partialBill: partialMeta.partialBill,
    partialDeliveries: partialMeta.trips,
    weightPending,
    hasUnweighedKg,
    isPlanCovered,
    isEmployeeBenefit,
    coverage,
    extraServicesItems: coverage.extraServices,
    deliveryFeeReason: coverage.deliveryFeeReason,
    dueReason: coverage.dueReason,
    hasSubtotalMismatch,
  };
}

/** True only for weighed, non-cancelled Ready/Out-for-Delivery/Delivered OR genuinely part-paid orders with unpaid amount > 0. */
export function isConfirmedUnpaidDue(row) {
  if (!row) return false;
  if (
    row.status === 'cancelled' ||
    isCancelledOrder(row.order || {}) ||
    row.rewash?.isRewash ||
    isTestOrderLike(row)
  ) {
    return false;
  }
  if (row.weightPending === true) return false;
  const meta = row.partialMeta || getOrderPartialMeta(row.order || {}, { verification: row.verification });
  if (meta.hasExplicitSplitDue && meta.amountDue > 0 && (meta.hadPartialDeliveries || meta.amountPaid > 0)) {
    return true;
  }
  if (row.payment?.isPaid === true || num(row.payment?.amount) <= 0) return false;
  const pStage = classifyPipelineStage(row);
  return pStage === 'ready' || pStage === 'out_for_delivery' || pStage === 'delivered';
}

/** Settled or partial collected-payment rows whose collection event date falls inside range. */
export function getCollectedPaymentRows(rows = [], range = null) {
  const inRange = (d) => !range?.from || !range?.to || (Boolean(d) && d >= range.from && d <= range.to);
  const out = [];
  for (const r of rows || []) {
    if (!r || r.status === 'cancelled' || isCancelledOrder(r.order || {}) || r.rewash?.isRewash || isTestOrderLike(r)) {
      continue;
    }
    const meta = r.partialMeta || getOrderPartialMeta(r.order || {}, { verification: r.verification });
    if (meta.trips.length > 0 && !meta.prepaid) {
      const evs = getOrderPaymentEvents(r.order || {}, {
        total: r.payment?.amount ?? meta.total,
        isPaid: r.payment?.isPaid,
        defaultPaidDay: paymentCollectedDayOf(r),
        method: r.payment?.method || '',
        isCash: isCashPaymentRow(r),
        verification: r.verification,
      }).filter((e) => inRange(e.day));
      if (evs.length > 0) {
        const collectedAmountInRange = Math.round(evs.reduce((s, e) => s + num(e.amount), 0));
        if (collectedAmountInRange > 0) {
          out.push({
            ...r,
            collectedAmountInRange,
            collectedKindsInRange: [...new Set(evs.map((e) => e.kind))],
          });
        }
      }
      continue;
    }
    if (isPaymentCollected(r) && inRange(paymentCollectedDayOf(r))) {
      out.push({
        ...r,
        collectedAmountInRange: Math.round(num(r.payment?.amount)),
        collectedKindsInRange: ['full'],
      });
    }
  }
  return out;
}

function isCashPaymentRow() {
  // Andes is UPI-only; legacy cod/cash values normalize to UPI.
  return false;
}

/** Totals for live (non-cancelled, non-rewash, non-test) rows plus per-group breakdown. */
export function b2cTotals(rows, range = null) {
  const hasRange = Boolean(range?.from && range?.to);
  const inRange = (d) => !!d && d >= range.from && d <= range.to;
  // A rewash re-handles clothes already counted on its original order.
  const allLive = rows.filter((r) => r.status !== 'cancelled' && !isCancelledOrder(r.order || {}) && !r.rewash?.isRewash && !isTestOrderLike(r));
  const live = hasRange
    ? allLive.filter((r) => inRange(r.pickupDay) || (!r.pickupDay && inRange(r.dropDay)))
    : allLive;
  const delayed = allLive.filter((r) => r.isDelayed && r.status !== 'cancelled');
  const groups = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, { orders: new Set(), kg: 0, clothes: 0, rows: [] }]));
  live.forEach((r) => r.lines.forEach((l) => {
    const g = groups[l.group] || groups.other;
    if (!g.orders.has(r.id)) { g.orders.add(r.id); g.rows.push(r); }
    g.kg += num(l.kg);
    g.clothes += num(l.qty);
  }));

  // Revenue = non-cancelled, non-rewash, non-test, non-subscription orders;
  // part-delivered orders count each trip's collected portion on its trip day.
  let totalRevenueRaw = 0;
  const revEligible = [];
  for (const r of allLive) {
    if (isSubscriptionRow(r)) continue;
    const amt = r.payment?.amount !== undefined && r.payment?.amount !== null
      ? num(r.payment.amount)
      : num(r.order?.totalCost ?? r.order?.payableAmount ?? r.order?.totalAmount ?? r.order?.amount ?? 0);
    const meta = r.partialMeta || getOrderPartialMeta(r.order || {}, { verification: r.verification });
    const pStage = classifyPipelineStage(r);
    const isFinalReadyOrOfd = pStage === 'ready' || pStage === 'out_for_delivery';
    const defDay = r.isDelivered ? actualDeliveredDayOf(r) : (r.dropDay || r.pickupDay);
    if (meta.trips.length > 0 && !meta.prepaid) {
      const evs = getOrderRevenueEvents(r.order || {}, {
        total: amt,
        isEligible: isRevenueEligibleOrder(r),
        defaultRevDay: defDay,
        isDelivered: Boolean(r.isDelivered),
        isFinalReadyOrOfd: Boolean(isFinalReadyOrOfd && !meta.isPartDelivered),
        isFullyPaid: Boolean(r.payment?.isPaid),
        verification: r.verification,
      }).filter((e) => !hasRange || inRange(e.day));
      const sumEv = evs.reduce((s, e) => s + num(e.amount), 0);
      if (sumEv > 0) {
        totalRevenueRaw += sumEv;
        revEligible.push(r);
      }
      continue;
    }
    if (!isRevenueEligibleOrder(r)) continue;
    if (hasRange && !inRange(defDay)) continue;
    totalRevenueRaw += amt;
    revEligible.push(r);
  }
  const totalRevenue = Math.round(totalRevenueRaw);
  const walkInLive = live.filter((r) => isWalkInOrder(r.order || r));
  const walkInRevenue = Math.round(
    walkInLive.filter((r) => {
      const p = classifyPipelineStage(r);
      return p === 'ready' || p === 'out_for_delivery' || p === 'delivered';
    }).reduce((s, r) => s + (
      r.payment?.amount !== undefined && r.payment?.amount !== null
        ? num(r.payment.amount)
        : num(r.order?.totalCost ?? r.order?.amount ?? 0)
    ), 0)
  );

  const todayRef = istDay(new Date());
  const subInRangeCheck = (r) => {
    if (!hasRange) return true;
    if (isRowInDateRange(r, range, todayRef)) return true;
    if (r.isDelivered) return inRange(actualDeliveredDayOf(r));
    return false;
  };
  const subRowsLive = allLive.filter((r) => isSubscriptionRow(r) && subInRangeCheck(r));
  const passRowsLive = allLive.filter((r) => isAndesPassOrderRow(r) && subInRangeCheck(r));
  const retailRowsLive = live.filter((r) => !isSubscriptionRow(r) && !isAndesPassOrderRow(r));
  const retailRowsRev = revEligible.filter((r) => !isSubscriptionRow(r) && !isAndesPassOrderRow(r));
  const round2Kg = (arr) => Math.round(arr.reduce((s, r) => s + r.kg, 0) * 100) / 100;
  const sumClothes = (arr) => arr.reduce((s, r) => s + r.clothes, 0);

  return {
    orders: live.length,
    delayed: delayed.length,
    kg: round2Kg(live),
    clothes: sumClothes(live),
    retailOrders: retailRowsLive.length,
    retailKg: round2Kg(retailRowsRev),
    retailClothes: sumClothes(retailRowsRev),
    retailAllKg: round2Kg(retailRowsLive),
    retailAllClothes: sumClothes(retailRowsLive),
    subOrders: subRowsLive.length,
    subKg: round2Kg(subRowsLive),
    subClothes: sumClothes(subRowsLive),
    passOrders: passRowsLive.length,
    passKg: round2Kg(passRowsLive),
    passClothes: sumClothes(passRowsLive),
    verified: live.filter((r) => r.status === 'verified').length,
    totalRevenue,
    revenueOrderCount: revEligible.length,
    walkInOrders: walkInLive.length,
    walkInRevenue,
    groups: Object.fromEntries(Object.entries(groups).map(([id, g]) => [id, { orders: g.orders.size, kg: Math.round(g.kg * 100) / 100, clothes: g.clothes, rows: g.rows }])),
  };
}

export function b2bTotals(entries) {
  const live = entries.filter((e) => e.status !== 'cancelled');
  const totalKg = live.reduce((s, e) => {
    const directKg = num(e.kg);
    if (directKg > 0) return s + directKg;
    return s + calculateBatchWeight(e.items);
  }, 0);

  // Group Hostel 99 batches by date
  const h99CountsByDate = {};
  live.forEach((e) => {
    if (isHostel99Client(e.client)) {
      const d = e.date || 'unknown';
      h99CountsByDate[d] = (h99CountsByDate[d] || 0) + 1;
    }
  });

  let nonH99Revenue = 0;
  let hostel99Revenue = 0;
  live.forEach((e) => {
    if (isHostel99Client(e.client)) {
      if (hasManualB2bAmount(e)) {
        hostel99Revenue += Number(e.manualAmount);
      } else if (e.date) {
        const count = Math.max(1, h99CountsByDate[e.date] || 1);
        hostel99Revenue += (HOSTEL_99_MONTHLY_REVENUE / getDaysInMonth(e.date)) / count;
      }
    } else {
      nonH99Revenue += calculateB2bBatchRevenue(e);
    }
  });

  const totalRevenue = Math.round(nonH99Revenue + hostel99Revenue);

  return {
    entries: live.length,
    kg: Math.round(totalKg * 100) / 100,
    clothes: live.reduce((s, e) => s + num(e.clothes), 0),
    verified: live.filter((e) => e.status === 'verified').length,
    totalRevenue,
    hostel99Revenue: Math.round(hostel99Revenue),
  };
}

/**
 * Pickup -> store receipt, delivery, walk-in, and financial collection numbers for [from, to].
 * Each order is counted once. Rewashes and test orders are left out.
 * Rider counts exclude walk-ins so Overview matches Orders -> Placed/Picked Up/Delivered 1-to-1.
 */
export function receiptTotals(rows, range) {
  const inRange = (d) => !!d && d >= range.from && d <= range.to;
  const live = rows.filter((r) => r.status !== 'cancelled' && !isCancelledOrder(r.order || {}) && !r.rewash?.isRewash && !isTestOrderLike(r));
  const riderLive = live.filter((r) => !isWalkInOrder(r.order || r));
  const walkInLive = live.filter((r) => isWalkInOrder(r.order || r));
  const picked = riderLive.filter((r) => {
    if (!r.pickedUp) return false;
    const o = r.order || {};
    const pMs = toDate(o.pickedUpAt || o.pickupCompletedAt || o.picked_up_at);
    const pDay = pMs ? istDay(pMs) : r.pickupDay;
    return inRange(pDay);
  });
  const isAtStoreOrBeyond = (r) => {
    if (r.receipt) return true;
    const p = classifyPipelineStage(r);
    return p === 'at_store' || p === 'ready' || p === 'out_for_delivery' || p === 'delivered';
  };
  const received = picked.filter(isAtStoreOrBeyond);
  const awaiting = picked.filter((r) => !isAtStoreOrBeyond(r));
  const mismatched = picked.filter((r) => r.receipt && r.bagDiff !== 0);
  const missingBags = mismatched.reduce((t, r) => t + (r.bagDiff < 0 ? -r.bagDiff : 0), 0);
  const todayRef = istDay(new Date());
  const deliveredCleanups = [];
  const delivered = [];
  for (let i = 0; i < riderLive.length; i += 1) {
    const r = riderLive[i];
    if (!r.isDelivered) continue;
    const dDay = actualDeliveredDayOf(r);
    if (!inRange(dDay)) continue;
    const o = r.order || {};
    const bDate = toDate(o.createdAt || o.orderTimestamp);
    const bDay = bDate ? istDay(bDate) : '';
    if (isManualBackdatedCleanupOrder(o, true, dDay, r.dropDay, bDay)) {
      deliveredCleanups.push(r);
    } else {
      delivered.push(r);
    }
  }
  const walkInsInRange = walkInLive.filter((r) => isRowInDateRange(r, range, todayRef));
  const walkInsDelivered = walkInLive.filter((r) => r.isDelivered && inRange(actualDeliveredDayOf(r)));
  const paidRows = getCollectedPaymentRows(rows, range);
  const collectedCash = 0;
  const collectedUpi = Math.round(paidRows.reduce((t, r) => t + (num(r.collectedAmountInRange ?? r.payment.amount)), 0));
  const collected = collectedUpi;
  const dueRows = live.filter((r) => {
    if (isSubscriptionRow(r)) return false;
    if (!isConfirmedUnpaidDue(r)) return false;
    if (r.isDelivered) return inRange(actualDeliveredDayOf(r));
    return isRowInDateRange(r, range, todayRef);
  });
  const due = Math.round(dueRows.reduce((t, r) => {
    const meta = r.partialMeta || getOrderPartialMeta(r.order || {}, { verification: r.verification });
    const dAmt = meta.hasExplicitSplitDue ? meta.amountDue : num(r.payment?.amount);
    return t + Math.max(0, dAmt);
  }, 0));
  let revenueRaw = 0;
  const revenueRows = [];
  for (const r of live) {
    if (isSubscriptionRow(r)) continue;
    const amt = r.payment?.amount !== undefined && r.payment?.amount !== null
      ? num(r.payment.amount)
      : num(r.order?.totalCost ?? r.order?.amount ?? 0);
    const meta = r.partialMeta || getOrderPartialMeta(r.order || {}, { verification: r.verification });
    const pStage = classifyPipelineStage(r);
    const defDay = r.isDelivered ? actualDeliveredDayOf(r) : (r.dropDay || r.pickupDay);
    if (meta.trips.length > 0 && !meta.prepaid) {
      const evs = getOrderRevenueEvents(r.order || {}, {
        total: amt,
        isEligible: isRevenueEligibleOrder(r),
        defaultRevDay: defDay,
        isDelivered: Boolean(r.isDelivered),
        isFinalReadyOrOfd: Boolean((pStage === 'ready' || pStage === 'out_for_delivery') && !meta.isPartDelivered),
        isFullyPaid: Boolean(r.payment?.isPaid),
        verification: r.verification,
      }).filter((e) => inRange(e.day));
      const sumEv = evs.reduce((s, e) => s + num(e.amount), 0);
      if (sumEv > 0) {
        revenueRaw += sumEv;
        revenueRows.push(r);
      }
      continue;
    }
    if (!isRevenueEligibleOrder(r)) continue;
    if (!inRange(defDay)) continue;
    revenueRaw += amt;
    revenueRows.push(r);
  }
  const revenue = Math.round(revenueRaw);
  let revDueRaw = 0;
  for (const r of revenueRows) {
    if (r.payment?.isPaid === true) continue;
    const meta = r.partialMeta || getOrderPartialMeta(r.order || {}, { verification: r.verification });
    const dAmt = meta.hasExplicitSplitDue ? meta.amountDue : num(r.payment?.amount);
    revDueRaw += Math.max(0, dAmt);
  }
  const revenueDue = Math.round(revDueRaw);
  const revenueCollected = Math.max(0, revenue - revenueDue);
  const nonRevenueCollected = collected - revenueCollected;
  return {
    pickedUp: picked.length,
    received: received.length,
    awaiting: awaiting.length,
    mismatched: mismatched.length,
    missingBags,
    delivered: delivered.length,
    walkInsTotal: walkInsInRange.length,
    walkInsDelivered: walkInsDelivered.length,
    collected,
    collectedUpi,
    collectedCash,
    collectedCount: paidRows.length,
    due,
    dueCount: dueRows.length,
    revenue,
    revenueDue,
    revenueCollected,
    nonRevenueCollected,
    revenueCount: revenueRows.length,
  };
}

/** Field-level diff for the correction history. */
export function diffLines(before, after) {
  const key = (l) => l.name;
  const b = new Map(before.map((l) => [key(l), l]));
  const changes = [];
  after.forEach((l) => {
    const old = b.get(key(l)) || { kg: 0, qty: 0 };
    const oldKg = Math.round(num(old.kg) * 100) / 100;
    const newKg = Math.round(num(l.kg) * 100) / 100;
    if (oldKg !== newKg) changes.push({ field: `${l.name} kg`, from: oldKg, to: newKg });
    if (num(old.qty) !== num(l.qty)) changes.push({ field: `${l.name} clothes`, from: num(old.qty), to: num(l.qty) });
  });
  return changes;
}

/** Compact table-safe stage label (full label kept for tooltip/drawer). */
export function formatCompactStage(rawStage) {
  const raw = String(rawStage || '').trim();
  if (!raw) return 'Pending';
  const low = raw.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (low.includes('cancel') && !/\b(not|never|un)\s*cancel/.test(low) && !/\buncancell?ed\b/.test(low)) return 'Cancelled';
  if (low.includes('delivered at next door') || low === 'delivered' || low === 'order delivered' || low === 'delivery completed' || low === 'completed') return 'Delivered';
  if (low === 'collected') return 'Collected';
  if (low.includes('ready for pickup') || low.includes('awaiting store pickup')) return 'Ready · Pickup';
  if (low.includes('out for delivery') || low.includes('delivery partner')) return 'Out for Deliv.';
  if (low.includes('ready for delivery') || low.includes('ready for dispatch') || low.includes('order ready') || low === 'ready') return 'Ready';
  if (low.includes('reached laundry') || low.includes('reached store') || low.includes('at store intake') || low.includes('store intake') || low === 'at store' || low === 'in store') return 'At Store';
  if (low.includes('tagging intake')) return 'Tagging';
  if (low.includes('sorting pre wash')) return 'Sorting';
  if (low.includes('in wash dry')) return 'Wash & Dry';
  if (low.includes('ready for finishing') || low.includes('in finishing')) return 'Finishing';
  if (low.includes('pre treating')) return 'Pre-treating';
  if (low.includes('sun drying')) return 'Sun Drying';
  if (low.includes('pickup partner assigned')) return 'Pickup · Assigned';
  if (low.includes('pickup partner') || low.includes('out for pickup')) return 'Pickup · On way';
  if (low.includes('picked up') || low.includes('order picked')) return 'Picked Up (Transit)';
  if (low.includes('washing')) return 'Washing';
  if (low.includes('drying')) return 'Drying';
  if (low.includes('ironing')) return 'Ironing';
  if (low.includes('folding')) return 'Folding';
  if (low.includes('processing')) return 'Processing';
  if (low.includes('rescheduled')) return 'Rescheduled';
  if (low.includes('placed')) return 'Placed';
  if (low.includes('pending')) return 'Pending';
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function anyTsToMs(raw) {
  if (!raw) return 0;
  if (typeof raw?.toMillis === 'function') {
    try {
      const m = raw.toMillis();
      return Number.isFinite(m) ? m : 0;
    } catch { return 0; }
  }
  if (typeof raw?.toDate === 'function') {
    try { return raw.toDate().getTime(); } catch { return 0; }
  }
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? 0 : raw.getTime();
  if (typeof raw?.seconds === 'number' && Number.isFinite(raw.seconds)) return raw.seconds * 1000;
  if (typeof raw?._seconds === 'number' && Number.isFinite(raw._seconds)) return raw._seconds * 1000;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
  const p = Date.parse(String(raw));
  return Number.isFinite(p) ? p : 0;
}

/**
 * Resolves who cancelled an order from live Customer, Rider, System, and Manager/Admin schemas.
 */
export function resolveCancellationAttribution(order = null, verification = null) {
  const o = order || {};
  const v = verification || {};
  const isCancelled = isCancelledOrder(o)
    || String(o.zoneStatus || '').toLowerCase().includes('cancel')
    || (String(o.rawStatus || '').toLowerCase().includes('cancel') && !/\b(not|never|un)\s*cancel/i.test(String(o.rawStatus || '')))
    || String(v.status || '').toLowerCase() === 'cancelled';
  if (!isCancelled) {
    return {
      isCancelled: false,
      actorType: 'none',
      badgeLabel: '',
      actorDisplay: '',
      reason: '',
      note: '',
      atMs: 0,
    };
  }

  const cancelHist = Array.isArray(v.history)
    ? [...v.history].reverse().find((h) => /cancel/i.test(String(h?.action || '')))
    : null;

  const cancelledBy = String(o.cancelledBy || '').trim();
  const cancelledByLow = cancelledBy.toLowerCase();
  const cancelledByRole = String(o.cancelledByRole || '').trim().toLowerCase();
  const cancelledByEmail = String(o.cancelledByEmail || cancelHist?.by || '').trim();
  const cancelledByName = String(o.cancelledByName || '').trim();
  const cancelledBySource = String(o.cancelledBySource || '').trim().toLowerCase();
  const riderCancelledBy = String(o.riderCancelledBy || '').trim();
  const reason = String(
    o.riderCancelReason
    || o.cancellationReason
    || o.cancelReason
    || cancelHist?.reason
    || o.cancellationReasonCode
    || '',
  ).trim().replace(/^Order cancelled\s*[-—–]\s*/i, '');
  const note = String(o.cancellationNote || '').trim();
  const atMs = anyTsToMs(o.cancelledAt || o.riderCancelledAt || cancelHist?.at || o.updatedAt);

  if (cancelledByLow === 'system' || o.highDemandArea?.cancelled === true || cancelledByRole === 'system') {
    return {
      isCancelled: true,
      actorType: 'system',
      badgeLabel: 'By System',
      actorDisplay: 'Automated system rule',
      reason: reason || (o.highDemandArea?.title ? String(o.highDemandArea.title) : ''),
      note,
      atMs,
    };
  }

  if (riderCancelledBy || o.riderCancelReason || cancelledByRole === 'rider') {
    return {
      isCancelled: true,
      actorType: 'rider',
      badgeLabel: 'By Rider',
      actorDisplay: String(o.riderName || o.pickupRiderName || o.deliveryRiderName || (riderCancelledBy.length > 18 ? 'Delivery Rider' : riderCancelledBy) || 'Delivery Rider'),
      reason,
      note,
      atMs,
    };
  }

  if (
    cancelledByLow === 'customer'
    || cancelledByRole === 'customer'
    || (o.userId && cancelledBy && cancelledBy === String(o.userId).trim())
    || (o.uid && cancelledBy && cancelledBy === String(o.uid).trim())
  ) {
    return {
      isCancelled: true,
      actorType: 'customer',
      badgeLabel: 'By Customer',
      actorDisplay: String(o.userName || o.customerName || 'Customer'),
      reason,
      note,
      atMs,
    };
  }

  if (cancelledByRole === 'admin' || cancelledByRole === 'developer') {
    return {
      isCancelled: true,
      actorType: 'admin',
      badgeLabel: cancelledByRole === 'developer' ? 'By Dev' : 'By Admin',
      actorDisplay: cancelledByName || cancelledByEmail || (cancelledByRole === 'developer' ? 'Developer' : 'Admin'),
      reason,
      note,
      atMs,
    };
  }

  if (
    cancelledByEmail
    || cancelledByName
    || cancelledByRole === 'manager'
    || cancelledBySource === 'manager_dashboard'
    || cancelHist
  ) {
    return {
      isCancelled: true,
      actorType: 'manager',
      badgeLabel: 'By Manager',
      actorDisplay: cancelledByName || cancelledByEmail || (cancelledBy.length > 20 ? 'Manager' : cancelledBy) || 'Manager',
      reason,
      note,
      atMs,
    };
  }

  if (cancelledBy && cancelledByLow !== 'unknown') {
    return {
      isCancelled: true,
      actorType: 'unknown',
      badgeLabel: 'Cancelled',
      actorDisplay: cancelledBy.length > 24 ? 'Recorded' : cancelledBy,
      reason,
      note,
      atMs,
    };
  }

  return {
    isCancelled: true,
    actorType: 'unknown',
    badgeLabel: 'Cancelled',
    actorDisplay: 'Not recorded',
    reason,
    note,
    atMs,
  };
}

/**
 * Turns raw backend audit JSON diffs (e.g. Service Breakdown JSON blobs or camelCase keys)
 * into plain human-readable text.
 */
export function humanizeAuditSummary(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return '';
  let out = txt;
  // Clean up Per-Kg Details JSON blobs (ASCII `->` or Unicode `→`, complete or truncated)
  out = out.replace(/Per-Kg Details\s*\([^)]*(?:->|→)\s*(\{[^)]*)\)/gi, (_, jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      const parts = Object.entries(parsed || {})
        .filter(([, v]) => v && typeof v === 'object' && (num(v.weight ?? v.kg) > 0 || num(v.count ?? v.qty) > 0))
        .map(([k, v]) => {
          const wt = num(v.weight ?? v.kg);
          const cnt = num(v.count ?? v.qty);
          return `${cleanServiceName(k)} ${[wt > 0 ? `${Math.round(wt * 100) / 100} kg` : '', cnt > 0 ? `${cnt} pcs` : ''].filter(Boolean).join(', ')}`.trim();
        });
      return parts.length ? `Per-kg details: ${parts.join(' · ')}` : 'Per-kg details updated';
    } catch {
      return 'Per-kg details updated';
    }
  });
  // Replace `Service Breakdown (... -> / → {...})` including backend-truncated `…` JSON blobs
  out = out.replace(/Service Breakdown\s*\([^)]*(?:->|→)\s*(\{[^)]*)\)/gi, (_, jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      const parts = [];
      for (const [k, v] of Object.entries(parsed || {})) {
        if (!v || typeof v !== 'object') continue;
        const kg = num(v.kg);
        const qty = num(v.qty ?? v.count ?? v.pieces);
        if (kg > 0 || qty > 0) {
          const label = cleanServiceName(k);
          const detail = [kg > 0 ? `${Math.round(kg * 100) / 100} kg` : '', qty > 0 ? `${qty} pc${qty === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
          parts.push(`${label} ${detail}`);
        }
      }
      return parts.length ? `Service breakdown updated: ${parts.join(' · ')}` : 'Service breakdown updated';
    } catch {
      return 'Service breakdown updated';
    }
  });
  // Generic inline JSON object fallback (complete or truncated with `…`) so raw braces never leak
  out = out.replace(/\{[^{}]*"(?:dry_clean|only_iron|wash_fold|wash_iron|iron|shoes|kg|qty|count|weight)"[^)]*/gi, (blob) => {
    try {
      const parsed = JSON.parse(blob);
      const parts = Object.entries(parsed || {})
        .filter(([, v]) => v && (typeof v === 'object' ? (num(v.kg ?? v.weight) > 0 || num(v.qty ?? v.count) > 0) : num(v) > 0))
        .map(([k, v]) => {
          if (typeof v === 'object') {
            return `${cleanServiceName(k)} ${[num(v.kg ?? v.weight) > 0 ? `${v.kg ?? v.weight}kg` : '', num(v.qty ?? v.count) > 0 ? `${v.qty ?? v.count}pcs` : ''].filter(Boolean).join(' ')}`.trim();
          }
          return `${cleanServiceName(k)}: ${v}`;
        });
      return parts.length ? parts.join(', ') : 'updated';
    } catch {
      return 'updated';
    }
  });
  // Catch any remaining truncated Service Breakdown / Per-Kg Details ending with `…` or `)`
  out = out.replace(/Service Breakdown\s*\([^)]*$/gi, 'Service breakdown updated');
  out = out.replace(/Service Breakdown\s*\(\s*[—-]\s*(?:->|→)\s*updated\s*\)?/gi, 'Service breakdown updated');
  out = out.replace(/Per-Kg Details\s*\([^)]*$/gi, 'Per-kg details updated');
  const keyReplacements = [
    [/\bzoneStatus\b/g, 'Zone status'],
    [/\bjuteBagsDelivered\b/g, 'Bags delivered flag'],
    [/\bdeliveredJuteBagIds\b/g, 'Delivered bags'],
    [/\bpendingJuteBagIds\b/g, 'Pending bags'],
    [/\breadyBagIds\b/g, 'Ready bags'],
    [/\bmanual_rack_inspection\b/g, 'Manual rack release (Floor & Bags)'],
    [/\bconflict_bag_reassigned\b/g, 'Bag conflict reassigned'],
    [/\bmanager_dashboard\b/g, 'Manager Dashboard'],
    [/\badmin_portal\b/g, 'Admin Portal'],
    [/\bpaymentDoneOnDelivery\b/g, 'Paid on delivery'],
    [/\bpaymentStatus\b/g, 'Payment status'],
    [/\bamountDue\b/g, 'Amount due'],
  ];
  for (const [re, rep] of keyReplacements) out = out.replace(re, rep);
  // Collapse noisy array diffs like `[a,b] -> []`
  out = out.replace(/\s*\(—\s*(?:->|→)\s*\[\s*\]\)/g, ' (none)');
  // Strip any leftover unmatched JSON truncation markers
  out = out.replace(/\{\s*"[^"]+"\s*:[^)]*…/g, 'updated');
  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Produces a single-place bag lifecycle summary for an order:
 * total unique bags ever assigned, currently active bags (with rack slots), and released/delivered bags.
 */
export function buildOrderBagLifecycleSummary(row, bagEvents = []) {
  const o = row?.order || row || {};
  const isClosed = Boolean(row?.isDelivered || isOrderClosed(o.status) || isOrderClosed(o.zoneStatus) || isCancelledOrder(o));
  const map = new Map();

  const normCode = (raw) => String(raw || '').trim().toUpperCase();
  const ensure = (rawCode) => {
    const code = normCode(rawCode);
    if (!code || code === 'NULL' || code === 'UNDEFINED') return null;
    if (!map.has(code)) {
      map.set(code, {
        code,
        status: 'active',
        slot: '',
        assignedAtMs: 0,
        releasedAtMs: 0,
        releaseReason: '',
        actor: '',
        eventsCount: 0,
      });
    }
    return map.get(code);
  };

  const activeSet = new Set();
  const orderBagEntries = Array.isArray(o.bags) ? o.bags : [];
  orderBagEntries.forEach((b) => {
    const code = normCode(typeof b === 'string' ? b : (b?.short_code || b?.bagCode || b?.bag_code || b?.bagId || b?.bag_id || b?.id));
    if (!code) return;
    const item = ensure(code);
    if (b && typeof b === 'object' && (b.slot_id || b.slotId)) {
      item.slot = normCode(b.slot_id || b.slotId);
    }
    if (!isClosed) activeSet.add(code);
  });
  (Array.isArray(o.juteBagIds) ? o.juteBagIds : []).forEach((id) => {
    const item = ensure(id);
    if (item && !isClosed) activeSet.add(item.code);
  });
  (Array.isArray(o.readyBagIds) ? o.readyBagIds : []).forEach((id) => {
    const item = ensure(id);
    if (item && !isClosed) activeSet.add(item.code);
  });
  (Array.isArray(o.pendingJuteBagIds) ? o.pendingJuteBagIds : []).forEach((id) => {
    const item = ensure(id);
    if (item && !isClosed) activeSet.add(item.code);
  });
  (Array.isArray(o.deliveryJuteBagIds) ? o.deliveryJuteBagIds : []).forEach((id) => {
    const item = ensure(id);
    if (item && !isClosed) activeSet.add(item.code);
  });
  (Array.isArray(o.receivedJuteBagIds) ? o.receivedJuteBagIds : []).forEach((id) => {
    ensure(id);
  });
  (Array.isArray(o.deliveredJuteBagIds) ? o.deliveredJuteBagIds : []).forEach((id) => {
    const item = ensure(id);
    if (item) {
      item.status = 'delivered';
      if (!item.releaseReason) item.releaseReason = o.deliveredReason === 'manual_rack_inspection' ? 'Manual rack release' : 'Delivered';
      if (!item.actor && o.deliveredMarkedBy) item.actor = String(o.deliveredMarkedBy);
      const dMs = anyTsToMs(o.deliveredAt || o.deliveredMarkedAt || o.completedAt);
      if (dMs > 0) item.releasedAtMs = Math.max(item.releasedAtMs, dMs);
    }
  });

  // Walk bag assignment history chronologically
  const sortedBagEvents = [...(bagEvents || [])].sort(
    (a, b) => anyTsToMs(a?.timestamp || a?.at) - anyTsToMs(b?.timestamp || b?.at),
  );
  sortedBagEvents.forEach((ev) => {
    const code = normCode(ev?.bag_code || ev?.short_code || ev?.bag_id);
    if (!code) return;
    const item = ensure(code);
    if (!item) return;
    item.eventsCount += 1;
    const ts = anyTsToMs(ev?.timestamp || ev?.at);
    const evName = String(ev?.event || ev?.action || '').toLowerCase();
    const who = String(ev?.worker_name || ev?.actor_name || ev?.by || '').trim();
    if (ev?.slot_id) item.slot = normCode(ev.slot_id);
    if (/assign|attach|scan|receive|pickup|pick_up|place|bind|add/.test(evName) && !/unassign|release|detach|free|clear|remove|deliver/.test(evName)) {
      if (!item.assignedAtMs && ts > 0) item.assignedAtMs = ts;
      if (ts >= item.releasedAtMs && !isClosed && !activeSet.has(code)) {
        item.status = 'active';
      }
    } else if (/unassign|release|detach|free|clear|remove|conflict_bag_reassigned|marked_delivered|delivered/.test(evName)) {
      if (ts > 0) item.releasedAtMs = Math.max(item.releasedAtMs, ts);
      item.status = /deliver/.test(evName) ? 'delivered' : 'released';
      item.releaseReason = humanizeAuditSummary(ev?.reason || evName.replace(/_/g, ' '));
      if (who) item.actor = who;
      activeSet.delete(code);
    }
  });

  const allBags = [...map.values()].map((item) => {
    if (activeSet.has(item.code) && !isClosed) {
      return { ...item, status: 'active' };
    }
    if (isClosed && item.status === 'active') {
      return {
        ...item,
        status: isCancelledOrder(o) ? 'released' : 'delivered',
        releaseReason: item.releaseReason || (isCancelledOrder(o) ? 'Order cancelled' : (o.deliveredReason === 'manual_rack_inspection' ? 'Manual rack release' : 'Delivered')),
      };
    }
    return item;
  });

  const activeBags = allBags.filter((b) => b.status === 'active');
  const releasedBags = allBags.filter((b) => b.status !== 'active');

  return {
    totalEverAssigned: allBags.length,
    activeCount: activeBags.length,
    releasedCount: releasedBags.length,
    activeBags,
    releasedBags,
    bags: allBags,
  };
}

function inferStatusFromTimelineEvent(ev, currentStatus) {
  const t = String(ev?.title || '').toLowerCase();
  const d = String(ev?.detail || '').toLowerCase();
  const diffMatch = d.match(/\bstatus\s*\([^)]*(?:->|→)\s*([^)]+)\)/);
  if (diffMatch) {
    const target = diffMatch[1].trim();
    if (/cancel/.test(target)) return 'Cancelled';
    if (/delivered/.test(target)) return 'Delivered';
    if (/out for delivery/.test(target)) return 'Out for Delivery';
    if (/ready for delivery|ready/.test(target)) return 'Ready';
    if (/processing|washing|ironing/.test(target)) return 'Processing';
    if (/reached laundry|reached store/.test(target)) return 'At Store';
    if (/order picked up|picked up/.test(target)) return 'Picked Up';
    if (/pickup partner on the way|on the way/.test(target)) return 'Pickup En Route';
  }
  if (/order cancelled|cancelled \(/.test(t)) return 'Cancelled';
  if (/^order delivered$|marked delivered|delivered_from_rack|delivered at next door/.test(t) || /status set to "?delivered"?/.test(d)) return 'Delivered';
  if (/part delivery trip/.test(t)) return 'Part Delivered';
  if (/out for delivery/.test(t) || /status set to "?out for delivery"?/.test(d)) return 'Out for Delivery';
  if (/ready for delivery|order ready/.test(t) || /status set to "?ready for delivery"?/.test(d)) return 'Ready';
  if (/processing|washing|ironing/.test(t) || /status set to "?processing"?/.test(d)) return 'Processing';
  if (/received at dark store|reached laundry|reached store/.test(t) || /status set to "?reached laundry/.test(d)) return 'At Store';
  if (/order picked up/.test(t) || /status set to "?order picked up"?/.test(d)) return 'Picked Up';
  if (/order placed|walk-in order created/.test(t)) return 'Placed';
  return currentStatus || 'Placed';
}

function extractBagCodesFromText(text) {
  const out = [];
  const re = /\b([A-Z]{2,4}[A-Z0-9]{1,4})\b/g;
  const src = String(text || '').toUpperCase();
  let m;
  while ((m = re.exec(src)) !== null) {
    const tok = m[1];
    if (/^(UPI|COD|IST|PDF|CSV|B2B|B2C|MOV|SLA|OTP|UID|API|AND|THE|FOR|NOT|WAS|HAS|ARE|ALL|NEW|DUE|LOW|OFF|DAY|MIN|MAX|YES|NOW)$/.test(tok)) continue;
    if (tok.length === 4 || /^BAG/.test(tok)) out.push(tok);
  }
  return out;
}

/**
 * Merges order lifecycle milestones, verification/edit history, contact attempts,
 * bag_assignment_history events, staff activity entries, and cancellation attribution
 * into a single chronological audit trail (newest first), enriched with:
 * - human-readable summaries (zero raw JSON blobs)
 * - accurate manual delivery actor attribution (never blaming stale riders for manager rack releases)
 * - running order status & transition (`Ready → Delivered`)
 * - running remaining/active bags snapshot at each event
 */
export function buildOrderActivityTimeline(row, extra = {}) {
  const { bagEvents = [], staffEvents = [] } = extra || {};
  const o = row?.order || {};
  const v = row?.verification || {};
  const events = [];
  const seen = new Set();

  // Pre-index manager/staff manual delivery events to fix stale-rider audit logs colliding within ±15s
  const staffDeliveryEvents = (staffEvents || []).filter((ev) => {
    const a = `${ev?.action || ''} ${ev?.details || ''}`.toLowerCase();
    return /delivered|rack_inspection|marked_delivered|walkin_collected|walkin_marked_collected/.test(a);
  }).map((ev) => ({
    atMs: anyTsToMs(ev?.atMs || ev?.timestamp || ev?.createdAt),
    actorLabel: String(ev?.byName || ev?.by || 'Store manager').trim(),
    actorRole: /admin|dev/i.test(String(ev?.byRole || '')) ? 'Admin' : 'Manager',
    action: String(ev?.action || ''),
    details: String(ev?.details || ''),
  }));

  const manualDeliveryActor = String(
    o.deliveredMarkedByName || o.deliveredMarkedBy || o.deliveredBy || '',
  ).trim();
  const isManualDelivery = Boolean(
    o.deliveredReason === 'manual_rack_inspection'
    || o.deliveredReason === 'conflict_bag_reassigned'
    || o.deliveredReason === 'manual_status_change'
    || (manualDeliveryActor && !/rider/i.test(String(o.deliveredMarkedByRole || ''))),
  );

  const pushEvent = ({
    id,
    atMs,
    title,
    detail = '',
    actorRole = 'System',
    actorLabel = '',
    tone = 'neutral',
    bagDelta = null, // { add?: string[], remove?: string[], clearAll?: boolean }
  }) => {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return;
    const msNum = Number(atMs) || 0;
    const cleanDetail = humanizeAuditSummary(detail);
    const normDetail = cleanDetail.toLowerCase();
    const bucketKey = msNum > 0
      ? `${Math.floor(msNum / 5000)}|${cleanTitle.toLowerCase()}|${normDetail}`
      : `noidx|${id || events.length}|${cleanTitle.toLowerCase()}|${normDetail}`;
    if (seen.has(bucketKey)) return;
    seen.add(bucketKey);
    events.push({
      id: id || `${events.length}_${bucketKey}`,
      atMs: msNum,
      title: cleanTitle,
      detail: cleanDetail,
      actorRole,
      actorLabel: String(actorLabel || '').trim(),
      tone,
      bagDelta,
    });
  };

  // 1. Order placed
  const createdMs = anyTsToMs(o.createdAt || o.orderTimestamp || row?.createdAt);
  const walkIn = isWalkInOrder(o);
  if (createdMs > 0) {
    pushEvent({
      id: 'milestone_created',
      atMs: createdMs,
      title: walkIn ? 'Walk-in order created at store' : 'Order placed',
      detail: o.leadSource ? `Source: ${cleanServiceName(o.leadSource)}` : '',
      actorRole: walkIn ? 'Manager' : 'Customer',
      actorLabel: walkIn
        ? String(o.createdByEmail || o.createdBy || 'Store counter')
        : String(row?.customer || o.userName || 'Customer'),
      tone: 'blue',
    });
  }

  // 2. Picked up
  const zt = o.zoneTimes && typeof o.zoneTimes === 'object' ? o.zoneTimes : null;
  const pickedFromZone = zt
    ? (zt['order picked up'] || zt['Order Picked Up'] || zt['picked up'] || zt.picked_up)
    : null;
  const pickedMs = anyTsToMs(
    o.pickedUpAt || o.actualPickedUpAt || o.pickupCompletedAt || o.picked_up_at || pickedFromZone,
  );
  if (pickedMs > 0) {
    const pickupRiderActor = String(o.pickupRiderName || o.riderName || 'Pickup rider').trim();
    pushEvent({
      id: 'milestone_picked',
      atMs: pickedMs,
      title: 'Order picked up',
      detail: o.pickupRiderName ? `Rider: ${o.pickupRiderName}` : (pickupRiderActor !== 'Pickup rider' ? `Rider: ${pickupRiderActor}` : ''),
      actorRole: 'Rider',
      actorLabel: pickupRiderActor,
      tone: 'blue',
    });
  }

  // 3. Reached store & receipt
  const storeMs = anyTsToMs(o.reachedStoreAt || o.reachedLaundryAt || v.storeReceipt?.at);
  if (storeMs > 0) {
    const bagTxt = v.storeReceipt?.bags != null ? `${v.storeReceipt.bags} bag(s) received` : '';
    pushEvent({
      id: 'milestone_store',
      atMs: storeMs,
      title: 'Received at dark store',
      detail: bagTxt,
      actorRole: 'Staff',
      actorLabel: String(v.storeReceipt?.by || 'Store team'),
      tone: 'neutral',
    });
  }

  // 4. Verification & edit history
  const rawHist = [
    ...(Array.isArray(v.history) ? v.history : []),
    ...(Array.isArray(o.editHistory) ? o.editHistory : []),
  ];
  rawHist.forEach((h, idx) => {
    if (!h || typeof h !== 'object') return;
    const atMs = anyTsToMs(h.at || h.timestamp || h.createdAt);
    const act = String(h.action || h.field || 'updated').trim();
    if (/^(cancel_order|order_cancelled|cancelled)$/i.test(act)) return; // Handled authoritatively by cancellation block below
    const changeTxt = Array.isArray(h.changes) && h.changes.length > 0
      ? h.changes.map((c) => `${c.field}: ${c.from} → ${c.to}`).join(', ')
      : '';
    const detail = [h.reason || h.note || '', changeTxt].filter(Boolean).join(' · ');
    const who = String(h.by || h.updatedBy || h.actorEmail || h.actor || '').trim();
    pushEvent({
      id: `hist_${idx}_${atMs}`,
      atMs,
      title: cleanServiceName(act),
      detail,
      actorRole: /admin/i.test(who) ? 'Admin' : who ? 'Manager' : 'Staff',
      actorLabel: who || 'Manager',
      tone: /verify|paid|payment/i.test(act) ? 'ok' : 'neutral',
    });
  });

  // 5. Contact attempt logs
  if (Array.isArray(o.contactAttemptLogs)) {
    o.contactAttemptLogs.forEach((log, idx) => {
      pushEvent({
        id: `contact_${idx}`,
        atMs: anyTsToMs(log?.at || log?.timestamp),
        title: `Contact attempt: ${cleanServiceName(log?.outcome || log?.channel || 'Attempt')}`,
        detail: String(log?.note || log?.reason || ''),
        actorRole: 'Staff',
        actorLabel: String(log?.by || log?.actor || 'Team'),
        tone: 'warn',
      });
    });
  }

  // 6. Bag assignment history
  (bagEvents || []).forEach((ev, idx) => {
    const evName = String(ev?.event || ev?.action || 'bag_update').trim();
    const move = ev?.previous_slot_id && ev?.slot_id
      ? `${ev.previous_slot_id} → ${ev.slot_id}`
      : (ev?.slot_id ? `Rack ${ev.slot_id}` : '');
    const code = String(ev?.bag_code || ev?.short_code || ev?.bag_id || '').trim().toUpperCase();
    const rawWho = String(ev?.worker_name || ev?.actor_name || ev?.actor_id || ev?.by || '').trim();
    const looksLikeUid = /^[A-Za-z0-9_-]{20,}$/.test(rawWho) && !rawWho.includes('@');
    const lowEv = evName.toLowerCase();
    let actorRole = ev?.rider_id ? 'Rider' : (/marked_delivered|manual_rack/.test(lowEv) ? 'Manager' : 'Staff');
    let actorLabel = rawWho || 'Store floor';
    if (looksLikeUid) {
      if (lowEv.includes('marked_delivered') && manualDeliveryActor) {
        actorRole = /admin|dev/i.test(String(o.deliveredMarkedByRole || '')) ? 'Admin' : 'Manager';
        actorLabel = manualDeliveryActor;
      } else if (o.pickupRiderId && rawWho === o.pickupRiderId && o.pickupRiderName) {
        actorRole = 'Rider';
        actorLabel = String(o.pickupRiderName).trim();
      } else if (o.deliveryRiderId && rawWho === o.deliveryRiderId && o.deliveryRiderName) {
        actorRole = 'Rider';
        actorLabel = String(o.deliveryRiderName).trim();
      } else {
        actorLabel = 'Store floor';
      }
    } else if (rawWho.length > 28) {
      actorLabel = 'Store floor';
    }
    const isRemoval = /unassign|release|detach|free|clear|remove|marked_delivered|delivered|conflict_bag_reassigned/.test(lowEv);
    const isAdd = /assign|attach|scan|receive|bind|add/.test(lowEv) && !isRemoval;
    const bagDelta = code ? (isRemoval ? { remove: [code] } : (isAdd ? { add: [code] } : null)) : null;
    pushEvent({
      id: `bag_${ev?.id || idx}`,
      atMs: anyTsToMs(ev?.timestamp || ev?.at),
      title: `${cleanServiceName(evName)}${code ? ` · ${code}` : ''}`,
      detail: [move, ev?.cloth_count ? `${ev.cloth_count} pcs` : '', ev?.reason ? String(ev.reason) : ''].filter(Boolean).join(' · '),
      actorRole,
      actorLabel,
      tone: /delivered/.test(lowEv) ? 'ok' : (isRemoval ? 'warn' : 'neutral'),
      bagDelta,
    });
  });

  // 7. Staff activity entries (with stale-rider collision fix!)
  (staffEvents || []).forEach((ev, idx) => {
    const atMs = anyTsToMs(ev?.atMs || ev?.timestamp || ev?.createdAt);
    const rawAction = String(ev?.action || 'Activity');
    const rawDetail = String(ev?.details || '');
    const roleRaw = String(ev?.byRole || '').toLowerCase();
    let actorRole = roleRaw === 'admin' || roleRaw === 'developer' ? 'Admin' : roleRaw === 'rider' ? 'Rider' : 'Manager';
    let actorLabel = String(ev?.byName || ev?.by || actorRole).trim();

    // Fix stale rider attribution on order_edited when a manager marked delivered within ±15s
    const isOrderEdited = /order[_\s]*edited/i.test(rawAction);
    const mentionsDelivered = /delivered/i.test(rawDetail);
    if (isOrderEdited && actorRole === 'Rider') {
      const collidingStaff = staffDeliveryEvents.find(
        (se) => se.atMs > 0 && atMs > 0 && Math.abs(se.atMs - atMs) <= 15000 && !/order[_\s]*edited/i.test(se.action),
      );
      if (collidingStaff) {
        // Re-attribute to real manager actor or drop exact duplicate status line
        if (mentionsDelivered) return;
        actorRole = collidingStaff.actorRole;
        actorLabel = collidingStaff.actorLabel;
      } else if (mentionsDelivered && isManualDelivery && manualDeliveryActor) {
        actorRole = /admin/i.test(String(o.deliveredMarkedByRole || '')) ? 'Admin' : 'Manager';
        actorLabel = manualDeliveryActor;
      }
    }

    const bagDelta = /delivered|rack_inspection|marked_delivered|walkin_collected|cancel/i.test(`${rawAction} ${rawDetail}`)
      ? { clearAll: true }
      : null;

    pushEvent({
      id: `staff_${ev?.id || idx}`,
      atMs,
      title: cleanServiceName(rawAction),
      detail: rawDetail,
      actorRole,
      actorLabel,
      tone: /cancel/i.test(rawAction) ? 'danger' : (/delivered/i.test(rawAction) ? 'ok' : 'neutral'),
      bagDelta,
    });
  });

  // 7b. Part delivery trips
  const partialMeta = getOrderPartialMeta(o, { verification: v });
  partialMeta.trips.forEach((trip) => {
    const bagCodesTrip = trip.bagIds.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean);
    const bagTxt = bagCodesTrip.length ? bagCodesTrip.join(', ') : `${trip.bags.length} bag(s)`;
    const payTxt = trip.amountPaid > 0 || trip.amountLeft > 0
      ? `Paid ₹${fmtInrPlain(trip.amountPaid)} · Left ₹${fmtInrPlain(trip.amountLeft)}`
      : '';
    pushEvent({
      id: `partial_trip_${trip.index}`,
      atMs: trip.atMs,
      title: `Part delivery trip ${trip.index + 1}${bagTxt ? ` · ${bagTxt}` : ''}`,
      detail: [trip.reasonText, trip.note, payTxt, trip.handedTo ? `To: ${trip.handedTo}` : ''].filter(Boolean).join(' · '),
      actorRole: 'Rider',
      actorLabel: trip.riderId && trip.riderId.length <= 20 ? trip.riderId : 'Delivery rider',
      tone: 'warn',
      bagDelta: bagCodesTrip.length ? { remove: bagCodesTrip } : null,
    });
  });

  // 8. Payment recorded
  const paidMs = anyTsToMs(o.paidAt || o.paymentUpdatedAt || o.paymentCollectedAt || v.payment?.updatedAt || v.payment?.at);
  if (paidMs > 0 && row?.payment?.isPaid) {
    pushEvent({
      id: 'milestone_paid',
      atMs: paidMs,
      title: `Payment recorded · ₹${Math.round(num(row.payment.amount)).toLocaleString('en-IN')}`,
      detail: `${row.payment.methodLabel || 'UPI'}${row.payment.paymentId ? ` · ${row.payment.paymentId}` : ''}${o.paymentResolutionNote ? ` · ${o.paymentResolutionNote}` : ''}`,
      actorRole: (o.paymentCollectedBy || o.paymentUpdatedBy) ? 'Manager' : 'System',
      actorLabel: String(o.paymentCollectedByName || o.paymentCollectedBy || o.paymentUpdatedBy || 'Payment gateway'),
      tone: 'ok',
    });
  }

  // 9. Delivered OR Cancelled (accurate manual staff attribution!)
  const deliveredMs = anyTsToMs(o.deliveredAt || o.deliveredMarkedAt || o.completedAt || o.actualDeliveredAt);
  if (row?.isDelivered || deliveredMs > 0) {
    const paymentNote = o.deliveredUnpaidConfirmed
      ? `Delivered unpaid: ${o.deliveredUnpaidReason || 'Pay later'}`
      : (o.paymentResolutionNote ? String(o.paymentResolutionNote) : '');
    let delRole = walkIn ? 'Staff' : 'Rider';
    let delActor = walkIn ? 'Store counter' : String(o.deliveryRiderName || o.riderName || 'Delivery rider');
    let delDetail = o.deliveryRiderName ? `Delivered by ${o.deliveryRiderName}` : (walkIn ? 'Collected at store' : '');
    if (isManualDelivery) {
      delRole = /admin|dev/i.test(String(o.deliveredMarkedByRole || '')) ? 'Admin' : 'Manager';
      delActor = manualDeliveryActor || 'Store staff';
      const reasonTxt = o.deliveredReason === 'manual_rack_inspection'
        ? 'Manually marked delivered from Floor & Bags rack release'
        : o.deliveredReason === 'conflict_bag_reassigned'
          ? 'Marked delivered after bag conflict reassignment'
          : o.deliveredReason === 'manual_status_change'
            ? 'Manually set to Delivered'
            : `Manually marked delivered${o.deliveredReason ? ` (${o.deliveredReason})` : ''}`;
      delDetail = [reasonTxt, paymentNote].filter(Boolean).join(' · ');
    } else if (paymentNote) {
      delDetail = [delDetail, paymentNote].filter(Boolean).join(' · ');
    }
    pushEvent({
      id: 'milestone_delivered',
      atMs: deliveredMs,
      title: 'Order delivered',
      detail: delDetail,
      actorRole: delRole,
      actorLabel: delActor,
      tone: o.deliveredUnpaidConfirmed ? 'warn' : 'ok',
      bagDelta: { clearAll: true },
    });
  }

  const cancelAttr = resolveCancellationAttribution(o, v);
  if (cancelAttr.isCancelled) {
    const roleMap = {
      customer: 'Customer',
      manager: 'Manager',
      admin: 'Admin',
      rider: 'Rider',
      system: 'System',
      unknown: 'System',
    };
    pushEvent({
      id: 'milestone_cancelled',
      atMs: cancelAttr.atMs,
      title: `Order cancelled (${cancelAttr.badgeLabel})`,
      detail: [cancelAttr.reason, cancelAttr.note].filter(Boolean).join(' · '),
      actorRole: roleMap[cancelAttr.actorType] || 'System',
      actorLabel: cancelAttr.actorDisplay,
      tone: 'danger',
      bagDelta: { clearAll: true },
    });
  }

  // Forward chronological pass to attach status-at-event, statusTransition, and remaining bags snapshot
  const asc = [...events].sort((a, b) => (a.atMs || 0) - (b.atMs || 0));
  let runningStatus = 'Placed';
  const runningBags = new Set();

  const annotatedAsc = asc.map((ev) => {
    const prevStatus = runningStatus;
    const nextStatus = inferStatusFromTimelineEvent(ev, prevStatus);
    runningStatus = nextStatus;

    if (ev.bagDelta?.clearAll) {
      runningBags.clear();
    } else {
      (ev.bagDelta?.add || []).forEach((c) => runningBags.add(c));
      (ev.bagDelta?.remove || []).forEach((c) => runningBags.delete(c));
      if (!ev.bagDelta && /bag/i.test(ev.title)) {
        const codes = extractBagCodesFromText(`${ev.title} ${ev.detail}`);
        if (/unassign|release|remove|free|clear/i.test(ev.title)) {
          codes.forEach((c) => runningBags.delete(c));
        } else if (/assign|attach|scan|receive/i.test(ev.title)) {
          codes.forEach((c) => runningBags.add(c));
        }
      }
    }

    const { bagDelta: _unused, ...rest } = ev;
    void _unused;
    return {
      ...rest,
      statusAtEvent: nextStatus,
      statusTransition: prevStatus !== nextStatus ? `${prevStatus} → ${nextStatus}` : null,
      activeBagsCount: runningBags.size,
      activeBagCodes: [...runningBags],
    };
  });

  // Return newest first for Activity Log display
  return annotatedAsc.sort((a, b) => (b.atMs || 0) - (a.atMs || 0));
}
