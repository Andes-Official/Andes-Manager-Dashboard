import { getOrderPartialMeta } from './partialDelivery.js';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const KG_SERVICE_KEYWORDS = [
  'wash & fold',
  'wash and fold',
  'wash & iron',
  'wash and iron',
  'wash & steam iron',
  'wash and steam iron',
  'wash & fold + iron',
  'wash and fold + iron',
  'wash & dry',
  'wash and dry',
  'wash fold',
  'wash iron',
];

const SNAKE_NAMES = {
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

const toNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

const round2 = (v) => Math.round(toNum(v) * 100) / 100;

export function formatRs(amount) {
  const n = round2(amount);
  const abs = Math.abs(n);
  const fixed = abs.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const formattedInt = Number(intPart || '0').toLocaleString('en-IN');
  return `${n < 0 ? '- ' : ''}Rs. ${formattedInt}.${decPart}`;
}

export function formatRsPlain(amount) {
  const n = Math.max(0, round2(amount));
  const fixed = n.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  return `${Number(intPart || '0').toLocaleString('en-IN')}.${decPart}`;
}

function isKgServiceName(name = '') {
  const norm = String(name || '').toLowerCase().replace(/_/g, ' ').trim();
  if (!norm) return false;
  return KG_SERVICE_KEYWORDS.some((kw) => norm.includes(kw));
}

function humanizeBillServiceName(raw = '') {
  let k = String(raw || '').trim();
  if (!k) return 'Laundry Service';
  if (k.toLowerCase().endsWith('_piece')) k = k.slice(0, -6);
  if (k.startsWith('Iron_')) {
    const last = k.lastIndexOf('_');
    if (last > 4) k = k.slice(5, last) || 'Iron';
  }
  k = k.replace(/_(regular|instant|premium|express|deal)$/i, '').trim();
  const snakeHit = SNAKE_NAMES[k.toLowerCase().replace(/\s+/g, '_')];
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

function parseTimestampMs(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? val * 1000 : val;
  }
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isFinite(t) && t > 0 ? t : 0;
  }
  if (typeof val === 'object') {
    if (typeof val.toMillis === 'function') {
      try {
        const m = val.toMillis();
        return Number.isFinite(m) && m > 0 ? m : 0;
      } catch {
        return 0;
      }
    }
    if (typeof val.toDate === 'function') {
      try {
        const d = val.toDate();
        const t = d?.getTime?.();
        return Number.isFinite(t) && t > 0 ? t : 0;
      } catch {
        return 0;
      }
    }
    const sec = typeof val.seconds === 'number' ? val.seconds : (typeof val._seconds === 'number' ? val._seconds : NaN);
    if (Number.isFinite(sec) && sec > 0) {
      const ns = typeof val.nanoseconds === 'number' ? val.nanoseconds : (typeof val._nanoseconds === 'number' ? val._nanoseconds : 0);
      return sec * 1000 + Math.floor(ns / 1e6);
    }
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const p = Date.parse(`${s}T00:00:00+05:30`);
      return Number.isFinite(p) ? p : 0;
    }
    const p = Date.parse(s);
    return Number.isFinite(p) && p > 0 ? p : 0;
  }
  return 0;
}

export function formatIstParts(ms) {
  if (!Number.isFinite(ms) || ms <= 0) {
    return { dateStr: '-', timeStr: '-', combined: '-' };
  }
  const ist = new Date(ms + 5.5 * 3600 * 1000);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mon = MONTHS_SHORT[ist.getUTCMonth()] || 'Jan';
  const yyyy = ist.getUTCFullYear();
  let hh = ist.getUTCHours();
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = hh >= 12 ? 'pm' : 'am';
  hh = hh % 12;
  if (hh === 0) hh = 12;
  const hhStr = String(hh).padStart(2, '0');
  const dateStr = `${dd} ${mon} ${yyyy}`;
  const timeStr = `${hhStr}:${mm} ${ampm}`;
  return { dateStr, timeStr, combined: `${dateStr} ${timeStr}` };
}

function formatBillPhone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '-';
  const digits = s.replace(/\D/g, '');
  if (!digits || digits.length < 7) return '-';
  if (/^(\d)\1+$/.test(digits)) return '-';
  if (digits.length === 10) return `+91 ${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2)}`;
  if (s.startsWith('+')) return s;
  return `+${digits}`;
}

function formatStatusUpper(raw = '') {
  const s = String(raw || 'Pending').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!s) return 'PENDING';
  if (s.includes('cancel')) return 'CANCELLED';
  if (s.includes('delivered at next door') || s === 'delivered') return 'DELIVERED';
  if (s.includes('partially delivered') || s === 'partial delivery') return 'PARTIALLY DELIVERED';
  if (s.includes('out for delivery') || s.includes('delivery partner on the way')) return 'OUT FOR DELIVERY';
  if (s.includes('ready for delivery') || s === 'ready') return 'READY FOR DELIVERY';
  if (s.includes('reached laundry') || s.includes('at store') || s.includes('in store')) return 'AT STORE';
  if (s.includes('order picked up') || s === 'picked up') return 'PICKED UP';
  if (s.includes('pickup partner on the way') || s.includes('out for pickup')) return 'OUT FOR PICKUP';
  if (s.includes('processing') || s.includes('washing') || s.includes('drying') || s.includes('ironing')) return 'PROCESSING';
  if (s.includes('confirmed')) return 'CONFIRMED';
  if (s.includes('placed')) return 'ORDER PLACED';
  if (s.includes('completed')) return 'COMPLETED';
  return s.toUpperCase();
}

