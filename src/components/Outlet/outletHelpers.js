import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import {
  computeQrLabelMetrics,
  effectiveOrderStatus,
  generateQrDataUrl,
  normalizeQrPrintDims,
  parseBagCode,
} from '../../lib/darkStore';
import { istDay } from '../../lib/orders';
import { loadProfileQrPrintDims, readCachedQrPrintDims } from '../../lib/qrPrintSettings';
import { escHtml } from '../../lib/reportExport';
import { logManagerActivity } from '../../lib/staffActivityLog';
import { toDateObj } from '../../lib/timeFormat';

export const UPI_VPA = '7498961739-4@nyes';
export const UPI_MERCHANT_NAME = 'ANDES SERVICES PVT LTD';
export const UPI_MERCHANT_ENCODED = 'ANDES%20SERVICES%20PVT%20LTD';

export const OUTLET_SERVICE_CATEGORIES = [
  {
    id: 'wash_fold',
    label: 'Wash & Fold',
    shortLabel: 'W&F',
    group: 'wash_fold',
    rate: 59,
    unit: 'kg',
    isKg: true,
    slaLabel: '24h',
  },
  {
    id: 'wash_iron',
    label: 'Wash & Iron',
    shortLabel: 'W&I',
    group: 'wash_iron',
    rate: 89,
    unit: 'kg',
    isKg: true,
    slaLabel: '24h',
  },
  {
    id: 'dry_clean',
    label: 'Dry Clean',
    shortLabel: 'DC',
    group: 'dry_clean',
    rate: 49,
    unit: 'pc',
    isKg: false,
    slaLabel: '48h',
  },
  {
    id: 'footwear',
    label: 'Footwear 2-Day SLA',
    shortLabel: 'Footwear',
    group: 'shoes',
    rate: 199,
    unit: 'pair',
    isKg: false,
    slaLabel: '2-Day SLA',
  },
];

export function formatRupees(value) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? Math.round(n) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

export function todayIstDay() {
  return istDay(new Date());
}

export function toMillisSafe(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val < 1e12 ? val * 1000 : val;
  }
  const d = toDateObj(val);
  return d ? d.getTime() : 0;
}

export function getOrderCreatedMs(order) {
  if (!order) return 0;
  return (
    toMillisSafe(order.createdAt)
    || toMillisSafe(order.orderTimestamp)
    || toMillisSafe(order.createdAtMs)
    || toMillisSafe(order.createdManuallyAt)
    || toMillisSafe(order.updatedAt)
    || 0
  );
}

export function getOrderHandedOffMs(order) {
  if (!order) return 0;
  return (
    toMillisSafe(order.deliveredAt)
    || toMillisSafe(order.handedOffAt)
    || toMillisSafe(order.completedAt)
    || toMillisSafe(order.updatedAt)
    || getOrderCreatedMs(order)
  );
}

export function isSameIstDay(ms, dayStr = todayIstDay()) {
  if (!ms || !dayStr) return false;
  return istDay(new Date(ms)) === dayStr;
}

export function buildUpiIntentUrl(amount, note = '') {
  const num = Number(amount);
  const formatted = Number.isFinite(num) && num > 0 ? num.toFixed(2) : '0.00';
  const base = `upi://pay?pa=${UPI_VPA}&pn=${UPI_MERCHANT_ENCODED}&am=${formatted}&cu=INR`;
  const cleanNote = String(note || '').trim().slice(0, 50);
  return cleanNote ? `${base}&tn=${encodeURIComponent(cleanNote)}` : base;
}

export async function generateUpiQrDataUrl(amount, note = '', size = 320) {
  const url = buildUpiIntentUrl(amount, note);
  return generateQrDataUrl(url, size);
}

export function getOrderCustomerName(order) {
  return String(order?.userName || order?.customerName || order?.name || 'Walk-in Customer').trim() || 'Walk-in Customer';
}

export function getOrderCustomerPhone(order) {
  return String(order?.userMobile || order?.phoneNumber || order?.customerNumber || order?.mobile || order?.phone || '').trim();
}

export function getOrderNumberLabel(order) {
  if (order?.globalOrderNumber != null && order.globalOrderNumber !== '') {
    return `#${order.globalOrderNumber}`;
  }
  const id = String(order?.id || '').trim();
  if (!id) return '—';
  return id.length > 10 ? `#${id.slice(-6).toUpperCase()}` : `#${id.toUpperCase()}`;
}

export function getOrderAmount(order) {
  const val = Number(
    order?.finalAmount
    ?? order?.totalAmount
    ?? order?.totalCost
    ?? order?.amount
    ?? order?.originalTotalCost
    ?? 0,
  );
  return Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
}