function normalizeMatchKey(str = '') {
  return humanizeBillServiceName(str).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function isFreeLineFlag(item = {}, name = '') {
  if (item.isFree === true || item.free === true || item.complimentary === true) return true;
  const amt = toNum(item.amount ?? item.subtotal ?? item.total);
  if (amt <= 0 && /\b(free|offer|complimentary|bonus|promo)\b/i.test(String(name || ''))) return true;
  return false;
}

function formatWeightKg(kg) {
  const n = Math.round(toNum(kg) * 100) / 100;
  if (n <= 0) return 'Pending';
  return `${n.toFixed(Math.abs(n * 10 - Math.round(n * 10)) > 0.01 ? 2 : 1)} kg`;
}

function pushWashItem(target, item = {}, fallbackRateMap = {}) {
  const rawName = String(item.name || item.service || item.serviceName || item.serviceType || 'Wash Service').trim();
  const displayName = item.displayName
    ? String(item.displayName).trim()
    : (/\(.*\)/.test(rawName) ? rawName : humanizeBillServiceName(rawName));
  const weightKg = round2(item.weightKg ?? item.weight ?? item.kg ?? 0);
  const freeFlag = isFreeLineFlag(item, displayName);
  let rate = round2(item.rate ?? item.pricePerKg ?? item.unitRate ?? 0);
  if (!freeFlag && rate <= 0) {
    const mk = normalizeMatchKey(displayName);
    if (fallbackRateMap[mk] > 0) rate = fallbackRateMap[mk];
  }
  const explicitAmt = item.amount ?? item.subtotal ?? item.total;
  let amount = explicitAmt !== undefined && explicitAmt !== null && explicitAmt !== ''
    ? round2(explicitAmt)
    : (rate > 0 && weightKg > 0 ? round2(rate * weightKg) : 0);
  if (freeFlag) amount = 0;
  if (!freeFlag && rate <= 0 && weightKg > 0 && amount > 0) {
    rate = round2(amount / weightKg);
  }
  if (!freeFlag && amount <= 0 && rate > 0 && weightKg > 0) {
    amount = round2(rate * weightKg);
  }
  if (weightKg <= 0 && amount <= 0 && !freeFlag) return;
  target.push({
    name: displayName,
    weightKg,
    weightLabel: formatWeightKg(weightKg),
    rate: freeFlag ? 0 : rate,
    rateLabel: freeFlag || rate <= 0 ? '-' : `${formatRs(rate)}/kg`,
    amount: freeFlag ? 0 : amount,
    isFree: freeFlag,
  });
}

function pushPieceItem(target, item = {}) {
  const rawName = String(item.name || item.service || item.serviceName || item.serviceType || 'Laundry Item').trim();
  const displayName = item.displayName
    ? String(item.displayName).trim()
    : (/\(.*\)/.test(rawName) ? rawName : humanizeBillServiceName(rawName));
  const qty = Math.max(0, Math.round(toNum(item.quantity ?? item.qty ?? item.pieces ?? item.count ?? 0)));
  const freeFlag = isFreeLineFlag(item, displayName);
  let rate = round2(item.unitRate ?? item.rate ?? item.price ?? 0);
  const explicitAmt = item.amount ?? item.subtotal ?? item.total;
  let amount = explicitAmt !== undefined && explicitAmt !== null && explicitAmt !== ''
    ? round2(explicitAmt)
    : (rate > 0 && qty > 0 ? round2(rate * qty) : 0);
  if (freeFlag) amount = 0;
  if (!freeFlag && rate <= 0 && qty > 0 && amount > 0) {
    rate = round2(amount / qty);
  }
  if (!freeFlag && amount <= 0 && rate > 0 && qty > 0) {
    amount = round2(rate * qty);
  }
  if (qty <= 0 && amount <= 0 && !freeFlag) return;
  const finalQty = qty > 0 ? qty : 1;
  target.push({
    name: displayName,
    qty: finalQty,
    qtyLabel: `${finalQty} pc`,
    rate: freeFlag ? 0 : rate,
    rateLabel: freeFlag || rate <= 0 ? '-' : formatRs(rate),
    amount: freeFlag ? 0 : amount,
    isFree: freeFlag,
  });
}

function buildRateMap(order = {}) {
  const map = {};
  const add = (k, v) => {
    const r = round2(v);
    if (r > 0 && k) map[normalizeMatchKey(k)] = r;
  };
  if (order.serviceRates && typeof order.serviceRates === 'object') {
    Object.entries(order.serviceRates).forEach(([k, v]) => add(k, v));
  }
  if (order.breakdown?.perKg?.services && typeof order.breakdown.perKg.services === 'object') {
    Object.entries(order.breakdown.perKg.services).forEach(([k, v]) => add(k, v));
  }
  if (Array.isArray(order.breakdown?.perKg?.items)) {
    order.breakdown.perKg.items.forEach((it) => {
      if (it && typeof it === 'object') add(it.name || it.service, it.rate);
    });
  }
  return map;
}

function buildPlanCoverageLabel(order = {}, isEmployeeBenefit = false, subtotal = 0, totalPayable = 0) {
  const subCover = (order.subscriptionCover && typeof order.subscriptionCover === 'object')
    ? order.subscriptionCover
    : ((order.breakdown?.subscription && typeof order.breakdown.subscription === 'object') ? order.breakdown.subscription : {});

  const rawDiscount = Math.max(
    round2(subCover.discount),
    round2(order.subscriptionDiscount),
    round2(order.planCoverDiscount),
    round2(order.breakdown?.subscriptionCoverDiscount),
  );

  const hasSubFlag = Boolean(
    isEmployeeBenefit
    || order.subscriptionOrder === true
    || order.usesSubscription === true
    || order.planCovered === true
    || order.coveredByPlan === true
    || order.subscriptionId
    || order.planName
    || subCover.planName
    || subCover.name
    || rawDiscount > 0,
  );

  if (!hasSubFlag) return { discount: 0, label: '' };

  let discount = rawDiscount;
  if (discount <= 0 && totalPayable <= 0 && subtotal > 0) {
    discount = subtotal;
  }
  if (discount <= 0) return { discount: 0, label: '' };

  if (isEmployeeBenefit) {
    return { discount, label: 'Covered by Employee Benefit:' };
  }

  const planName = String(
    subCover.planName
    || subCover.subscriptionName
    || subCover.name
    || order.subscriptionPlanName
    || order.planName
    || order.passName
    || 'Subscription',
  ).trim();

  const detail = String(
    subCover.summary
    || subCover.detail
    || subCover.description
    || subCover.coveredSummary
    || '',
  ).trim();

  if (detail) {
    return { discount, label: `Covered by your plan (${planName}): ${detail}:` };
  }

  const coveredBits = [];
  if (toNum(subCover.dryCleanPieces || subCover.dryCleaningPieces) > 0) {
    coveredBits.push(`Dry cleaning x${Math.round(toNum(subCover.dryCleanPieces || subCover.dryCleaningPieces))}`);
  }
  if (toNum(subCover.ironPieces || subCover.onlyIronPieces) > 0) {
    coveredBits.push(`Iron x${Math.round(toNum(subCover.ironPieces || subCover.onlyIronPieces))}`);
  }
  if (toNum(subCover.washKg || subCover.kg) > 0) {
    coveredBits.push(`Wash ${round2(subCover.washKg || subCover.kg)} kg`);
  }
  const bitStr = coveredBits.join(', ');
  return {
    discount,
    label: bitStr
      ? `Covered by your plan (${planName}): ${bitStr}:`
      : `Covered by your plan (${planName}):`,
  };
}

function detectPromoSavings(order = {}, washItems = [], pieceItems = []) {
  const winterObj = (order.winterOffer && typeof order.winterOffer === 'object')
    ? order.winterOffer
    : ((order.breakdown?.winterOffer && typeof order.breakdown.winterOffer === 'object') ? order.breakdown.winterOffer : null);
  const promoObj = (order.breakdown?.promotion && typeof order.breakdown.promotion === 'object')
    ? order.breakdown.promotion
    : ((order.promotion && typeof order.promotion === 'object') ? order.promotion : null);

  const freeItem = [...washItems, ...pieceItems].find((it) => it.isFree);
  const explicitSavings = round2(
    winterObj?.savedAmount
    ?? winterObj?.savings
    ?? winterObj?.discount
    ?? promoObj?.savedAmount
    ?? promoObj?.savings
    ?? order.winterOfferSavings
    ?? 0,
  );
  if (explicitSavings > 0) {
    const offerName = String(
      winterObj?.name
      || winterObj?.label
      || promoObj?.name
      || promoObj?.label
      || (freeItem ? 'Winter offer' : 'Offer'),
    ).trim();
    return { amount: explicitSavings, label: `You saved with ${offerName} (included above):` };
  }
  if (freeItem && toNum(order.promoSavings || order.offerSavings) > 0) {
    return {
      amount: round2(order.promoSavings || order.offerSavings),
      label: `You saved with ${freeItem.name.match(/\(([^)]+)\)/)?.[1] || 'offer'} (included above):`,
    };
  }
  return { amount: 0, label: '' };
}

function extractLines(input, order, verification, rateMap) {
  const washItems = [];
  const pieceItems = [];

  const bdPerKg = Array.isArray(order.breakdown?.perKg?.items) ? order.breakdown.perKg.items : [];
  const bdPerPiece = Array.isArray(order.breakdown?.perPiece?.items) ? order.breakdown.perPiece.items : [];
  const verLines = Array.isArray(verification?.lines) && verification.lines.length > 0 ? verification.lines : null;
  const rowLines = Array.isArray(input?.lines) && input.lines.length > 0 ? input.lines : null;
  const adminSb = Array.isArray(order.serviceBreakdown) && order.serviceBreakdown.length > 0 ? order.serviceBreakdown : null;

  const hasExplicitFreeInBreakdown = [...bdPerKg, ...bdPerPiece].some((it) => isFreeLineFlag(it, it?.name || it?.service));

  if ((bdPerKg.length > 0 || bdPerPiece.length > 0) && (!verLines || hasExplicitFreeInBreakdown)) {
    bdPerKg.forEach((it) => pushWashItem(washItems, it, rateMap));
    bdPerPiece.forEach((it) => pushPieceItem(pieceItems, it));
    if (washItems.length > 0 || pieceItems.length > 0) {
      return { washItems, pieceItems };
    }
  }

  const sourceLines = verLines || rowLines;
  if (sourceLines && sourceLines.length > 0) {
    sourceLines.forEach((l) => {
      if (!l || typeof l !== 'object') return;
      const name = String(l.name || l.service || l.serviceName || '').trim();
      const isKg = l.isKg === true || l.group === 'wash_fold' || l.group === 'wash_iron' || isKgServiceName(name);
      if (isKg) pushWashItem(washItems, l, rateMap);
      else pushPieceItem(pieceItems, l);
    });
    if (washItems.length > 0 || pieceItems.length > 0) {
      return { washItems, pieceItems };
    }
  }

  if (adminSb && adminSb.length > 0) {
    adminSb.forEach((l) => {
      if (!l || typeof l !== 'object') return;
      const name = String(l.name || l.serviceType || l.service || '').trim();
      const isKg = l.isKg === true || isKgServiceName(name) || (toNum(l.weight) > 0 && !/dry|iron only|saree|shirt|blanket|shoe/i.test(name));
      if (isKg) pushWashItem(washItems, l, rateMap);
      else pushPieceItem(pieceItems, l);
    });
    if (washItems.length > 0 || pieceItems.length > 0) {
      return { washItems, pieceItems };
    }
  }

  const fallbackName = humanizeBillServiceName(order.service || 'Laundry Service');
  const fallbackWeight = round2(order.weight ?? order.clothesWeightKg ?? 0);
  const fallbackQty = Math.max(0, Math.round(toNum(order.items ?? order.clothesCount ?? 0)));
  const fallbackAmt = round2(order.originalTotalCost ?? order.totalCost ?? order.amount ?? order.total ?? 0);
  if (fallbackWeight > 0 && (isKgServiceName(fallbackName) || fallbackQty <= 0)) {
    pushWashItem(washItems, { name: fallbackName, weight: fallbackWeight, amount: fallbackAmt }, rateMap);
  } else {
    pushPieceItem(pieceItems, { name: fallbackName, qty: fallbackQty || 1, amount: fallbackAmt });
  }
  return { washItems, pieceItems };
}

/**
 * Pure data builder producing the exact model for the Andes customer invoice PDF.
 * Zero Firestore writes; works with Admin normalized orders, Manager rows, or raw cartdetails docs.
 */
export function buildCustomerBillModel(input = {}, options = {}) {
  const isManagerRow = Boolean(input && typeof input === 'object' && input.order && typeof input.order === 'object');
  const order = isManagerRow ? input.order : (input || {});
  const verification = options.verification ?? input?.verification ?? null;

  const orderRef = String(order.id || order.orderId || input?.id || '').trim();
  const cleanIdForInv = orderRef.replace(/[^a-zA-Z0-9]/g, '');
  const rawInvNo = options.invoiceNo ? String(options.invoiceNo).trim() : '';
  const invoiceNo = rawInvNo
    ? (rawInvNo.startsWith('#') ? rawInvNo : `#${rawInvNo}`)
    : (cleanIdForInv ? `#${cleanIdForInv.slice(-8).toUpperCase()}` : '#INVOICE');

  const rawOrderNo = String(
    order.globalOrderNumber
    ?? order.orderNumber
    ?? input?.globalOrderNumber
    ?? (cleanIdForInv ? cleanIdForInv.slice(-6).toUpperCase() : '-'),
  ).trim().replace(/^#/, '');
  const orderNo = rawOrderNo || '-';

  const createdMs = parseTimestampMs(
    order.createdAt
    ?? order.createdAtRaw
    ?? order.orderTimestamp
    ?? input?.createdAt
    ?? order.date
    ?? input?.date,
  );
  const placedParts = formatIstParts(createdMs);
  const generatedParts = formatIstParts(options.nowMs ?? Date.now());

  const customerName = String(
    order.customerName
    ?? input?.customerName
    ?? input?.customer
    ?? order.userName
    ?? order.name
    ?? 'Customer',
  ).trim() || 'Customer';

  const customerPhone = formatBillPhone(
    order.customerNumber
    ?? order.userMobile
    ?? order.phoneNumber
    ?? order.customerPhone
    ?? order.phone
    ?? input?.phone
    ?? '',
  );

  const rawStatus = String(
    order.rawStatus
    ?? order.status
    ?? input?.orderStatus
    ?? 'Pending',
  ).trim();
  const orderStatusBadge = formatStatusUpper(rawStatus);

  const rateMap = buildRateMap(order);
  const { washItems, pieceItems } = extractLines(input, order, verification, rateMap);

  const freeKg = round2(order.winterOfferFreeKg ?? order.breakdown?.winterOffer?.freeKg ?? order.breakdown?.promotion?.freeKg ?? 0);
  const alreadyHasFreeLine = washItems.some((w) => w.isFree);
  if (freeKg > 0 && !alreadyHasFreeLine) {
    const freeLabel = String(
      order.winterOfferLabel
      || order.breakdown?.winterOffer?.label
      || order.breakdown?.promotion?.label
      || 'Wash & Fold (Winter offer)',
    ).trim();
    washItems.push({
      name: freeLabel,
      weightKg: freeKg,
      weightLabel: formatWeightKg(freeKg),
      rate: 0,
      rateLabel: '-',
      amount: 0,
      isFree: true,
    });
  }

  const linesSubtotal = round2(
    washItems.reduce((s, it) => s + (it.isFree ? 0 : it.amount), 0)
    + pieceItems.reduce((s, it) => s + (it.isFree ? 0 : it.amount), 0),
  );
  const subtotal = linesSubtotal > 0
    ? linesSubtotal
    : round2(order.breakdown?.subtotal ?? order.originalTotalCost ?? order.amount ?? order.totalCost ?? 0);

  const convenienceFee = Math.max(0, round2(order.convenienceFee ?? order.breakdown?.fees?.convenienceFee ?? 0));
  const deliveryFee = Math.max(0, round2(
    order.deliveryFee
    ?? order.deliveryCharge
    ?? order.charges
    ?? order.breakdown?.fees?.chargesSubtotal
    ?? 0,
  ));
  const riderTip = Math.max(0, round2(order.riderTip ?? order.tipAmount ?? order.breakdown?.fees?.riderTip ?? 0));

  const couponCode = String(
    order.couponCode
    ?? order.breakdown?.coupon?.code
    ?? '',
  ).trim().toUpperCase();
  const couponDiscount = Math.max(
    0,
    round2(order.couponDiscount ?? order.coupon_discount ?? order.breakdown?.coupon?.discount ?? order.breakdown?.fees?.couponDiscount ?? 0),
  );

  const walletUsed = Math.max(
    0,
    round2(input?.payment?.walletUsed ?? order.walletAmountUsed ?? order.breakdown?.fees?.walletAmountUsed ?? 0),
  );

  const isEmployeeBenefit = Boolean(
    order.isEmployeeBenefit === true
    || order.employeeBenefit === true
    || String(order.paymentMethod || '').toLowerCase() === 'employee_benefit'
    || String(order.paymentMode || '').toLowerCase() === 'employee_benefit'
    || input?.coverage?.isEmployeeBenefit === true,
  );

  const vPayAmt = verification?.payment?.amount;
  const rawAuthTotal = (
    vPayAmt !== undefined && vPayAmt !== null && vPayAmt !== '' && !(toNum(vPayAmt) === 0 && order.manualAmountOverride !== true && toNum(order.totalCost ?? order.amount) > 0)
      ? vPayAmt
      : (order.totalCost ?? order.amount ?? order.finalAmount ?? order.payableAmount ?? order.total ?? input?.payment?.amount ?? order.breakdown?.total)
  );
  const hasAuthTotal = rawAuthTotal !== undefined && rawAuthTotal !== null && rawAuthTotal !== '';

  const planInfo = buildPlanCoverageLabel(
    isManagerRow ? { ...order, subscriptionOrder: order.subscriptionOrder || input.subscriptionOrder } : order,
    isEmployeeBenefit,
    subtotal,
    hasAuthTotal ? Math.max(0, round2(rawAuthTotal)) : 0,
  );

  const extraPromoDisc = round2(
    toNum(order.passSteamIroningDiscount)
    + toNum(order.breakdown?.campaign?.discount)
    + toNum(order.planPercentOff?.discount)
    + (washItems.some((w) => w.isFree) ? 0 : toNum(order.promotionDiscount ?? order.promoDiscount ?? order.breakdown?.promotionDiscount ?? order.breakdown?.fees?.promotionDiscount)),
  );

  const computedPayable = Math.max(
    0,
    round2(
      subtotal
      + convenienceFee
      + deliveryFee
      + riderTip
      - planInfo.discount
      - couponDiscount
      - extraPromoDisc
      - walletUsed,
    ),
  );

  let totalPayable = hasAuthTotal ? Math.max(0, round2(rawAuthTotal)) : computedPayable;
  if (planInfo.discount >= subtotal && deliveryFee <= 0 && convenienceFee <= 0 && riderTip <= 0 && !hasAuthTotal) {
    totalPayable = 0;
  }
  if (hasAuthTotal && Math.abs(totalPayable - (computedPayable + walletUsed)) < 0.05 && walletUsed > 0) {
    totalPayable = computedPayable;
  }

  const partialMeta = getOrderPartialMeta(order, {
    totalOverride: totalPayable,
    verification,
  });

  const payStatusRaw = String(
    verification?.payment?.status
    ?? order.paymentStatus
    ?? input?.payment?.status
    ?? '',
  ).toLowerCase().trim();

  const isPartPaid = Boolean(
    partialMeta.hasExplicitSplitDue && partialMeta.amountPaid > 0 && partialMeta.amountDue > 0,
  );
  const isPaid = !isPartPaid && (
    totalPayable <= 0
    || order.isPaid === true
    || input?.payment?.isPaid === true
    || order.paymentDoneOnDelivery === true
    || ['paid', 'completed', 'success', 'captured'].includes(payStatusRaw)
  );

  const paymentBadge = totalPayable <= 0
    ? { label: 'NO AMOUNT DUE', tone: 'blue' }
    : isPaid
      ? { label: 'PAID', tone: 'green' }
      : isPartPaid
        ? { label: 'PARTIAL PAID', tone: 'amber' }
        : { label: 'PAYMENT DUE', tone: 'red' };

  const orderStatusTone = orderStatusBadge === 'DELIVERED' || orderStatusBadge === 'COMPLETED'
    ? 'green'
    : orderStatusBadge === 'CANCELLED'
      ? 'red'
      : 'blue';

  const rawMethod = String(
    order.paymentMethodLabel
    ?? input?.payment?.methodLabel
    ?? order.paymentMethodOnDelivery
    ?? order.paymentMethod
    ?? order.paymentGateway
    ?? order.paymentMode
    ?? '',
  ).trim();

  let paymentLabel = 'Online payment';
  if (totalPayable <= 0 && walletUsed <= 0) {
    paymentLabel = 'Nothing to pay';
  } else if (walletUsed > 0 && totalPayable <= 0) {
    paymentLabel = 'Andes wallet';
  } else if (/zoho/i.test(rawMethod)) {
    paymentLabel = walletUsed > 0 ? 'Wallet + Zoho' : 'Zoho';
  } else if (/phonepe/i.test(rawMethod)) {
    paymentLabel = walletUsed > 0 ? 'Wallet + PhonePe' : 'PhonePe';
  } else if (/razorpay/i.test(rawMethod)) {
    paymentLabel = walletUsed > 0 ? 'Wallet + Razorpay' : 'Razorpay';
  } else if (/online/i.test(rawMethod)) {
    paymentLabel = walletUsed > 0 ? 'Wallet + Online payment' : 'Online payment';
  } else if (/upi|qr|cash|cod/i.test(rawMethod)) {
    paymentLabel = walletUsed > 0 ? 'Wallet + UPI' : 'UPI';
  } else if (rawMethod && !/^(pending|unpaid|none|not specified|plan covered)$/i.test(rawMethod)) {
    paymentLabel = rawMethod;
  }

  const statusFooter = totalPayable <= 0
    ? { label: 'No amount due', tone: 'blue' }
    : isPaid
      ? { label: 'Paid', tone: 'green' }
      : isPartPaid
        ? { label: `Partially paid (Due ${formatRs(partialMeta.amountDue)})`, tone: 'amber' }
        : { label: 'Payment pending', tone: 'red' };

  const promoSavings = detectPromoSavings(order, washItems, pieceItems);

  const summaryRows = [
    { label: 'Subtotal:', value: formatRs(subtotal), tone: 'dark', boldLabel: true },
  ];
  if (convenienceFee > 0) {
    summaryRows.push({ label: 'Convenience fee:', value: formatRs(convenienceFee), tone: 'dark' });
  }
  if (deliveryFee > 0) {
    summaryRows.push({ label: 'Pickup, delivery & other charges:', value: formatRs(deliveryFee), tone: 'dark' });
  }
  if (planInfo.discount > 0) {
    summaryRows.push({ label: planInfo.label, value: `- ${formatRs(planInfo.discount)}`, tone: 'green' });
  }
  if (couponDiscount > 0) {
    summaryRows.push({
      label: couponCode ? `Coupon (${couponCode}):` : 'Coupon discount:',
      value: `- ${formatRs(couponDiscount)}`,
      tone: 'green',
    });
  }
  if (extraPromoDisc > 0) {
    summaryRows.push({ label: 'Plan / offer discount:', value: `- ${formatRs(extraPromoDisc)}`, tone: 'green' });
  }
  if (walletUsed > 0) {
    summaryRows.push({ label: 'Paid from Andes wallet:', value: `- ${formatRs(walletUsed)}`, tone: 'green' });
  }
  if (riderTip > 0) {
    summaryRows.push({ label: 'Rider tip:', value: formatRs(riderTip), tone: 'dark' });
  }
  if (isPartPaid && partialMeta.amountPaid > 0) {
    summaryRows.push({ label: 'Already paid:', value: `- ${formatRs(partialMeta.amountPaid)}`, tone: 'green' });
  }
  if (promoSavings.amount > 0) {
    summaryRows.push({ label: promoSavings.label, value: formatRs(promoSavings.amount), tone: 'green' });
  }

  return {
    invoiceNo,
    orderNo,
    orderRef: orderRef || '-',
    dateStr: placedParts.dateStr,
    timeStr: placedParts.timeStr,
    generatedStr: generatedParts.combined,
    customerName,
    customerPhone,
    paymentBadge,
    orderStatusBadge,
    orderStatusTone,
    washItems,
    pieceItems,
    subtotal,
    convenienceFee,
    deliveryFee,
    riderTip,
    planDiscount: planInfo.discount,
    planLabel: planInfo.label,
    couponCode,
    couponDiscount,
    extraPromoDisc,
    walletUsed,
    promoSavings,
    summaryRows,
    totalPayable,
    totalPayableFormatted: formatRs(totalPayable),
    amountPaid: partialMeta.amountPaid,
    amountDue: partialMeta.amountDue,
    isPaid,
    isPartPaid,
    paymentLabel,
    statusFooter,
    filename: `Andes_Invoice_${String(orderNo).replace(/[^a-zA-Z0-9_-]/g, '') || 'Order'}_${invoiceNo.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`,
  };
}

const COLORS = {
  navy: [15, 41, 66],
  blueBar: [0, 92, 185],
  wordmark: [0, 124, 226],
  slate: [100, 116, 139],
  labelGray: [71, 85, 105],
  cardFill: [244, 248, 252],
  headFill: [237, 244, 251],
  border: [215, 227, 240],
  rowLine: [226, 235, 244],
  footerRule: [226, 232, 240],
  white: [255, 255, 255],
};

const TONE_BADGES = {
  blue: { bg: [219, 234, 254], fg: [0, 82, 163] },
  green: { bg: [220, 252, 231], fg: [21, 128, 61] },
  amber: { bg: [254, 243, 199], fg: [180, 83, 9] },
  red: { bg: [254, 226, 226], fg: [185, 28, 28] },
};

const TONE_TEXT = {
  blue: [0, 82, 163],
  green: [21, 128, 61],
  amber: [180, 83, 9],
  red: [185, 28, 28],
  dark: [15, 41, 66],
};

let cachedLogoDataUrl = null;
let logoLoadPromise = null;

async function loadAndesLogoDataUrl() {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  if (logoLoadPromise) return logoLoadPromise;
  logoLoadPromise = (async () => {
    try {
      const resp = await fetch('/andes-logo.svg');
      if (!resp.ok) return null;
      const svgText = await resp.text();
      const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 245;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      cachedLogoDataUrl = canvas.toDataURL('image/png');
      return cachedLogoDataUrl;
    } catch {
      return null;
    }
  })();
  return logoLoadPromise;
}

function drawVectorAndesMark(doc, x, y, size) {
  const w = size * 1.12;
  const cx = x + w / 2;

  doc.setDrawColor(...COLORS.wordmark);
  doc.setLineWidth(size * 0.13);
  doc.setLineCap('round');
  doc.setLineJoin('round');
  doc.lines([[w * 0.42, -size * 0.36], [w * 0.42, size * 0.36]], cx - w * 0.42, y + size * 0.42, [1, 1], 'S');

  doc.setFillColor(...COLORS.wordmark);
  const bwTop = w * 0.66;
  const bwBot = w * 0.44;
  const byTop = y + size * 0.48;
  const bh = size * 0.44;
  doc.lines(
    [
      [bwTop, 0],
      [-(bwTop - bwBot) / 2, bh],
      [-bwBot, 0],
      [-(bwTop - bwBot) / 2, -bh],
    ],
    cx - bwTop / 2,
    byTop,
    [1, 1],
    'F',
    true,
  );

  doc.setDrawColor(...COLORS.white);
  doc.setLineWidth(size * 0.085);
  doc.setLineCap('round');
  const sx = cx - bwTop * 0.22;
  const sy = byTop + bh * 0.35;
  const sw = bwTop * 0.44;
  doc.lines([[sw * 0.25, bh * 0.42, sw * 0.75, bh * 0.42, sw, 0]], sx, sy, [1, 1], 'S');
}

function drawPillRight(doc, text, rightX, centerY, tone) {
  const style = TONE_BADGES[tone] || TONE_BADGES.blue;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  const textW = doc.getTextWidth(text);
  const padX = 3.2;
  const pillW = textW + padX * 2;
  const pillH = 5.4;
  const px = rightX - pillW;
  const py = centerY - pillH / 2;
  doc.setFillColor(...style.bg);
  doc.roundedRect(px, py, pillW, pillH, 1.4, 1.4, 'F');
  doc.setTextColor(...style.fg);
  doc.text(text, px + pillW / 2, centerY + 1.0, { align: 'center' });
  return px;
}

function drawPageChrome(doc, pageW, pageH) {
  doc.setFillColor(...COLORS.blueBar);
  doc.rect(0, 0, pageW, 3.2, 'F');

  const ruleY = pageH - 17;
  doc.setDrawColor(...COLORS.footerRule);
  doc.setLineWidth(0.3);
  doc.line(14, ruleY, pageW - 14, ruleY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(...COLORS.slate);
  doc.text('Andes Services Private Limited \u2022 www.andes.co.in \u2022 Care & Quality Delivered', pageW / 2, pageH - 11.2, { align: 'center' });
}

function drawMetaLine(doc, label, value, rightX, y) {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  const valW = doc.getTextWidth(value);
  doc.setTextColor(...COLORS.navy);
  doc.text(value, rightX, y, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLORS.slate);
  doc.text(label, rightX - valW - 1.6, y, { align: 'right' });
}

function drawServiceTable(doc, title, qtyHeader, rows, startY, pageW, pageH, ensureSpace) {
  const marginX = 14;
  const tableW = pageW - marginX * 2;
  const colName = 92;
  const colQty = 24;
  const colRate = 32;
  const colAmt = 34;

  const xQty = marginX + colName;
  const xRate = xQty + colQty;
  const xAmt = xRate + colRate;
  const xEnd = marginX + tableW;

  let y = ensureSpace(startY, 24);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.8);
  doc.setTextColor(...COLORS.navy);
  doc.text(title, marginX, y);
  y += 4.2;

  const drawHeader = (hy) => {
    doc.setFillColor(...COLORS.headFill);
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.3);
    doc.rect(marginX, hy, tableW, 8.2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(...COLORS.navy);
    doc.text('Service / Item', marginX + 3.2, hy + 5.3);
    doc.text(qtyHeader, xQty + colQty - 3.2, hy + 5.3, { align: 'right' });
    doc.text('Rate', xRate + colRate - 3.2, hy + 5.3, { align: 'right' });
    doc.text('Amount', xEnd - 3.2, hy + 5.3, { align: 'right' });
    return hy + 8.2;
  };

  y = drawHeader(y);

  rows.forEach((row, idx) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const wrappedName = doc.splitTextToSize(row.name || '-', colName - 6.5);
    const rowH = Math.max(8.2, wrappedName.length * 4.1 + 3.6);
    if (y + rowH > pageH - 25) {
      doc.addPage();
      drawPageChrome(doc, pageW, pageH);
      y = drawHeader(18);
    }

    doc.setFillColor(...COLORS.white);
    doc.rect(marginX, y, tableW, rowH, 'F');
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.28);
    doc.line(marginX, y, marginX, y + rowH);
    doc.line(xEnd, y, xEnd, y + rowH);
    doc.setDrawColor(...(idx === rows.length - 1 ? COLORS.border : COLORS.rowLine));
    doc.line(marginX, y + rowH, xEnd, y + rowH);

    const textColor = row.isFree ? TONE_TEXT.green : COLORS.navy;
    const midY = y + rowH / 2 + 1.05;
    doc.setTextColor(...textColor);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    wrappedName.forEach((line, li) => {
      const ly = wrappedName.length === 1 ? midY : y + 4.4 + li * 4.1;
      doc.text(line, marginX + 3.2, ly);
    });

    const metric = row.weightLabel || row.qtyLabel || '-';
    doc.text(metric, xQty + colQty - 3.2, midY, { align: 'right' });
    doc.text(row.rateLabel || '-', xRate + colRate - 3.2, midY, { align: 'right' });

    doc.setFont('helvetica', row.isFree ? 'bold' : 'normal');
    doc.text(row.isFree ? 'FREE' : formatRs(row.amount), xEnd - 3.2, midY, { align: 'right' });

    y += rowH;
  });

  return y;
}

/**
 * Generates a jsPDF document matching the official Andes customer invoice PDF layout.
 */
export async function renderCustomerBillPdf(model, { logoDataUrl = null, jsPDFClass = null } = {}) {
  const JsPDFCtor = jsPDFClass || (await import('jspdf')).default;
  const doc = new JsPDFCtor({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const rightX = pageW - marginX;

  drawPageChrome(doc, pageW, pageH);

  const ensureSpace = (curY, needed) => {
    if (curY + needed <= pageH - 22) return curY;
    doc.addPage();
    drawPageChrome(doc, pageW, pageH);
    return 18;
  };

  if (logoDataUrl) {
    try {
      doc.addImage(logoDataUrl, 'PNG', marginX, 11.8, 16.5, 15.8);
    } catch {
      drawVectorAndesMark(doc, marginX, 12.2, 14.5);
    }
  } else {
    drawVectorAndesMark(doc, marginX, 12.2, 14.5);
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(34);
  doc.setTextColor(...COLORS.wordmark);
  doc.text('ndes', marginX + 16.2, 26.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...COLORS.navy);
  doc.text('ANDES SERVICES PRIVATE LIMITED', marginX, 34.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.4);
  doc.setTextColor(...COLORS.slate);
  doc.text('Laundry & Dry Cleaning', marginX, 39.6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(...COLORS.navy);
  doc.text('INVOICE', rightX, 20.5, { align: 'right' });

  drawMetaLine(doc, 'Invoice No:', model.invoiceNo, rightX, 28.0);
  drawMetaLine(doc, 'Order No:', String(model.orderNo), rightX, 32.8);
  drawMetaLine(doc, 'Date:', model.dateStr, rightX, 37.6);
  drawMetaLine(doc, 'Time:', model.timeStr, rightX, 42.4);
  drawMetaLine(doc, 'Order Ref:', model.orderRef, rightX, 47.2);

  let y = 55.2;
  const cardH = 22.8;
  doc.setFillColor(...COLORS.cardFill);
  doc.setDrawColor(...COLORS.border);
  doc.setLineWidth(0.32);
  doc.roundedRect(marginX, y, pageW - marginX * 2, cardH, 2.2, 2.2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(...COLORS.navy);
  doc.text('CUSTOMER DETAILS', marginX + 5.2, y + 6.4);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLORS.labelGray);
  const namePrefix = 'Customer Name: ';
  doc.text(namePrefix, marginX + 5.2, y + 12.2);
  const namePrefixW = doc.getTextWidth(namePrefix);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLORS.navy);
  const clippedName = doc.splitTextToSize(model.customerName || 'Customer', 84)[0] || 'Customer';
  doc.text(clippedName, marginX + 5.2 + namePrefixW, y + 12.2);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLORS.labelGray);
  const phonePrefix = 'Phone: ';
  doc.text(phonePrefix, marginX + 5.2, y + 17.8);
  const phonePrefixW = doc.getTextWidth(phonePrefix);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLORS.navy);
  doc.text(model.customerPhone || '-', marginX + 5.2 + phonePrefixW, y + 17.8);

  const payPillLeft = drawPillRight(doc, model.paymentBadge.label, rightX - 5.2, y + 8.1, model.paymentBadge.tone);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...COLORS.labelGray);
  doc.text('Payment Status:', payPillLeft - 2.8, y + 9.0, { align: 'right' });

  const ordPillLeft = drawPillRight(doc, model.orderStatusBadge, rightX - 5.2, y + 15.6, model.orderStatusTone);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...COLORS.labelGray);
  doc.text('Order Status:', ordPillLeft - 2.8, y + 16.5, { align: 'right' });

  y += cardH + 9.0;

  if (model.washItems.length > 0) {
    y = drawServiceTable(doc, 'WASH SERVICES (PER KG)', 'Weight', model.washItems, y, pageW, pageH, ensureSpace);
    y += 8.0;
  }
  if (model.pieceItems.length > 0) {
    y = drawServiceTable(doc, 'DRY CLEANING / PRESSING (PER PIECE)', 'Qty', model.pieceItems, y, pageW, pageH, ensureSpace);
    y += 6.5;
  }

  const summaryH = model.summaryRows.length * 5.8 + 4;
  y = ensureSpace(y, summaryH + 42);
  y += 1.0;

  const sumValRight = rightX - 3.2;
  const sumLblRight = sumValRight - 32.0;

  model.summaryRows.forEach((row, idx) => {
    const isSubtotal = idx === 0;
    doc.setFont('helvetica', isSubtotal ? 'bold' : 'normal');
    doc.setFontSize(8.7);
    doc.setTextColor(...COLORS.labelGray);
    doc.text(row.label, sumLblRight, y, { align: 'right' });

    doc.setFont('helvetica', isSubtotal ? 'bold' : 'normal');
    doc.setTextColor(...(TONE_TEXT[row.tone] || COLORS.navy));
    doc.text(row.value, sumValRight, y, { align: 'right' });
    y += 5.7;
  });

  y = ensureSpace(y + 3.5, 42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.3);
  doc.setTextColor(...COLORS.labelGray);
  const payLbl = 'Payment: ';
  doc.text(payLbl, marginX, y + 3.8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLORS.navy);
  doc.text(model.paymentLabel, marginX + doc.getTextWidth(payLbl), y + 3.8);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLORS.labelGray);
  const stLbl = 'Status: ';
  doc.text(stLbl, marginX, y + 8.6);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...(TONE_TEXT[model.statusFooter.tone] || COLORS.navy));
  doc.text(model.statusFooter.label, marginX + doc.getTextWidth(stLbl), y + 8.6);

  const pillW = 97;
  const pillH = 11.4;
  const pillX = rightX - pillW;
  const pillY = y - 0.8;
  doc.setFillColor(...COLORS.blueBar);
  doc.roundedRect(pillX, pillY, pillW, pillH, 2.2, 2.2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.0);
  doc.setTextColor(...COLORS.white);
  doc.text('TOTAL AMOUNT PAYABLE:', pillX + 5.2, pillY + 7.1);
  doc.setFontSize(12.2);
  doc.text(model.totalPayableFormatted, rightX - 5.2, pillY + 7.4, { align: 'right' });

  y = ensureSpace(pillY + pillH + 7.2, 24);
  const tyH = 20.5;
  doc.setFillColor(...COLORS.cardFill);
  doc.setDrawColor(...COLORS.border);
  doc.setLineWidth(0.32);
  doc.roundedRect(marginX, y, pageW - marginX * 2, tyH, 2.2, 2.2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.0);
  doc.setTextColor(...COLORS.navy);
  doc.text('Thank you for choosing Andes Now!', pageW / 2, y + 6.9, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.0);
  const supPrefix = 'For support, contact us on WhatsApp or visit';
  const supLink = 'andes.co.in';
  const supGap = 1.1;
  const supPrefixW = doc.getTextWidth(supPrefix);
  doc.setFont('helvetica', 'bold');
  const supLinkW = doc.getTextWidth(supLink);
  const supStartX = (pageW - (supPrefixW + supGap + supLinkW)) / 2;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLORS.labelGray);
  doc.text(supPrefix, supStartX, y + 12.1);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLORS.blueBar);
  const linkX = supStartX + supPrefixW + supGap;
  doc.text(supLink, linkX, y + 12.1);
  if (typeof doc.link === 'function') {
    doc.link(linkX, y + 9.2, supLinkW, 4.0, { url: 'https://andes.co.in' });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.9);
  doc.setTextColor(...COLORS.slate);
  doc.text(`Order ref: ${model.orderRef} \u2022 Generated: ${model.generatedStr}`, pageW / 2, y + 16.9, { align: 'center' });

  return doc;
}

/**
 * One-click client-side download of the Andes customer invoice PDF (zero Firestore writes).
 */
export async function downloadCustomerBillPdf(input, options = {}) {
  const model = buildCustomerBillModel(input, options);
  const logoDataUrl = options.logoDataUrl !== undefined ? options.logoDataUrl : await loadAndesLogoDataUrl();
  const doc = await renderCustomerBillPdf(model, { logoDataUrl, jsPDFClass: options.jsPDFClass });
  if (options.returnDoc) return { doc, model };
  if (options.returnBlob) return { blob: doc.output('blob'), model };
  doc.save(model.filename);
  return { model, filename: model.filename };
}