export function getOrderWeight(order) {
  const val = Number(
    order?.clothesWeightKg
    ?? order?.internalWeightKg
    ?? order?.riderRecordedWeightKg
    ?? order?.weight
    ?? 0,
  );
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
}

export function getOrderPieces(order) {
  const val = Number(order?.totalPieces ?? order?.clothesCount ?? order?.clothes ?? 0);
  return Number.isFinite(val) ? Math.round(val) : 0;
}

export function getOrderBagCodes(order) {
  const out = new Set();
  const push = (v) => {
    const clean = parseBagCode(v);
    if (clean) out.add(clean.toUpperCase());
  };
  if (order?.bagCode) push(order.bagCode);
  if (order?.juteBagCode) push(order.juteBagCode);
  if (Array.isArray(order?.bagCodes)) order.bagCodes.forEach(push);
  if (Array.isArray(order?.juteBagIds)) order.juteBagIds.forEach(push);
  if (Array.isArray(order?.bags)) {
    order.bags.forEach((b) => {
      if (typeof b === 'string') push(b);
      else push(b?.bagCode || b?.bag_code || b?.code || b?.bagId || b?.bag_id);
    });
  }
  return [...out];
}

export function isTestOrder(order) {
  if (!order) return false;
  if (order.isTestOrder === true || order.isTest === true || order.testOrder === true || order.isDemo === true) return true;
  if (order.isTestOrder === false && order.isTest !== true && order.testOrder !== true && order.isDemo !== true) return false;
  const hay = [
    order.userName,
    order.customerName,
    order.name,
    order.notes,
    order.specialInstructions,
    order.managerNote,
    order.id,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (/(\[test\]|\btest order\b|\bdummy order\b|\bqa test\b|^test\s|\stest$|\btest$)/i.test(hay)) {
    return true;
  }
  const digits = getOrderCustomerPhone(order).replace(/\D/g, '').slice(-10);
  if (
    digits
    && (
      digits === '0000000000'
      || digits === '9999999999'
      || digits === '1234567890'
      || digits === '1111111111'
      || /^(\d)\1{9}$/.test(digits)
    )
  ) {
    return true;
  }
  return false;
}

export function classifyOutletStage(order) {
  const s = effectiveOrderStatus(order);
  const raw = String(order?.status || '').toLowerCase().trim();
  const combined = `${s} ${raw}`;

  if (/(cancel|reject|refund|abandon)/.test(combined)) return 'cancelled';
  if (
    order?.isDelivered === true
    || /(delivered|completed|handed_off|handed off|picked_up_by_customer)/.test(combined)
  ) {
    return 'handed_off';
  }
  if (
    /(ready for delivery|ready_for_pickup|ready for pickup|on_shelf|on shelf|order ready|order_ready|shelved)/.test(combined)
    || s === 'ready'
  ) {
    return 'on_shelf';
  }
  if (/(transit|kothrud|wash|dry|iron|finish|qc|progress|processing|plant)/.test(combined)) {
    return 'at_kothrud';
  }
  return 'intake';
}

export function stagePillMeta(stageKey) {
  switch (stageKey) {
    case 'intake':
      return { label: 'Intake', tone: 'blue' };
    case 'at_kothrud':
      return { label: 'At Kothrud', tone: 'sky' };
    case 'on_shelf':
      return { label: 'On Shelf', tone: 'warn' };
    case 'handed_off':
      return { label: 'Handed Off', tone: 'ok' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'danger' };
    default:
      return { label: 'Intake', tone: 'blue' };
  }
}

export function isOrderPaid(order) {
  if (!order) return false;
  const st = String(order.paymentStatus || '').toLowerCase().trim();
  if (['paid', 'completed', 'settled', 'captured'].includes(st)) return true;
  if (order.paymentDoneOnDelivery === true) return true;
  if (order.upiPaid === true) return true;
  if (order.passCovered === true) return true;
  return false;
}

export function resolveOrderPaymentMeta(order) {
  if (!order) return { label: 'UPI Due', tone: 'warn', paid: false, method: 'upi' };
  const method = String(order.paymentMethod || order.paymentMethodOnDelivery || 'upi').toLowerCase().trim();
  if (order.passCovered === true || method === 'andes_pass' || method === 'pass' || method === 'subscription') {
    return { label: 'Andes Pass', tone: 'violet', paid: true, method: 'andes_pass' };
  }
  const paid = isOrderPaid(order);
  if (paid && (method === 'cash' || order.cashFallbackUsed === true)) {
    return { label: 'Cash Fallback', tone: 'ok', paid: true, method: 'cash' };
  }
  if (paid) {
    return { label: 'UPI Paid', tone: 'ok', paid: true, method: 'upi' };
  }
  return { label: 'UPI Due', tone: 'warn', paid: false, method: 'upi' };
}

export function matchesOutletOrder(order, storeId = 'bhugaon-outlet') {
  if (!order) return false;
  const target = String(storeId || 'bhugaon-outlet').trim();
  const orderStoreId = String(order.storeId || '').trim();
  // Strict explicit storeId match only: never leak Kothrud walk-in or pickup orders into Bhugaon.
  return Boolean(orderStoreId) && orderStoreId === target;
}

/**
 * Safely subscribes to recent `cartdetails` and filters client-side for the active outlet.
 * Avoids composite Firestore indexes completely.
 */
export function subscribeOutletOrders(storeId, callback, onError) {
  const safeCb = typeof callback === 'function' ? callback : () => {};
  const target = String(storeId || 'bhugaon-outlet').trim();
  let fallbackUnsub = null;
  let active = true;

  const processSnap = (snap) => {
    const rows = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((o) => matchesOutletOrder(o, target))
      .sort((a, b) => getOrderCreatedMs(b) - getOrderCreatedMs(a));
    safeCb(rows);
  };

  const attachFallback = () => {
    if (!active || fallbackUnsub) return;
    fallbackUnsub = onSnapshot(
      query(collection(db, 'cartdetails'), where('storeId', '==', target), limit(250)),
      processSnap,
      () => {
        if (!active) return;
        fallbackUnsub = onSnapshot(
          query(collection(db, 'cartdetails'), limit(250)),
          processSnap,
          (err) => {
            if (typeof onError === 'function') onError(err);
            else safeCb([]);
          },
        );
      },
    );
  };

  let primaryUnsub = () => {};
  try {
    primaryUnsub = onSnapshot(
      query(collection(db, 'cartdetails'), where('storeId', '==', target), orderBy('createdAt', 'desc'), limit(250)),
      processSnap,
      () => attachFallback(),
    );
  } catch (err) {
    if (typeof onError === 'function') onError(err);
    else safeCb([]);
  }

  return () => {
    active = false;
    primaryUnsub();
    if (fallbackUnsub) fallbackUnsub();
  };
}

export function generateNextTransferId(direction, batches = []) {
  const isInbound = direction === 'inbound_from_kothrud';
  const prefix = isInbound ? 'TRF-KTH-BH-' : 'TRF-BH-KTH-';
  let maxNum = 0;
  for (const b of batches || []) {
    const candidate = String(b?.batchId || b?.code || b?.id || '').toUpperCase();
    if (candidate.startsWith(prefix)) {
      const m = candidate.slice(prefix.length).match(/^(\d+)/);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}

export function normalizeTransferBags(batch) {
  if (!batch) return [];
  if (Array.isArray(batch.bagItems) && batch.bagItems.length > 0) {
    return batch.bagItems.map((it) => ({
      bagCode: String(it?.bagCode || '').trim().toUpperCase(),
      orderNumber: String(it?.orderNumber || '').trim(),
      orderId: String(it?.orderId || '').trim(),
      customerName: String(it?.customerName || '').trim(),
      amount: Number(it?.amount || 0) || 0,
      paymentStatus: String(it?.paymentStatus || '').trim(),
      verified: Boolean(it?.verified),
      verifiedAtMs: Number(it?.verifiedAtMs || 0) || 0,
      verifiedBy: String(it?.verifiedBy || '').trim(),
      shelvedSlot: String(it?.shelvedSlot || '').trim(),
    })).filter((it) => it.bagCode);
  }
  const codes = Array.isArray(batch.bagCodes) ? batch.bagCodes : [];
  const orders = Array.isArray(batch.orderIds) ? batch.orderIds : [];
  const verifiedSet = new Set(
    (Array.isArray(batch.verifiedBagCodes) ? batch.verifiedBagCodes : []).map((c) => String(c).toUpperCase()),
  );
  return codes
    .map((c, idx) => {
      const bagCode = String(c || '').trim().toUpperCase();
      return {
        bagCode,
        orderNumber: orders[idx] ? String(orders[idx]) : '',
        orderId: orders[idx] ? String(orders[idx]) : '',
        customerName: '',
        amount: 0,
        paymentStatus: '',
        verified: verifiedSet.has(bagCode),
        verifiedAtMs: 0,
        verifiedBy: '',
        shelvedSlot: '',
      };
    })
    .filter((it) => it.bagCode);
}

export function logOutletActivity(action, details = '', metadata = null) {
  logManagerActivity(db, auth, {
    action,
    details,
    metadata,
  });
}

/**
 * Opens a monochrome thermal label print preview (default 60x60mm) reusing
 * the signed-in user's `qrPrintSettings` dimensions.
 */
export async function printThermalOrderTag({
  orderNumber = '',
  customerName = '',
  bagCode = '',
  amount = 0,
  serviceLabel = '',
  storeLabel = 'Bhugaon Outlet',
  slotId = '',
  userUid = null,
}) {
  let dims;
  try {
    dims = await loadProfileQrPrintDims(userUid);
  } catch {
    dims = readCachedQrPrintDims(userUid);
  }
  const normalized = normalizeQrPrintDims(dims);
  const qrText = String(bagCode || orderNumber || 'ANDES').trim().toUpperCase();
  const metrics = computeQrLabelMetrics(normalized, qrText);
  const qrUrl = await generateQrDataUrl(qrText, 400);
  const qrSideMm = Math.max(18, +(metrics.qrMm * 0.72).toFixed(1));

  const win = window.open('', '_blank', 'width=460,height=560');
  if (!win) {
    throw new Error('Popup blocked. Allow popups to print thermal tags.');
  }

  const cleanOrderNo = String(orderNumber || '').trim() || 'DRAFT';
  const cleanName = String(customerName || '').trim() || 'Walk-in Customer';
  const cleanSvc = String(serviceLabel || '').trim();
  const cleanSlot = String(slotId || '').trim();
  const amtText = Number(amount) > 0 ? formatRupees(amount) : '';

  win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Tag ${escHtml(qrText)}</title>
  <style>
    @page { size: ${normalized.widthMm}mm ${normalized.heightMm}mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f1f5f9;
      color: #000000;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 14px;
      background: #ffffff;
      border-bottom: 1px solid #cbd5e1;
    }
    .toolbar span { font-size: 12px; font-weight: 600; color: #334155; }
    .toolbar button {
      background: #1a8cff;
      color: #ffffff;
      border: 0;
      border-radius: 8px;
      padding: 7px 14px;
      font-weight: 700;
      cursor: pointer;
      font-size: 12.5px;
    }
    .wrap { display: flex; justify-content: center; padding: 18px; }
    .tag {
      width: ${normalized.widthMm}mm;
      height: ${normalized.heightMm}mm;
      padding: ${Math.max(1.5, normalized.marginMm)}mm;
      background: #ffffff;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.14);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      text-align: center;
      overflow: hidden;
    }
    .store {
      width: 100%;
      font-size: 6.5pt;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      border-bottom: 0.3mm solid #000000;
      padding-bottom: 0.8mm;
      display: flex;
      justify-content: space-between;
    }
    .qr {
      width: ${qrSideMm}mm;
      height: ${qrSideMm}mm;
      object-fit: contain;
      image-rendering: pixelated;
    }
    .code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11pt;
      font-weight: 900;
      letter-spacing: 0.08em;
      line-height: 1;
    }
    .cust {
      width: 100%;
      font-size: 7.5pt;
      font-weight: 800;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 1.15;
    }
    .meta {
      width: 100%;
      font-size: 6.5pt;
      font-weight: 700;
      display: flex;
      justify-content: space-between;
      border-top: 0.3mm solid #000000;
      padding-top: 0.8mm;
    }
    @media print {
      html, body { background: #ffffff !important; width: ${normalized.widthMm}mm; }
      .toolbar { display: none !important; }
      .wrap { padding: 0 !important; display: block !important; }
      .tag { box-shadow: none !important; margin: 0 !important; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span>${normalized.widthMm} × ${normalized.heightMm} mm Thermal Tag</span>
    <button onclick="window.print()">Print Tag</button>
  </div>
  <div class="wrap">
    <div class="tag">
      <div class="store">
        <span>${escHtml(storeLabel)}</span>
        <span>${escHtml(cleanSlot || cleanOrderNo)}</span>
      </div>
      <img class="qr" src="${qrUrl}" alt="${escHtml(qrText)}" />
      <div class="code">${escHtml(qrText)}</div>
      <div class="cust">${escHtml(cleanName)}</div>
      <div class="meta">
        <span>${escHtml(cleanSvc || 'Laundry')}</span>
        <span>${escHtml(amtText || cleanOrderNo)}</span>
      </div>
    </div>
  </div>
</body>
</html>`);
  win.document.close();
}

export function formatAgeHours(ms) {
  if (!ms) return '';
  const diffH = Math.max(0, Math.floor((Date.now() - ms) / 3600000));
  if (diffH < 1) {
    const mins = Math.max(1, Math.floor((Date.now() - ms) / 60000));
    return `${mins}m`;
  }
  if (diffH < 48) return `${diffH}h`;
  const days = Math.floor(diffH / 24);
  const remH = diffH % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}
