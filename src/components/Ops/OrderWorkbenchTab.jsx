import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  FlaskConical,
  IndianRupee,
  Loader2,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Repeat,
  Save,
  Search,
  Trash2,
  Truck,
  User,
  X,
} from 'lucide-react';
import {
  assignRiderToOrder,
  auth,
  cancelOrderAsManager,
  db,
  fetchActiveRiders,
  fetchDeliveryPolicy,
  fetchPricesCatalog,
  unassignRiderFromOrder,
  maskPhone,
} from '../../firebase';
import { pickupDay, resolveDeliveryFeeForOrder } from '../../lib/orders';
import { HistoryList } from './shared';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { ConfirmDeleteModal, MetricFormulaEye, StatusPill, formatStatusLabel } from '../ui';
import { getExplainerItem } from '../../lib/managerExplainers';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { logManagerActivity } from '../../lib/staffActivityLog';
import { ALL_AREA_NAMES, extractOrderCoordinates, resolveActivatedArea } from '../../lib/puneAreas';
import {
  BAG_STAGES,
  bagDisplayCode,
  bagIsInCirculation,
  canonicalServiceDisplay,
  parseBagCode,
  stripBagAliasesFromOrderDoc,
  WORKFLOW_LANES,
} from '../../lib/darkStore';
import {
  buildCompactServiceBreakdown,
  buildOrderServiceBreakdownFromLines,
  reconcileExclusiveWashLines,
  washBucketFromHint,
} from '../../lib/orderBagDetails';
import { formatIst24h, formatSlot24h } from '../../lib/timeFormat';
import { todayIstDay } from '../../lib/delayClassification';
import { isPureStoreWalkIn } from '../../lib/dispatchTracker';
import {
  canCancelOrDeleteOrder,
  fmtInrPlain,
  getOrderPartialMeta,
  isTerminalOrderStatus as isTerminalOrderObj,
  previewEditedTotalDue,
} from '../../lib/partialDelivery';
import OrderLocationPinPicker from './OrderLocationPinPicker';

// Strictly mirror Firestore rules so direct client writes never touch assignment or server-only fields.
const ASSIGNMENT_KEYS = new Set([
  'riderId', 'pickupRiderId', 'deliveryRiderId', 'assigned', 'assignedAt', 'assignedBy',
  'assignmentMethod', 'assignmentQueuedLeg', 'assignmentQueueReason', 'needsManualAssignment',
  'autoAssignLocked', 'routeDate', 'unassigned', 'unassignedAt', 'unassignedBy',
]);

const SERVER_ONLY_KEYS = new Set([
  'paidAmount', 'paymentVerifiedByServer', 'reconciledByWebhook', 'couponMismatch', 'paymentShortfall',
  'promoMismatch', 'promoMismatchDetails', 'serverPromotionDiscount', 'walletRefundNeedsReview',
  'legacyUserId', 'globalOrderNumber', 'campaign', 'pickupOtp', 'deliveryOtp', 'pickupOtpVerified',
  'deliveryOtpVerified', 'pickupOtpVerifiedAt', 'deliveryOtpVerifiedAt', 'pickupOtpVerifiedBy',
  'deliveryOtpVerifiedBy', 'pickupOtpAttempts', 'deliveryOtpAttempts', 'pickupOtpGeneratedAt',
  'deliveryOtpGeneratedAt', 'pickupOtpResentAt', 'deliveryOtpResentAt', 'pickupOtpResendCount',
  'pickupOtpLastFailedAt', 'deliveryOtpLastFailedAt', 'pickupOtpFallbackUsed', 'deliveryOtpFallbackUsed',
  'pickupOtpWhatsAppSentAt', 'deliveryOtpWhatsAppSentAt', 'otpVerified', 'subscriptionCover',
]);

const FORBIDDEN_NAMES = new Set([
  'unknown', 'unknown order', 'unknown customer', 'unnamed', 'unnamed customer', 'andes customer',
  'website customer', 'regular customer', 'customer', 'walk-in', 'walk in', 'walk-in customer',
  'walkin', 'user', 'guest', 'n/a', 'na', 'none', 'null', 'undefined',
]);

function isValidCustomerName(raw) {
  const s = String(raw || '').trim();
  if (s.length < 2) return false;
  if (/^[0-9\s\-_.,/#+()]+$/.test(s)) return false;
  return !FORBIDDEN_NAMES.has(s.toLowerCase());
}

const CANONICAL_STATUSES = [
  'pending',
  'confirmed',
  'pickup partner on the way',
  'order picked up',
  'reached laundry facility',
  'processing',
  'washing',
  'drying',
  'ironing',
  'ready for delivery',
  'delivery partner on the way',
  'out for delivery',
  'delivered',
  'cancelled',
];

const PAYMENT_STATUSES = [
  { id: 'pending', label: 'Pending / Unpaid' },
  { id: 'partial', label: 'Partial Paid' },
  { id: 'completed', label: 'Paid (Completed)' },
  { id: 'failed', label: 'Failed' },
];

const CANCEL_REASONS = [
  'Outside Service Area',
  'Duplicate Order',
  'Customer Unavailable',
  'SLA / Delay',
  'Test / Internal',
  'Other',
];

const PAYMENT_METHODS = [
  { id: 'UPI', label: 'UPI (Default)' },
  { id: 'Online', label: 'Online' },
  { id: 'Wallet', label: 'Wallet' },
];

const SLOT_OPTIONS = [
  '08:00 - 10:00',
  '10:00 - 12:00',
  '12:00 - 14:00',
  '14:00 - 16:00',
  '16:00 - 18:00',
  '18:00 - 20:00',
  '18:00 - 22:00',
  '20:00 - 22:00',
];

const CORE_QUICK_SERVICES = [
  { name: 'Wash & Fold', group: 'wash_fold', isKg: true, fallbackRate: 59 },
  { name: 'Wash & Iron', group: 'wash_iron', isKg: true, fallbackRate: 89 },
  { name: 'Dry Cleaning', group: 'dry_clean', isKg: false, fallbackRate: 49 },
  { name: 'Only Iron', group: 'iron', isKg: false, fallbackRate: 10 },
  { name: 'Shoes & Bags', group: 'shoes', isKg: false, fallbackRate: 199 },
];

const toNum = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const round1 = (v) => Math.round(toNum(v) * 10) / 10;
const round0 = (v) => Math.round(toNum(v));

function cleanObj(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.filter((v) => v !== undefined).map(cleanObj);
  if (typeof obj.toDate === 'function' || obj._methodName) return obj;
  const out = {};
  Object.entries(obj).forEach(([k, v]) => {
    if (v === undefined) return;
    out[k] = cleanObj(v);
  });
  return out;
}

function sanitizeCartPatch(obj) {
  const clean = {};
  Object.entries(obj).forEach(([k, v]) => {
    if (ASSIGNMENT_KEYS.has(k) || SERVER_ONLY_KEYS.has(k)) return;
    if (v !== undefined) clean[k] = v;
  });
  return clean;
}

function groupFromName(raw) {
  const s = String(raw || '').toLowerCase().replace(/_/g, ' ');
  if (s.includes('wash') && s.includes('iron')) return 'wash_iron';
  if (s.includes('wash') && (s.includes('fold') || s.includes('dry'))) return 'wash_fold';
  if (s.includes('shoe') || s.includes('sneaker') || s.includes('bag') || s.includes('loafer') || s.includes('sandal')) return 'shoes';
  if (s.includes('dry')) return 'dry_clean';
  if (s.includes('iron') || s.includes('steam') || s.includes('press')) return 'iron';
  return 'other';
}

function laneFromGroup(group) {
  if (group === 'wash_iron') return 'wash_iron';
  if (group === 'wash_fold') return 'wash_fold';
  if (group === 'dry_clean') return 'dry_clean';
  if (group === 'shoes') return 'shoes';
  if (group === 'iron') return 'iron_only';
  return 'wash_fold';
}

function dateInputStr(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    const p = Date.parse(s);
    if (!Number.isNaN(p)) return new Date(p + 5.5 * 3600e3).toISOString().slice(0, 10);
    return '';
  }
  if (typeof raw?.toDate === 'function') {
    try { return new Date(raw.toDate().getTime() + 5.5 * 3600e3).toISOString().slice(0, 10); } catch { return ''; }
  }
  if (typeof raw?.seconds === 'number') {
    return new Date(raw.seconds * 1000 + 5.5 * 3600e3).toISOString().slice(0, 10);
  }
  return '';
}

function fullAddressOf(order) {
  if (!order) return '';
  if (typeof order.address === 'string' && order.address.trim()) return order.address.trim();
  if (typeof order.deliveryAddress === 'string' && order.deliveryAddress.trim()) return order.deliveryAddress.trim();
  if (order.deliveryAddress && typeof order.deliveryAddress === 'object') {
    const { scAddress, addressLine, address, userEnteredAddress, scCity, scZip, pincode } = order.deliveryAddress;
    return [addressLine || scAddress || address || userEnteredAddress, scCity, scZip || pincode].filter(Boolean).join(', ');
  }
  if (order.location && typeof order.location === 'object') {
    return [order.userEnteredAddress, order.location.address || order.location.userEnteredAddress]
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .join(', ');
  }
  return order.userEnteredAddress || order.customerAddress || '';
}

function normalizePriceKey(s) {
  return String(s || '').toLowerCase().replace(/_(regular|instant|premium|express|deal)$/i, '').replace(/\s+/g, ' ').trim();
}

function buildCatalogList(docs) {
  const list = [];
  const byKey = {};
  docs.forEach((d) => {
    const data = d.data() || {};
    const status = String(data.status || '').toLowerCase();
    if (data.isActive === false || status === 'hidden' || status === 'archived') return;
    const name = String(data.serviceName || data.name || '').trim();
    if (!name) return;
    const rateKg = toNum(data.rateByKg ?? data.pricePerKg ?? 0);
    const ratePc = toNum(data.rateByPiece ?? data.rateByPair ?? data.pricePerPiece ?? data.price ?? 0);
    const isKg = rateKg > 0 && (groupFromName(name) === 'wash_fold' || groupFromName(name) === 'wash_iron' || ratePc === 0);
    const entry = {
      id: d.id,
      name,
      category: data.category || '',
      group: groupFromName(`${data.category || ''} ${name}`),
      isKg,
      rateKg,
      ratePc,
      rate: isKg ? rateKg : ratePc,
    };
    list.push(entry);
    byKey[normalizePriceKey(name)] = entry;
    if (Array.isArray(data.subServices)) {
      data.subServices.forEach((sub, idx) => {
        if (!sub || typeof sub !== 'object') return;
        const subStatus = String(sub.status || '').toLowerCase();
        if (sub.isActive === false || subStatus === 'hidden' || subStatus === 'archived') return;
        const subName = String(sub.serviceName || sub.name || '').trim();
        if (!subName) return;
        const sKg = toNum(sub.rateByKg ?? sub.pricePerKg ?? 0);
        const sPc = toNum(sub.rateByPiece ?? sub.rateByPair ?? sub.price ?? 0);
        const sIsKg = sKg > 0 && (groupFromName(subName) === 'wash_fold' || groupFromName(subName) === 'wash_iron' || sPc === 0);
        const sEntry = {
          id: `${d.id}_sub_${idx}`,
          name: `${name} (${subName})`,
          category: data.category || '',
          group: groupFromName(`${data.category || ''} ${name} ${subName}`),
          isKg: sIsKg,
          rateKg: sKg,
          ratePc: sPc,
          rate: sIsKg ? sKg : sPc,
        };
        list.push(sEntry);
        byKey[normalizePriceKey(subName)] = sEntry;
        byKey[normalizePriceKey(sEntry.name)] = sEntry;
      });
    }
  });
  return { list: list.sort((a, b) => a.name.localeCompare(b.name)), byKey };
}

function lookupCatalogRate(name, isKg, byKey) {
  const k = normalizePriceKey(name);
  const direct = byKey[k];
  if (direct) return isKg ? (direct.rateKg || direct.rate || 0) : (direct.ratePc || direct.rate || 0);
  if (k.includes('wash') && k.includes('iron')) {
    const m = byKey['wash & iron'] || byKey['wash and iron'];
    return m ? (m.rateKg || m.rate || 89) : 89;
  }
  if (k.includes('wash') && k.includes('fold')) {
    const m = byKey['wash & fold'] || byKey['wash and fold'];
    return m ? (m.rateKg || m.rate || 59) : 59;
  }
  if (k.includes('dry')) {
    const m = byKey['dry cleaning'] || byKey['dry clean'];
    return m ? (m.ratePc || m.rate || 49) : 49;
  }
  if (k.includes('shoe')) return 199;
  if (k.includes('iron')) return 10;
  return 0;
}

function extractLinesFromOrder(order, ver, catalogByKey) {
  const out = [];
  if (Array.isArray(ver?.lines) && ver.lines.length > 0) {
    ver.lines.forEach((l, i) => {
      const name = String(l.name || l.label || l.service || '').trim();
      if (!name) return;
      const g = l.group || groupFromName(name);
      const isKg = g === 'wash_fold' || g === 'wash_iron';
      const rate = toNum(l.rate || l.unitRate) || lookupCatalogRate(name, isKg, catalogByKey);
      out.push({ uid: `ver_${i}_${Date.now()}`, name, group: g, isKg, kg: toNum(l.kg ?? l.weight), qty: Math.round(toNum(l.qty ?? l.quantity ?? l.pieces ?? (isKg ? 0 : 1))), rate });
    });
    return out;
  }
  if (Array.isArray(order?.serviceBreakdown) && order.serviceBreakdown.length > 0) {
    order.serviceBreakdown.forEach((l, i) => {
      const name = String(l.name || l.serviceType || '').trim();
      if (!name) return;
      const g = groupFromName(name);
      const isKg = g === 'wash_fold' || g === 'wash_iron';
      const kg = toNum(l.weight ?? l.kg);
      const qty = Math.round(toNum(l.quantity ?? l.pieces ?? l.qty ?? (isKg ? 0 : 1)));
      const inferred = isKg && kg > 0 && toNum(l.amount) > 0 ? round0(toNum(l.amount) / kg) : (!isKg && qty > 0 && toNum(l.amount) > 0 ? round0(toNum(l.amount) / qty) : 0);
      const rate = toNum(l.rate || l.unitRate) || inferred || lookupCatalogRate(name, isKg, catalogByKey);
      out.push({ uid: `sb_${i}_${Date.now()}`, name, group: g, isKg, kg, qty, rate });
    });
    return out;
  }
  const seen = new Set();
  const push = (nameRaw, qtyVal, kgVal, rateVal) => {
    const clean = String(nameRaw || '').replace(/_(regular|instant|premium|deal)$/i, '').replace(/_/g, ' ').trim();
    if (!clean) return;
    const lk = clean.toLowerCase();
    if (seen.has(lk)) return;
    seen.add(lk);
    const g = groupFromName(clean);
    const isKg = g === 'wash_fold' || g === 'wash_iron';
    out.push({
      uid: `raw_${out.length}_${Date.now()}`,
      name: clean,
      group: g,
      isKg,
      kg: toNum(kgVal),
      qty: Math.round(toNum(qtyVal || (isKg ? 0 : 1))),
      rate: toNum(rateVal) || lookupCatalogRate(clean, isKg, catalogByKey),
    });
  };
  if (order?.perKgDetails && typeof order.perKgDetails === 'object') {
    Object.entries(order.perKgDetails).forEach(([k, v]) => push(k, v?.count ?? v?.qty ?? v?.quantity ?? 0, v?.weight ?? v?.kg ?? order.clothesWeightKg ?? order.weight ?? 0, v?.rate));
  }
  if (Array.isArray(order?.services)) {
    order.services.forEach((s) => {
      if (typeof s === 'string') push(s, 1, 0, 0);
      else if (s && typeof s === 'object') push(s.serviceName || s.service || s.name, s.quantity ?? s.pieces ?? s.qty ?? 1, s.weight ?? s.kg ?? 0, s.rate ?? s.unitRate ?? 0);
    });
  } else if (order?.services && typeof order.services === 'object') {
    Object.entries(order.services).forEach(([k, v]) => push(k, typeof v === 'number' ? v : toNum(v?.quantity ?? v?.qty ?? 1), 0, typeof v === 'object' ? v?.rate : 0));
  }
  if (Array.isArray(order?.extraServices)) {
    order.extraServices.forEach((s) => {
      if (s && typeof s === 'object') push(s.name || s.service || s.serviceName, s.quantity ?? s.qty ?? 1, s.weightKg ?? s.weight ?? 0, s.rate ?? s.unitRate ?? 0);
    });
  }
  if (out.length === 0 && (order?.service || toNum(order?.clothesWeightKg ?? order?.weight) > 0)) {
    push(order?.service || 'Wash & Fold', toNum(order?.clothesCount ?? order?.items ?? 0), toNum(order?.clothesWeightKg ?? order?.weight ?? 0), order?.ratePerKg);
  }
  return out;
}

const cardStyle = {
  background: 'var(--ck-surface-2)',
  border: '1px solid var(--ck-border)',
  borderRadius: 14,
  padding: 16,
  color: 'var(--ck-text)',
};
const lblStyle = {
  display: 'block',
  fontSize: 10.5,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: 'var(--ck-text-dim)',
  marginBottom: 4,
};
const inputStyle = {
  width: '100%',
  border: '1px solid var(--ck-border-strong)',
  borderRadius: 10,
  padding: '8px 10px',
  fontSize: 12.5,
  fontWeight: 600,
  color: 'var(--ck-text)',
  background: 'var(--ck-surface)',
  boxSizing: 'border-box',
};
const navyBtn = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  background: 'var(--ck-accent)',
  color: '#ffffff',
  border: '1px solid transparent',
  borderRadius: 10,
  padding: '8px 14px',
  fontSize: 12,
  fontWeight: 700,
  cursor: 'pointer',
};
const blueBtn = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  background: 'var(--ck-accent)',
  color: '#ffffff',
  border: '1px solid transparent',
  borderRadius: 10,
  padding: '8px 14px',
  fontSize: 12,
  fontWeight: 700,
  cursor: 'pointer',
};
const outlineBtn = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  background: 'var(--ck-surface)',
  color: 'var(--ck-accent-2)',
  border: '1px solid var(--ck-accent-border)',
  borderRadius: 10,
  padding: '7px 12px',
  fontSize: 11.5,
  fontWeight: 700,
  cursor: 'pointer',
};

export default function OrderWorkbenchTab({
  initialOrderId = '',
  deepLinkOrderId = '',
  onOrderLoaded = null,
  isViewer = false,
  user = null,
  permissions = {},
  isAdmin = false,
  isDeveloper = false,
}) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openBag, openRider } = useOpsNavigation();
  const canDeleteOrder = Boolean(!isViewer && (isAdmin || permissions?.canDelete));
  const [showCashFallback, setShowCashFallback] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [cancelReasonChoice, setCancelReasonChoice] = useState(CANCEL_REASONS[0]);
  const [confirmModal, setConfirmModal] = useState(null); // { title, message, confirmLabel, danger, onConfirm }
  const [unassignPrompt, setUnassignPrompt] = useState(null); // { reason }
  const effectiveInitialOrderId = initialOrderId || deepLinkOrderId || '';
  const [lookupText, setLookupText] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [lookupResults, setLookupResults] = useState([]);
  const [recentOrders, setRecentOrders] = useState([]);
  const [showRecent, setShowRecent] = useState(true);

  const [activeOrderRef, setActiveOrderRef] = useState(() =>
    effectiveInitialOrderId ? { id: String(effectiveInitialOrderId), col: 'cartdetails' } : null
  );
  const [orderDoc, setOrderDoc] = useState(null);
  const [verDoc, setVerDoc] = useState(null);
  const [linkedBagDocs, setLinkedBagDocs] = useState([]);
  const [freeBags, setFreeBags] = useState([]);
  const [allJuteBags, setAllJuteBags] = useState([]);
  const [slots, setSlots] = useState([]);
  const [riders, setRiders] = useState([]);
  const [catalog, setCatalog] = useState({ list: [], byKey: {} });
  const [loadingOrder, setLoadingOrder] = useState(false);

  const initializedKeyRef = useRef('');
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const linkedBagDocsRef = useRef([]);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  useEffect(() => { linkedBagDocsRef.current = linkedBagDocs; }, [linkedBagDocs]);
  useOverlayEscape(Boolean(confirmModal), () => setConfirmModal(null));
  useOverlayEscape(Boolean(unassignPrompt), () => setUnassignPrompt(null));
  const [orderForm, setOrderForm] = useState(null);
  const [serviceLines, setServiceLines] = useState([]);
  const [bagEdits, setBagEdits] = useState([]);
  const [paymentForm, setPaymentForm] = useState(null);
  const [showPinPicker, setShowPinPicker] = useState(false);

  const [catalogQuery, setCatalogQuery] = useState('');
  const [customSvcName, setCustomSvcName] = useState('');
  const [customSvcIsKg, setCustomSvcIsKg] = useState(false);
  const [customSvcRate, setCustomSvcRate] = useState('');

  const [attachOpen, setAttachOpen] = useState(false);
  const [attachCodeInput, setAttachCodeInput] = useState('');
  const [attachSelectedBagId, setAttachSelectedBagId] = useState('');
  const [attachLane, setAttachLane] = useState('wash_fold');
  const [attachWeightKg, setAttachWeightKg] = useState('');
  const [attachPieces, setAttachPieces] = useState('');
  const [attachSlotId, setAttachSlotId] = useState('');
  const [attachNote, setAttachNote] = useState('');
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachErr, setAttachErr] = useState('');

  const [riderPickerOpen, setRiderPickerOpen] = useState(false);
  const [riderBusy, setRiderBusy] = useState(false);
  const [selectedRiderId, setSelectedRiderId] = useState('');

  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState('');
  const [toast, setToast] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [deliveryPolicy, setDeliveryPolicy] = useState(null);

  const showToast = (msg) => {
    setToast(msg);
    notify.success(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? '' : c)), 4500);
  };

  useEffect(() => {
    fetchPricesCatalog().then((catMap) => {
      if (!catMap) return;
      const docsLike = Object.entries(catMap).map(([id, v]) => ({ id, data: () => v }));
      setCatalog(buildCatalogList(docsLike));
    }).catch(() => {});
    fetchActiveRiders().then(setRiders).catch(() => {});
    fetchDeliveryPolicy().then((p) => { if (p) setDeliveryPolicy(p); }).catch(() => {});
    const u1 = onSnapshot(query(collection(db, 'dark_store_slots'), limit(500)), (snap) => setSlots(snap.docs.map((d) => ({ slotId: d.id, ...d.data() }))), () => {});
    const u2 = onSnapshot(query(collection(db, 'jute_bags'), limit(600)), (snap) => {
      const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setAllJuteBags(all);
      const free = all.filter((b) => !b.retired_legacy_bag && !bagIsInCirculation(b));
      setFreeBags(free.sort((a, b) => bagDisplayCode(a).localeCompare(bagDisplayCode(b))));
    }, () => {});
    const u3 = onSnapshot(query(collection(db, 'cartdetails'), orderBy('createdAt', 'desc'), limit(15)), (snap) => {
      setRecentOrders(snap.docs.map((d) => ({ id: d.id, _collection: 'cartdetails', ...d.data() })));
    }, () => {});
    return () => { u1(); u2(); u3(); };
  }, []);

  useEffect(() => {
    if (initialOrderId && String(initialOrderId) !== activeOrderRef?.id) {
      initializedKeyRef.current = '';
      setActiveOrderRef({ id: String(initialOrderId), col: 'cartdetails' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderId]);

  const buildBagEditRows = useCallback((ord, matches, byKey = null) => {
    const seenKeys = new Set();
    const rows = (matches || []).map((b) => {
      for (const k of [b.id, b.short_code, b.pending_short_code]) {
        const norm = String(k || '').trim().toUpperCase();
        if (norm) seenKeys.add(norm);
      }
      return {
        id: b.id,
        code: bagDisplayCode(b) || b.id,
        status: b.status || 'at_store',
        service_lane: b.service_lane || 'wash_fold',
        current_service: b.current_service || canonicalServiceDisplay(b.service_lane || 'wash_fold'),
        split_note: b.split_note || b.bag_contents_note || '',
        weight_kg: b.weight_kg !== undefined && b.weight_kg !== null && b.weight_kg !== '' ? String(b.weight_kg) : (b.weightKg != null ? String(b.weightKg) : ''),
        cloth_count: b.cloth_count !== undefined && b.cloth_count !== null && b.cloth_count !== '' ? String(b.cloth_count) : (b.verified_cloth_count != null ? String(b.verified_cloth_count) : ''),
        slot_id: String(b.slot_id || '').trim(),
        orig_slot_id: String(b.slot_id || '').trim(),
        bag_stage: String(b.bag_stage || 'at_store_intake'),
        conflict_flag: Boolean(b.conflict_flag),
        is_orphan: false,
      };
    });
    const addOrphan = (rawId, svcHint = '') => {
      const bid = String(rawId || '').trim();
      if (!bid || seenKeys.has(bid.toUpperCase())) return;
      seenKeys.add(bid.toUpperCase());
      const liveDoc = byKey ? byKey.get(bid.toUpperCase()) : null;
      rows.push({
        id: bid,
        code: liveDoc ? (bagDisplayCode(liveDoc) || bid) : bid,
        status: liveDoc?.status || 'unassigned',
        service_lane: liveDoc?.service_lane || 'wash_fold',
        current_service: String(svcHint || liveDoc?.current_service || ''),
        split_note: '',
        weight_kg: '',
        cloth_count: '',
        slot_id: '',
        orig_slot_id: '',
        bag_stage: '',
        conflict_flag: Boolean(liveDoc?.conflict_flag),
        is_orphan: true,
      });
    };
    if (Array.isArray(ord?.bags)) {
      ord.bags.forEach((e) => addOrphan(e?.bagId || e?.bag_id || e?.id, e?.service || ''));
    }
    if (Array.isArray(ord?.juteBagIds)) {
      ord.juteBagIds.forEach((id) => addOrphan(id, ''));
    }
    return rows;
  }, []);

  const hydrateFormsFromDocs = useCallback((ord, ver, bags, colName, allBagsByKey = null) => {
    if (!ord) return;
    const coords = extractOrderCoordinates(ord, null);
    const fullAddr = fullAddressOf(ord);
    const area = resolveActivatedArea({ areaKey: ord.areaKey || '', text: `${ord.area || ''} ${fullAddr}`, lat: coords?.lat ?? null, lng: coords?.lng ?? null, allowStoreHqFallback: false }) || ord.area || '';
    const rawStatus = String(ord.status || 'pending').trim().toLowerCase();
    const isCancelled = rawStatus.includes('cancel');

    setOrderForm({
      collection: colName,
      customerName: String(ord.userName || ord.customerName || ord.name || '').trim(),
      customerPhone: String(ord.userMobile || ord.phone || ord.customerPhone || '').trim(),
      status: CANONICAL_STATUSES.includes(rawStatus) ? rawStatus : (isCancelled ? 'cancelled' : rawStatus || 'pending'),
      cancelReason: String(ord.cancellationReason || '').trim(),
      area,
      address: fullAddr,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      pickupDate: dateInputStr(ord.pickupDate || ord.scheduledPickupDate || ord.date),
      pickupSlot: formatSlot24h(ord.pickupSlot || ord.pickupTimeSlot || (typeof ord.pickupTime === 'string' && ord.pickupTime.includes(':') ? ord.pickupTime : '')),
      dropDate: dateInputStr(ord.dropDate || ord.deliveryDate || ord.scheduledDropDate),
      dropSlot: formatSlot24h(ord.dropSlot || ord.dropTimeSlot || (typeof ord.dropTime === 'string' && ord.dropTime.includes(':') ? ord.dropTime : '')),
      darkStoreNote: String(ord.dark_store_note || '').trim(),
      customerNote: String(ord.customerNote || ord.instructions || ord.note || ord.notes || '').trim(),
      isSubscriptionOrder: Boolean(ord.isSubscriptionOrder || ord.subscriptionCovered || ord.usedSubscription),
      subscriptionKgUsed: String(ord.subscriptionKgUsed ?? ''),
      andesPassApplied: Boolean(ord.andesPassApplied),
      deliveredDate: dateInputStr(ord.deliveredAt || ord.deliveryCompletedAt || ord.completedAt),
      isBackdatedCleanup: Boolean(ord.manualDeliveredBackdated || ord.deliverySource === 'manual_cleanup'),
      autoReleaseBagsOnDeliver: true,
      isStorePickup: isPureStoreWalkIn(ord),
      isEmployeeOrder: Boolean(ord.isEmployeeOrder),
      employeeName: String(ord.employeeName || '').trim(),
      isTestOrder: Boolean(ord.isTestOrder || ord.isTest || ord.testOrder),
    });

    setServiceLines(extractLinesFromOrder(ord, ver, catalog.byKey));

    setBagEdits(buildBagEditRows(ord, bags, allBagsByKey));

    const totalRaw = toNum(ord.totalCost ?? ord.totalAmount ?? ord.finalAmount ?? ord.amount ?? ver?.payment?.amount ?? 0);
    const walletRaw = toNum(ord.walletAmountUsed ?? ord.breakdown?.fees?.walletAmountUsed ?? ver?.payment?.walletUsed ?? 0);
    const ordMeta = getOrderPartialMeta(ord, { liveBags: bags, verification: ver });
    const rawPayStatus = String(ord.paymentStatus || ver?.payment?.status || '').toLowerCase().trim();
    const isPaidBool = !ordMeta.hasExplicitSplitDue && (ordMeta.isFullyPaid || rawPayStatus === 'paid' || rawPayStatus === 'completed' || ord.paymentDoneOnDelivery === true || ord.isPaid === true);
    const explicitNonZeroPaid = ordMeta.amountPaid > 0
      ? ordMeta.amountPaid
      : (ord.paidAmount !== undefined && ord.paidAmount !== null && ord.paidAmount !== '' && toNum(ord.paidAmount) > 0
        ? toNum(ord.paidAmount)
        : (ord.manualPaidAmount !== undefined && ord.manualPaidAmount !== null && ord.manualPaidAmount !== '' && toNum(ord.manualPaidAmount) > 0
          ? toNum(ord.manualPaidAmount)
          : (ver?.payment?.paidAmount !== undefined && ver?.payment?.paidAmount !== null && ver?.payment?.paidAmount !== '' && toNum(ver.payment.paidAmount) > 0
            ? toNum(ver.payment.paidAmount)
            : null)));
    const alreadyPaid = explicitNonZeroPaid !== null
      ? explicitNonZeroPaid
      : (isPaidBool ? Math.max(0, round0(totalRaw - walletRaw)) : 0);

    setPaymentForm({
      status: ordMeta.hasExplicitSplitDue && ordMeta.amountDue > 0
        ? 'partial'
        : (isPaidBool ? 'completed' : (rawPayStatus === 'partial' ? 'partial' : (rawPayStatus === 'failed' ? 'failed' : 'pending'))),
      method: String(ord.paymentMethodOnDelivery || ord.paymentMethod || ver?.payment?.method || 'Doorstep Payment').trim() || 'Doorstep Payment',
      deliveryFee: String(ord.deliveryFee ?? ord.deliveryCharge ?? ord.breakdown?.fees?.chargesSubtotal ?? 0),
      deliveryFeeManualOverride: Boolean(ord.deliveryFeeManuallyOverridden),
      convenienceFee: String(ord.convenienceFee ?? ord.breakdown?.fees?.convenienceFee ?? 0),
      discount: String(toNum(ord.couponDiscount ?? ord.breakdown?.couponDiscount ?? 0) + toNum(ord.promotionDiscount ?? ord.promoDiscount ?? ord.breakdown?.promotionDiscount ?? 0)),
      walletUsed: String(walletRaw),
      alreadyPaid: String(alreadyPaid),
      manualTotalOverride: Boolean(ord.manualAmountOverride),
      manualTotal: String(round0(totalRaw)),
      paymentId: String(ord.paymentId || ord.transactionId || ver?.payment?.paymentId || '').trim(),
      notes: String(ord.paymentNotes || ver?.payment?.notes || '').trim(),
    });
    setSelectedRiderId(ord.deliveryRiderId || ord.riderId || '');
    setDirty(false);
    setSaveErr('');
  }, [catalog.byKey, buildBagEditRows]);

  useEffect(() => {
    const targetId = String(activeOrderRef?.id || '').trim();
    if (!targetId) {
      setOrderDoc(null);
      setVerDoc(null);
      setLinkedBagDocs([]);
      return undefined;
    }
    setLoadingOrder(true);
    let currentOrder = null;
    let currentVer = null;
    let currentBags = [];
    let currentAllBagsByKey = null;
    let resolvedCol = activeOrderRef.col || 'cartdetails';
    let unsubOrder = () => {};
    let unsubVer = () => {};
    let alive = true;

    const maybeHydrate = () => {
      if (!alive || !currentOrder) return;
      const key = `${resolvedCol}:${targetId}`;
      if (initializedKeyRef.current !== key) {
        initializedKeyRef.current = key;
        hydrateFormsFromDocs(currentOrder, currentVer, currentBags, resolvedCol, currentAllBagsByKey);
      }
    };

    const startListeners = (colName) => {
      resolvedCol = colName;
      unsubOrder = onSnapshot(doc(db, colName, targetId), (snap) => {
        if (!alive) return;
        currentOrder = snap.exists() ? { id: snap.id, _collection: colName, ...snap.data() } : null;
        setOrderDoc(currentOrder);
        setLoadingOrder(false);
        if (initializedKeyRef.current === `${resolvedCol}:${targetId}` && !dirtyRef.current && currentOrder) {
          setBagEdits(buildBagEditRows(currentOrder, linkedBagDocsRef.current, currentAllBagsByKey));
        }
        maybeHydrate();
      }, () => setLoadingOrder(false));
      unsubVer = onSnapshot(doc(db, 'managerVerifications', targetId), (snap) => {
        if (!alive) return;
        currentVer = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        setVerDoc(currentVer);
        if (currentOrder && initializedKeyRef.current === `${resolvedCol}:${targetId}` && !dirtyRef.current) {
          setServiceLines(extractLinesFromOrder(currentOrder, currentVer, catalog.byKey));
        }
      }, () => {});
    };

    (async () => {
      const candidates = [activeOrderRef.col || 'cartdetails', 'cartdetails', 'hostels_orders'];
      const seen = new Set();
      for (const c of candidates) {
        if (!c || seen.has(c)) continue;
        seen.add(c);
        const snap = await getDoc(doc(db, c, targetId)).catch(() => null);
        if (snap?.exists()) {
          if (!alive) return;
          startListeners(c);
          return;
        }
      }
      if (alive) {
        setOrderDoc(null);
        setLoadingOrder(false);
        setLookupError(`Order "${targetId}" was not found.`);
      }
    })();

    return () => { alive = false; unsubOrder(); unsubVer(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrderRef?.id, activeOrderRef?.col]);

  // Derive order-linked bags from the single shared allJuteBags listener (0 duplicate reads).
  useEffect(() => {
    const targetId = String(activeOrderRef?.id || '').trim();
    if (!targetId) {
      setLinkedBagDocs([]);
      return;
    }
    const byKey = new Map();
    for (const d of allJuteBags) {
      for (const k of [d.id, d.short_code, d.pending_short_code]) {
        const norm = String(k || '').trim().toUpperCase();
        if (norm) byKey.set(norm, d);
      }
    }
    const matches = allJuteBags.filter((b) => String(b.current_order_id || '').trim() === targetId);
    setLinkedBagDocs(matches);
    if (orderDoc && orderDoc.id === targetId && initializedKeyRef.current === `${orderForm?.collection || 'cartdetails'}:${targetId}` && !dirtyRef.current) {
      setBagEdits(buildBagEditRows(orderDoc, matches, byKey));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allJuteBags, activeOrderRef?.id]);

  const openOrder = (ord) => {
    const id = String(ord?.id || '').trim();
    const col = ord?._collection || 'cartdetails';
    if (!id) return;
    initializedKeyRef.current = '';
    setLookupResults([]);
    setLookupError('');
    setShowRecent(false);
    setActiveOrderRef({ id, col });
    onOrderLoaded?.(id);
  };

  const handleLookup = async (e) => {
    e?.preventDefault?.();
    const raw = String(lookupText || '').trim();
    if (!raw) return;
    setLookupBusy(true);
    setLookupError('');
    setLookupResults([]);
    try {
      const stripped = raw.replace(/^#+/, '').trim();
      const digits = stripped.replace(/\D/g, '');
      const upperCode = parseBagCode(stripped).toUpperCase();
      const foundMap = new Map();
      const addDocMatch = (snap, col) => {
        if (!snap?.exists?.()) return;
        foundMap.set(`${col}:${snap.id}`, { id: snap.id, _collection: col, ...snap.data() });
      };
      const addSnapMatches = (snap, col) => {
        snap?.docs?.forEach((d) => foundMap.set(`${col}:${d.id}`, { id: d.id, _collection: col, ...d.data() }));
      };
      const tasks = [
        getDoc(doc(db, 'cartdetails', stripped)).then((s) => addDocMatch(s, 'cartdetails')).catch(() => {}),
        getDoc(doc(db, 'hostels_orders', stripped)).then((s) => addDocMatch(s, 'hostels_orders')).catch(() => {}),
      ];
      if (digits && digits.length <= 8) {
        const n = Number(digits);
        tasks.push(
          getDocs(query(collection(db, 'cartdetails'), where('globalOrderNumber', '==', n), limit(10))).then((s) => addSnapMatches(s, 'cartdetails')).catch(() => {}),
          getDocs(query(collection(db, 'cartdetails'), where('globalOrderNumber', '==', digits), limit(10))).then((s) => addSnapMatches(s, 'cartdetails')).catch(() => {}),
          getDocs(query(collection(db, 'hostels_orders'), where('globalOrderNumber', '==', n), limit(10))).then((s) => addSnapMatches(s, 'hostels_orders')).catch(() => {})
        );
      }
      if (digits.length >= 10) {
        const last10 = digits.slice(-10);
        for (const v of [last10, `+91${last10}`, `91${last10}`]) {
          tasks.push(
            getDocs(query(collection(db, 'cartdetails'), where('userMobile', '==', v), limit(10))).then((s) => addSnapMatches(s, 'cartdetails')).catch(() => {}),
            getDocs(query(collection(db, 'cartdetails'), where('phone', '==', v), limit(10))).then((s) => addSnapMatches(s, 'cartdetails')).catch(() => {})
          );
        }
      }
      if (upperCode && upperCode.length >= 3 && upperCode.length <= 8) {
        tasks.push(
          getDocs(query(collection(db, 'cartdetails'), where('juteBagIds', 'array-contains', upperCode), limit(10))).then((s) => addSnapMatches(s, 'cartdetails')).catch(() => {}),
          (async () => {
            const byShort = await getDocs(query(collection(db, 'jute_bags'), where('short_code', '==', upperCode), limit(5))).catch(() => null);
            const byId = await getDoc(doc(db, 'jute_bags', upperCode)).catch(() => null);
            const bagRows = [...(byShort?.docs?.map((d) => ({ id: d.id, ...d.data() })) || [])];
            if (byId?.exists?.()) bagRows.push({ id: byId.id, ...byId.data() });
            for (const b of bagRows) {
              const oid = String(b.current_order_id || '').trim();
              if (!oid) continue;
              const col = b.current_collection || 'cartdetails';
              const os = await getDoc(doc(db, col, oid)).catch(() => null);
              if (os?.exists?.()) addDocMatch(os, col);
              else {
                const os2 = await getDoc(doc(db, 'cartdetails', oid)).catch(() => null);
                addDocMatch(os2, 'cartdetails');
              }
            }
          })()
        );
      }
      await Promise.all(tasks);
      const list = Array.from(foundMap.values());
      if (list.length === 0) setLookupError(`No order found for "${raw}". Try order #, doc ID, phone, or 4-char bag code.`);
      else if (list.length === 1) openOrder(list[0]);
      else setLookupResults(list);
    } catch (err) {
      setLookupError(err?.message || 'Lookup failed.');
    } finally {
      setLookupBusy(false);
    }
  };

  const billSummary = useMemo(() => {
    let kgSubtotal = 0;
    let pieceSubtotal = 0;
    let totalServiceKg = 0;
    let totalServicePcs = 0;
    serviceLines.forEach((l) => {
      const kg = Math.max(0, toNum(l.kg));
      const qty = Math.max(0, Math.round(toNum(l.qty)));
      const rate = Math.max(0, toNum(l.rate));
      totalServicePcs += qty;
      if (l.isKg) { totalServiceKg += kg; kgSubtotal += Math.round(kg * rate); }
      else { pieceSubtotal += Math.round(qty * rate); }
    });
    const itemSubtotal = kgSubtotal + pieceSubtotal;
    const autoDel = resolveDeliveryFeeForOrder({
      ...(orderDoc || {}),
      isStorePickup: Boolean(orderForm?.isStorePickup),
      passApplied: Boolean(orderForm?.andesPassApplied),
      passCovered: Boolean(orderForm?.isSubscriptionOrder),
    }, itemSubtotal, deliveryPolicy);
    const deliveryFee = paymentForm?.deliveryFeeManualOverride
      ? Math.max(0, round0(paymentForm?.deliveryFee || 0))
      : autoDel.deliveryFee;
    const convenienceFee = Math.max(0, round0(paymentForm?.convenienceFee || 0));
    const discount = Math.max(0, round0(paymentForm?.discount || 0));
    const computedTotal = Math.max(0, itemSubtotal + deliveryFee + convenienceFee - discount);
    const totalBill = paymentForm?.manualTotalOverride ? Math.max(0, round0(paymentForm?.manualTotal || 0)) : computedTotal;
    const walletUsed = Math.max(0, round0(paymentForm?.walletUsed || 0));
    const alreadyPaid = Math.max(0, round0(paymentForm?.alreadyPaid || 0));
    const remainingDue = round0(totalBill - walletUsed - alreadyPaid);
    return { kgSubtotal, pieceSubtotal, totalServiceKg: round1(totalServiceKg), totalServicePcs, deliveryFee, convenienceFee, discount, computedTotal, totalBill, walletUsed, alreadyPaid, remainingDue };
  }, [serviceLines, paymentForm, orderDoc, orderForm?.isStorePickup, orderForm?.andesPassApplied, orderForm?.isSubscriptionOrder, deliveryPolicy]);

  const partialMeta = useMemo(
    () => getOrderPartialMeta(orderDoc, { liveBags: linkedBagDocs, verification: verDoc }),
    [orderDoc, linkedBagDocs, verDoc],
  );
  const cancelGuard = useMemo(() => canCancelOrDeleteOrder(orderDoc), [orderDoc]);
  const editPreview = useMemo(
    () => previewEditedTotalDue(orderDoc, billSummary.totalBill, verDoc),
    [orderDoc, billSummary.totalBill, verDoc],
  );

  const bagTotals = useMemo(() => {
    let kg = 0;
    let pcs = 0;
    bagEdits.forEach((b) => { kg += Math.max(0, toNum(b.weight_kg)); pcs += Math.max(0, Math.round(toNum(b.cloth_count))); });
    return { kg: round1(kg), pcs, count: bagEdits.length };
  }, [bagEdits]);

  const slotOccupancyMap = useMemo(() => {
    const m = new Map();
    slots.forEach((s) => m.set(s.slotId, Array.isArray(s.bagIds) ? s.bagIds.filter(Boolean).length : 0));
    return m;
  }, [slots]);

  const sortedSlotIds = useMemo(() => {
    const ids = slots.map((s) => s.slotId).filter(Boolean);
    if (!ids.includes('CR1')) ids.push('CR1');
    if (!ids.includes('CR2')) ids.push('CR2');
    return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
  }, [slots]);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return catalog.list.slice(0, 25);
    return catalog.list.filter((c) => `${c.name} ${c.category}`.toLowerCase().includes(q)).slice(0, 30);
  }, [catalog.list, catalogQuery]);

  const markDirty = () => setDirty(true);

  const addServiceLine = (item) => {
    const g = item.group || groupFromName(item.name);
    const isKg = Boolean(item.isKg);
    const rate = toNum(item.rate ?? item.fallbackRate) || lookupCatalogRate(item.name, isKg, catalog.byKey);
    // Allow both Wash & Fold and Wash & Iron (and any other services) side-by-side.
    const dupIdx = serviceLines.findIndex((l) => String(l.name || '').trim().toLowerCase() === String(item.name || '').trim().toLowerCase());
    if (dupIdx >= 0) {
      setServiceLines((prev) => prev.map((l, i) => (i === dupIdx ? { ...l, qty: Math.round(toNum(l.qty)) + 1 } : l)));
      markDirty();
      return;
    }
    setServiceLines((prev) => [...prev, { uid: `new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: item.name, group: g, isKg, kg: isKg ? 1 : 0, qty: isKg ? 0 : 1, rate }]);
    markDirty();
  };

  const switchWashLine = (idx) => {
    setServiceLines((prev) => prev.map((l, i) => {
      if (i !== idx) return l;
      const toIron = l.group === 'wash_fold';
      const nextName = toIron ? 'Wash & Iron' : 'Wash & Fold';
      return { ...l, name: nextName, group: toIron ? 'wash_iron' : 'wash_fold', isKg: true, rate: lookupCatalogRate(nextName, true, catalog.byKey) || (toIron ? 89 : 59) };
    }));
    markDirty();
  };

  const syncBagsToServices = () => {
    if (bagEdits.length === 0) return;
    const byLane = {};
    bagEdits.forEach((b) => {
      const lane = b.service_lane || 'wash_fold';
      if (!byLane[lane]) byLane[lane] = { kg: 0, pcs: 0 };
      byLane[lane].kg += Math.max(0, toNum(b.weight_kg));
      byLane[lane].pcs += Math.max(0, Math.round(toNum(b.cloth_count)));
    });
    setServiceLines((prev) => {
      const next = [...prev];
      Object.entries(byLane).forEach(([lane, totals]) => {
        const idx = next.findIndex((l) => laneFromGroup(l.group) === lane);
        if (idx >= 0) {
          next[idx] = { ...next[idx], ...(totals.kg > 0 ? { kg: round1(totals.kg) } : {}), ...(totals.pcs > 0 ? { qty: totals.pcs } : {}) };
        } else {
          const nm = canonicalServiceDisplay(lane);
          const isKg = lane === 'wash_fold' || lane === 'wash_iron';
          next.push({ uid: `sync_${lane}_${Date.now()}`, name: nm, group: groupFromName(nm), isKg, kg: round1(totals.kg), qty: totals.pcs, rate: lookupCatalogRate(nm, isKg, catalog.byKey) });
        }
      });
      return next;
    });
    markDirty();
    showToast('Synced bag weights and pieces to services.');
  };

  const syncServicesToSingleBag = () => {
    if (bagEdits.length !== 1) return;
    setBagEdits((prev) => prev.map((b, i) => (i === 0 ? {
      ...b,
      weight_kg: billSummary.totalServiceKg > 0 ? String(billSummary.totalServiceKg) : b.weight_kg,
      cloth_count: billSummary.totalServicePcs > 0 ? String(billSummary.totalServicePcs) : b.cloth_count,
    } : b)));
    markDirty();
    showToast('Copied service totals to bag.');
  };

  const executeAttachFreeBag = async (targetBag, cleanSlot) => {
    setAttachBusy(true);
    try {
      const col = orderForm?.collection || 'cartdetails';
      // Fetch fresh bag, order, and slot state to prevent active-bag hijacks or stale slot overwrites.
      const [freshBagSnap, freshOrderSnap, freshSlotSnap] = await Promise.all([
        getDoc(doc(db, 'jute_bags', targetBag.id)).catch(() => null),
        getDoc(doc(db, col, orderDoc.id)).catch(() => null),
        cleanSlot ? getDoc(doc(db, 'dark_store_slots', cleanSlot)).catch(() => null) : Promise.resolve(null),
      ]);
      if (freshBagSnap?.exists()) {
        const liveBag = { id: freshBagSnap.id, ...freshBagSnap.data() };
        if (bagIsInCirculation(liveBag) && String(liveBag.current_order_id || '').trim() !== orderDoc.id) {
          setAttachErr(`Bag ${bagDisplayCode(liveBag)} is already active on Order #${liveBag.order_global_number || liveBag.current_order_id}.`);
          setAttachBusy(false);
          return;
        }
      }
      if (cleanSlot && cleanSlot !== 'CR1' && cleanSlot !== 'CR2' && freshSlotSnap?.exists()) {
        const curSlotIds = Array.isArray(freshSlotSnap.data()?.bagIds) ? freshSlotSnap.data().bagIds : [];
        if (!curSlotIds.includes(targetBag.id) && curSlotIds.length >= 3) {
          setAttachErr(`Rack slot ${cleanSlot} is full (3/3 bags). Choose another slot.`);
          setAttachBusy(false);
          return;
        }
      }
      const liveBag = freshBagSnap?.exists() ? { id: freshBagSnap.id, ...freshBagSnap.data() } : null;
      const prevBagSlot = String(liveBag?.slot_id || targetBag.slot_id || '').trim().toUpperCase();
      const oldSlotSnap = prevBagSlot && prevBagSlot !== cleanSlot
        ? await getDoc(doc(db, 'dark_store_slots', prevBagSlot)).catch(() => null)
        : null;
      const liveOrder = freshOrderSnap?.exists() ? freshOrderSnap.data() || {} : orderDoc;
      const wt = String(attachWeightKg).trim() !== '' ? Math.max(0, round1(attachWeightKg)) : null;
      const pcs = String(attachPieces).trim() !== '' ? Math.max(0, Math.round(toNum(attachPieces))) : null;
      const svcLabel = canonicalServiceDisplay(attachLane);
      const bagCode = bagDisplayCode(targetBag) || targetBag.id;
      const isStorePickupOrder = Boolean(liveOrder.isStorePickup || orderForm?.isStorePickup || liveOrder.deliverySelected === false);
      const batch = writeBatch(db);
      batch.set(doc(db, 'jute_bags', targetBag.id), cleanObj({
        status: 'at_store',
        bag_stage: 'at_store_intake',
        service_lane: attachLane,
        current_service: svcLabel,
        current_order_id: orderDoc.id,
        current_collection: col,
        current_customer_name: orderForm?.customerName || liveOrder.userName || '',
        order_global_number: liveOrder.globalOrderNumber || null,
        slot_id: cleanSlot || null,
        split_note: attachNote.trim(),
        area_zone: orderForm?.area || liveOrder.area || '',
        ...(isStorePickupOrder ? { is_store_pickup: true } : { is_store_pickup: false }),
        ...(wt !== null ? { weight_kg: wt } : {}),
        ...(pcs !== null ? { cloth_count: pcs, cloth_count_verified: pcs, verified_cloth_count: pcs } : {}),
        awaiting_crate_return: false,
        conflict_flag: false,
        conflict_status: null,
        conflict_reason: null,
        conflict_slot_id: null,
        conflict_order_id: null,
        conflict_order_number: null,
        conflict_customer_name: null,
        conflict_previous_order_id: null,
        conflict_detected_at: null,
        assigned_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      }), { merge: true });
      if (prevBagSlot && prevBagSlot !== cleanSlot && oldSlotSnap?.exists()) {
        const remIds = (Array.isArray(oldSlotSnap.data()?.bagIds) ? oldSlotSnap.data().bagIds : []).filter((x) => x !== targetBag.id);
        batch.set(doc(db, 'dark_store_slots', prevBagSlot), { slotId: prevBagSlot, bagIds: remIds, usedUnits: remIds.length, updatedAt: serverTimestamp() }, { merge: true });
      }
      if (cleanSlot) {
        const isCrate = cleanSlot === 'CR1' || cleanSlot === 'CR2';
        const curIds = freshSlotSnap?.exists() && Array.isArray(freshSlotSnap.data()?.bagIds)
          ? freshSlotSnap.data().bagIds
          : [];
        const nextIds = Array.from(new Set([...curIds, targetBag.id]));
        batch.set(doc(db, 'dark_store_slots', cleanSlot), {
          slotId: cleanSlot,
          ...(isCrate ? { rackCode: cleanSlot, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
          bagIds: nextIds,
          usedUnits: nextIds.length,
          updatedAt: serverTimestamp(),
        }, { merge: true });
      }
      const nextBags = Array.isArray(liveOrder.bags) ? [...liveOrder.bags] : [];
      if (!nextBags.some((x) => (x?.bagId || x?.bag_id) === targetBag.id)) {
        nextBags.push({ bagId: targetBag.id, bagCode, service: svcLabel, lane: attachLane, ...(wt !== null ? { weightKg: wt } : {}), ...(pcs !== null ? { clothCount: pcs } : {}), ...(attachNote.trim() ? { splitNote: attachNote.trim() } : {}) });
      }
      const nextJuteIds = Array.from(new Set([...(Array.isArray(liveOrder.juteBagIds) ? liveOrder.juteBagIds : []), targetBag.id]));
      batch.set(doc(db, col, orderDoc.id), { bags: nextBags, juteBagIds: nextJuteIds, bagFlow: 'per-order-v2', updatedAt: serverTimestamp() }, { merge: true });
      await batch.commit();

      addDoc(collection(db, 'bag_assignment_history'), {
        event: 'bag_attached_workbench', action: 'bag_attached_workbench', bag_id: targetBag.id, bag_code: bagCode,
        order_id: orderDoc.id,
        ...(orderDoc.globalOrderNumber ? { order_number: String(orderDoc.globalOrderNumber) } : {}),
        ...(orderDoc.userName || orderDoc.customerName ? { customer_name: String(orderDoc.userName || orderDoc.customerName) } : {}),
        service: svcLabel, slot_id: cleanSlot || null, weight_kg: wt, cloth_count: pcs,
        actor_name: user?.displayName || auth.currentUser?.email || 'Manager', by: auth.currentUser?.email || 'manager', portal: 'manager', timestamp: serverTimestamp(),
      }).catch(() => {});
      logManagerActivity(db, auth, { action: 'order_workbench_bag_attached', details: `Attached bag ${bagCode} to #${orderDoc.globalOrderNumber || orderDoc.id}`, metadata: { orderId: orderDoc.id, bagId: targetBag.id } });

      setBagEdits((prev) => [...prev, { id: targetBag.id, code: bagCode, status: 'at_store', service_lane: attachLane, current_service: svcLabel, split_note: attachNote.trim(), weight_kg: wt !== null ? String(wt) : '', cloth_count: pcs !== null ? String(pcs) : '', slot_id: cleanSlot, orig_slot_id: cleanSlot, bag_stage: 'at_store_intake', conflict_flag: false }]);
      setAttachOpen(false);
      setAttachCodeInput('');
      setAttachSelectedBagId('');
      setAttachWeightKg('');
      setAttachPieces('');
      setAttachSlotId('');
      setAttachNote('');
      showToast(`Attached bag ${bagCode}.`);
    } catch (err) {
      setAttachErr(err?.message || 'Failed to attach bag.');
    } finally {
      setAttachBusy(false);
    }
  };

  const handleAttachFreeBag = async () => {
    if (!orderDoc || isViewer || attachBusy) return;
    setAttachErr('');
    const code = parseBagCode(attachCodeInput).toUpperCase();
    let targetBag = null;
    if (attachSelectedBagId) targetBag = freeBags.find((b) => b.id === attachSelectedBagId) || null;
    else if (code) {
      targetBag = freeBags.find((b) => bagDisplayCode(b).toUpperCase() === code || b.id.toUpperCase() === code) || null;
      if (!targetBag) {
        const direct = await getDoc(doc(db, 'jute_bags', code)).catch(() => null);
        if (direct?.exists()) {
          const d = { id: direct.id, ...direct.data() };
          if (bagIsInCirculation(d) && d.current_order_id !== orderDoc.id) {
            setAttachErr(`Bag ${code} is already active on Order #${d.order_global_number || d.current_order_id}.`);
            return;
          }
          targetBag = d;
        }
      }
    }
    if (!targetBag) { setAttachErr('Select a free bag or enter a valid 4-character free bag code.'); return; }
    if (bagEdits.some((b) => b.id === targetBag.id)) { setAttachErr(`Bag ${bagDisplayCode(targetBag)} is already attached.`); return; }
    const cleanSlot = attachSlotId.trim().toUpperCase();
    if (cleanSlot && cleanSlot !== 'CR1' && cleanSlot !== 'CR2') {
      const occ = slotOccupancyMap.get(cleanSlot) || 0;
      if (occ >= 3) { setAttachErr(`Slot ${cleanSlot} is full (3/3 bags).`); return; }
      if (occ > 0) {
        setConfirmModal({
          title: `Share rack slot ${cleanSlot}?`,
          message: `Slot ${cleanSlot} already holds ${occ}/3 bag(s). Share this slot with bag ${bagDisplayCode(targetBag)}?`,
          confirmLabel: 'Share Slot',
          onConfirm: () => executeAttachFreeBag(targetBag, cleanSlot),
        });
        return;
      }
    }
    await executeAttachFreeBag(targetBag, cleanSlot);
  };

  const executeReleaseBag = async (bagRow) => {
    try {
      const col = orderForm?.collection || 'cartdetails';
      const [bagSnap, freshOrderSnap] = await Promise.all([
        getDoc(doc(db, 'jute_bags', bagRow.id)).catch(() => null),
        getDoc(doc(db, col, orderDoc.id)).catch(() => null),
      ]);
      const liveBag = bagSnap?.exists() ? bagSnap.data() || {} : null;
      const liveOrder = freshOrderSnap?.exists() ? freshOrderSnap.data() || {} : orderDoc;
      const slotsToClean = Array.from(
        new Set([bagRow.orig_slot_id, liveBag?.slot_id, liveBag?.conflict_slot_id].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)),
      );
      const slotSnaps = await Promise.all(
        slotsToClean.map((sid) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
      );
      const batch = writeBatch(db);
      const bagBelongsHere = liveBag && (!liveBag.current_order_id || String(liveBag.current_order_id).trim() === orderDoc.id);
      if (bagBelongsHere && !bagRow.is_orphan) {
        batch.set(doc(db, 'jute_bags', bagRow.id), {
          status: 'unassigned', bag_stage: null, service_lane: null, slot_id: null, current_order_id: null, current_collection: null,
          current_customer_name: null, current_customer_phone: null, current_service: null, order_global_number: null,
          area_zone: null, cloth_count: null, cloth_count_verified: null, verified_cloth_count: null, weight_kg: null,
          order_total_kg: null, order_total_pieces: null, service_breakdown: null, split_note: '', is_store_pickup: false,
          priority_pinned: false, priority_pin_note: null,
          assigned_worker_id: null, assigned_worker_name: null, assigned_worker_role: null, assigned_worker_at: null,
          delivery_rack_override: false, delivery_rack_override_rack: null, delivery_rack_override_reason: null,
          bag_notes: [], latest_bag_note: null, latest_bag_note_at: null, latest_bag_note_by: null,
          conflict_flag: false, conflict_status: null, conflict_reason: null, conflict_slot_id: null, conflict_order_id: null,
          conflict_order_number: null, conflict_customer_name: null, conflict_previous_order_id: null, conflict_detected_at: null,
          awaiting_crate_return: true, updated_at: serverTimestamp(),
        }, { merge: true });
      }
      slotSnaps.forEach((sSnap, idx) => {
        const sid = slotsToClean[idx];
        if (!sSnap?.exists()) return;
        const nextIds = (Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : []).filter((x) => x !== bagRow.id);
        batch.set(doc(db, 'dark_store_slots', sid), { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      });
      const { patch: stripPatch } = stripBagAliasesFromOrderDoc(liveOrder, [bagRow.id, bagRow.code, liveBag?.short_code]);
      batch.set(doc(db, col, orderDoc.id), { ...stripPatch, updatedAt: serverTimestamp() }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, { action: 'order_workbench_bag_released', details: `Released bag ${bagRow.code} from #${orderDoc.globalOrderNumber || orderDoc.id}`, metadata: { orderId: orderDoc.id, bagId: bagRow.id } });
      setBagEdits((prev) => prev.filter((b) => b.id !== bagRow.id));
      showToast(`Released bag ${bagRow.code}.`);
    } catch (err) {
      setSaveErr(err?.message || 'Could not release bag.');
      notify.error(err, { title: 'Could not release bag', action: 'OrderWorkbenchTab.releaseBag' });
    }
  };

  const handleReleaseBag = (bagRow) => {
    if (!orderDoc || isViewer) return;
    setConfirmModal({
      title: bagRow.is_orphan ? `Remove stale reference ${bagRow.code}?` : `Release bag ${bagRow.code}?`,
      message: `${bagRow.is_orphan ? 'Remove stale bag reference' : 'Release bag'} ${bagRow.code} from Order #${orderDoc.globalOrderNumber || orderDoc.id}?`,
      confirmLabel: bagRow.is_orphan ? 'Remove Reference' : 'Release Bag',
      danger: true,
      onConfirm: () => executeReleaseBag(bagRow),
    });
  };

  const handleAssignRider = async () => {
    if (!orderDoc || !selectedRiderId || riderBusy) return;
    setRiderBusy(true);
    setSaveErr('');
    try {
      const r = riders.find((x) => x.id === selectedRiderId);
      await assignRiderToOrder(orderDoc.id, selectedRiderId, r?.name || '', orderForm?.collection || 'cartdetails');
      setRiderPickerOpen(false);
      showToast(`Assigned to ${r?.name || 'rider'}.`);
    } catch (err) {
      setSaveErr(err?.message || 'Could not assign rider.');
    } finally {
      setRiderBusy(false);
    }
  };

  const handleUnassignRider = () => {
    if (!orderDoc || riderBusy) return;
    setUnassignPrompt({ reason: 'Unassigned from Order Editor' });
  };

  const executeUnassignRider = async (reason) => {
    if (!orderDoc || riderBusy) return;
    setUnassignPrompt(null);
    setRiderBusy(true);
    setSaveErr('');
    try {
      await unassignRiderFromOrder(orderDoc.id, reason || 'Unassigned from Order Editor', orderForm?.collection || 'cartdetails');
      showToast('Rider unassigned.');
    } catch (err) {
      setSaveErr(err?.message || 'Could not unassign rider.');
    } finally {
      setRiderBusy(false);
    }
  };

  const handleSaveAll = async () => {
    if (!orderDoc || !orderForm || !paymentForm || isViewer || saving) return;
    setSaveErr('');
    if (!isValidCustomerName(orderForm.customerName)) {
      setSaveErr('Enter a valid customer name (at least 2 letters, not a placeholder like Unknown/Unnamed).');
      return;
    }
    const prevCancelled = String(orderDoc.status || '').toLowerCase().includes('cancel');
    const nextCancelled = orderForm.status === 'cancelled';
    if (nextCancelled && !prevCancelled && !cancelGuard.allowed) {
      setSaveErr(cancelGuard.reason);
      return;
    }
    if (nextCancelled && !prevCancelled && String(orderForm.cancelReason || '').trim().length < 3) {
      setSaveErr('Enter a cancellation reason (at least 3 characters).');
      return;
    }
    const pendingPerSlot = new Map();
    for (const b of bagEdits) {
      const nextSlot = String(b.slot_id || '').trim().toUpperCase();
      const prevSlot = String(b.orig_slot_id || '').trim().toUpperCase();
      if (nextSlot && nextSlot !== prevSlot && nextSlot !== 'CR1' && nextSlot !== 'CR2') {
        const adding = (pendingPerSlot.get(nextSlot) || 0) + 1;
        pendingPerSlot.set(nextSlot, adding);
        const curOcc = slotOccupancyMap.get(nextSlot) || 0;
        if (curOcc + adding > 3) {
          setSaveErr(`Rack slot ${nextSlot} cannot hold more than 3 bags (${curOcc}/3 occupied, adding ${adding}). Move bag ${b.code} to another slot.`);
          return;
        }
      }
    }

    setSaving(true);
    try {
      const col = orderForm.collection || 'cartdetails';
      const actorEmail = auth.currentUser?.email || 'manager';

      // Cancel cleanly via manager callable first when transitioning into cancelled
      if (nextCancelled && !prevCancelled) {
        await cancelOrderAsManager(orderDoc.id, orderForm.cancelReason.trim(), col, { isAdmin, isDeveloper });
      }

      const reconciledLines = reconcileExclusiveWashLines(
        serviceLines.map((l) => ({
          name: String(l.name || '').trim() || canonicalServiceDisplay(laneFromGroup(l.group)),
          label: String(l.name || '').trim(),
          group: l.group || groupFromName(l.name),
          isKg: Boolean(l.isKg),
          kg: Math.max(0, round1(l.kg)),
          qty: Math.max(0, Math.round(toNum(l.qty))),
          rate: Math.max(0, toNum(l.rate)),
        }))
      );
      const activeWashSet = new Set();
      reconciledLines.forEach((l) => {
        const wb = washBucketFromHint(l.group || l.name);
        if (wb) activeWashSet.add(wb);
      });
      const singleWashBucket = activeWashSet.size === 1 ? [...activeWashSet][0] : '';
      const opposingWashBucket = singleWashBucket === 'wash_and_iron' ? 'wash_and_fold' : singleWashBucket === 'wash_and_fold' ? 'wash_and_iron' : '';
      const singleWashLabel = singleWashBucket === 'wash_and_iron' ? 'Wash & Iron' : (singleWashBucket === 'wash_and_fold' ? 'Wash & Fold' : '');
      const compactBreakdown = buildCompactServiceBreakdown(
        buildOrderServiceBreakdownFromLines(reconciledLines, { totalPieces: billSummary.totalServicePcs, weightKg: billSummary.totalServiceKg, preferredWashBucket: singleWashBucket || null }),
        singleWashBucket || null
      );
      const serviceBreakdownArr = reconciledLines.map((l) => ({
        name: l.name, quantity: l.qty, weight: l.kg, ...(l.isKg ? { rate: l.rate } : { unitRate: l.rate }),
        amount: l.isKg ? Math.round(l.kg * l.rate) : Math.round(l.qty * l.rate),
      }));
      const perKgDetails = {};
      const perKgItems = [];
      const perPieceItems = [];
      const serviceRates = {};
      const serviceItemCosts = {};
      const serviceUnits = {};
      const serviceClothesCount = {};
      const isInstant = Boolean(orderDoc.ultraFastDelivery || orderDoc.isInstant);
      const suffix = isInstant ? 'instant' : 'regular';
      reconciledLines.forEach((l) => {
        const amt = l.isKg ? Math.round(l.kg * l.rate) : Math.round(l.qty * l.rate);
        const key = /_(regular|instant|deal)$/i.test(l.name) ? l.name : `${l.name}_${suffix}`;
        serviceRates[key] = l.rate;
        serviceItemCosts[key] = amt;
        serviceUnits[key] = l.isKg ? 'kg' : 'piece';
        serviceClothesCount[key] = l.qty;
        if (l.isKg) { perKgDetails[l.name] = { rate: l.rate, weight: l.kg, count: l.qty, subtotal: amt, amount: amt }; perKgItems.push({ name: l.name, rate: l.rate, weight: l.kg, subtotal: amt }); }
        else { perPieceItems.push({ name: l.name, rate: l.rate, quantity: l.qty, subtotal: amt }); }
      });
      const cleanedExtraServices = (Array.isArray(orderDoc.extraServices) ? orderDoc.extraServices : []).filter(
        (e) => !opposingWashBucket || washBucketFromHint(e?.name || e?.service || e?.serviceName || '') !== opposingWashBucket
      );
      let nextAcceptedCats;
      if (Array.isArray(orderDoc.riderAcceptedCategories) && orderDoc.riderAcceptedCategories.length > 0) {
        const seenCats = new Set();
        nextAcceptedCats = [];
        orderDoc.riderAcceptedCategories.forEach((c) => {
          const rawC = String(c || '').trim();
          if (!rawC) return;
          const wb = washBucketFromHint(rawC);
          const val = opposingWashBucket && wb === opposingWashBucket ? singleWashLabel : rawC;
          if (val && !seenCats.has(val.toLowerCase())) {
            seenCats.add(val.toLowerCase());
            nextAcceptedCats.push(val);
          }
        });
        reconciledLines.forEach((l) => {
          const catLbl = l.group === 'wash_fold' ? 'Wash & Fold' : l.group === 'wash_iron' ? 'Wash & Iron' : l.group === 'iron' ? 'Iron Only' : l.group === 'dry_clean' ? 'Dry Clean' : l.group === 'shoes' ? 'Shoes & Bags' : l.name;
          if (catLbl && !seenCats.has(catLbl.toLowerCase())) {
            seenCats.add(catLbl.toLowerCase());
            nextAcceptedCats.push(catLbl);
          }
        });
      }
      const orderBagsArr = bagEdits.map((b) => {
        const wt = String(b.weight_kg).trim() !== '' ? Math.max(0, round1(b.weight_kg)) : null;
        const pcs = String(b.cloth_count).trim() !== '' ? Math.max(0, Math.round(toNum(b.cloth_count))) : null;
        return { bagId: b.id, bagCode: b.code, service: canonicalServiceDisplay(b.service_lane), lane: b.service_lane, ...(wt !== null ? { weightKg: wt } : {}), ...(pcs !== null ? { clothCount: pcs } : {}), ...(b.split_note.trim() ? { splitNote: b.split_note.trim() } : {}) };
      });

      const isPaidNow = paymentForm.status === 'completed';
      const rawPrevPayStatus = String(orderDoc.paymentStatus || verDoc?.payment?.status || '').toLowerCase();
      const wasPaidPrev = ['paid', 'completed', 'success', 'captured'].includes(rawPrevPayStatus) || orderDoc.paymentDoneOnDelivery === true || orderDoc.isPaid === true;
      const hasPriorPaidTs = Boolean(orderDoc.paidAt || orderDoc.paymentRecordedAt || orderDoc.deliveredAt || verDoc?.payment?.paidAt);
      const stampPaidAtNow = isPaidNow && (!wasPaidPrev || !hasPriorPaidTs);
      const resolvedAlreadyPaid = isPaidNow && billSummary.totalBill === 0 ? 0 : billSummary.alreadyPaid;
      const resolvedRemainingDue = isPaidNow ? 0 : round0(billSummary.totalBill - billSummary.walletUsed - resolvedAlreadyPaid);
      const isTestNow = Boolean(orderForm.isTestOrder);
      const isDeliveredNow = orderForm.status === 'delivered';
      const todayDay = todayIstDay();
      const chosenDeliveredDay = orderForm.deliveredDate || todayDay;
      const deliveredTs = isDeliveredNow
        ? (chosenDeliveredDay && chosenDeliveredDay !== todayDay
          ? Timestamp.fromDate(new Date(`${chosenDeliveredDay}T18:00:00+05:30`))
          : Timestamp.now())
        : null;
      const shouldReleaseBags = (isDeliveredNow && orderForm.autoReleaseBagsOnDeliver !== false || nextCancelled) && bagEdits.length > 0;
      const wasDeliveredPrev = isTerminalOrderObj(orderDoc) && !prevCancelled;
      const isReopeningFromDelivered = wasDeliveredPrev && !isDeliveredNow;
      const hasPartialTrips = Array.isArray(orderDoc.partialDeliveries) && orderDoc.partialDeliveries.length > 0;
      const readyBagIdsFromEdits = bagEdits
        .filter((b) => !b.is_orphan && String(b.bag_stage || '').trim().toLowerCase() === 'ready_for_dispatch')
        .map((b) => b.id);
      const isReadyStatusNow = String(orderForm.status || '').trim().toLowerCase() === 'ready for delivery';
      const preservedDeliveredBagIds = Array.from(new Set([
        ...(Array.isArray(orderDoc.deliveredJuteBagIds) ? orderDoc.deliveredJuteBagIds : []),
        ...bagEdits.map((b) => b.id),
      ]));

      const rawOrderPatch = {
        userName: orderForm.customerName.trim(),
        customerName: orderForm.customerName.trim(),
        userMobile: orderForm.customerPhone.trim(),
        phone: orderForm.customerPhone.trim(),
        status: orderForm.status,
        zoneStatus: orderForm.status,
        isStorePickup: Boolean(orderForm.isStorePickup),
        deliverySelected: !orderForm.isStorePickup,
        isEmployeeOrder: Boolean(orderForm.isEmployeeOrder),
        employeeName: orderForm.isEmployeeOrder ? String(orderForm.employeeName || '').trim() : '',
        ...(orderForm.isEmployeeOrder ? { priorityTier: 'low' } : {}),
        isTestOrder: isTestNow,
        isTest: isTestNow,
        testOrder: isTestNow,
        testOrderMarkedAt: isTestNow ? (orderDoc.testOrderMarkedAt || serverTimestamp()) : deleteField(),
        testOrderMarkedBy: isTestNow ? (orderDoc.testOrderMarkedBy || actorEmail) : deleteField(),
        ...(!isTestNow ? { testOrderReason: deleteField() } : {}),
        ...(isDeliveredNow ? {
          deliveredAt: deliveredTs,
          deliveryCompletedAt: deliveredTs,
          deliveredMarkedAt: deliveredTs,
          completedAt: deliveredTs,
          deliverySource: orderForm.isBackdatedCleanup ? 'manual_cleanup' : 'manual_editor',
          manualDeliveredBackdated: Boolean(orderForm.isBackdatedCleanup),
          lastUpdatedByManager: actorEmail,
        } : {}),
        area: orderForm.area,
        areaKey: orderForm.area,
        address: orderForm.address.trim(),
        location: {
          ...(orderDoc.location && typeof orderDoc.location === 'object' ? orderDoc.location : {}),
          address: orderForm.address.trim(),
          userEnteredAddress: orderForm.address.trim(),
          area: orderForm.area,
          ...(orderForm.lat != null && orderForm.lng != null ? { latitude: orderForm.lat, longitude: orderForm.lng } : {}),
        },
        ...(orderForm.pickupDate ? { pickupDate: orderForm.pickupDate } : {}),
        ...(orderForm.pickupSlot ? { pickupSlot: formatSlot24h(orderForm.pickupSlot), pickupTime: formatSlot24h(orderForm.pickupSlot) } : {}),
        ...(orderForm.dropDate ? { dropDate: orderForm.dropDate } : {}),
        ...(orderForm.dropSlot ? { dropSlot: formatSlot24h(orderForm.dropSlot), dropTime: formatSlot24h(orderForm.dropSlot) } : {}),
        dark_store_note: orderForm.darkStoreNote.trim(),
        customerNote: orderForm.customerNote.trim(),
        isSubscriptionOrder: Boolean(orderForm.isSubscriptionOrder),
        subscriptionCovered: Boolean(orderForm.isSubscriptionOrder),
        ...(String(orderForm.subscriptionKgUsed).trim() !== '' ? { subscriptionKgUsed: Math.max(0, round1(orderForm.subscriptionKgUsed)) } : {}),
        andesPassApplied: Boolean(orderForm.andesPassApplied),
        service: reconciledLines[0]?.name || orderDoc.service || 'Laundry',
        services: reconciledLines.map((l) => ({ service: l.name, serviceName: l.name, name: l.name, quantity: l.qty, pieces: l.qty, weight: l.isKg ? l.kg : 0, price: l.rate, rate: l.rate, totalCost: l.isKg ? Math.round(l.kg * l.rate) : Math.round(l.qty * l.rate), totalPrice: l.isKg ? Math.round(l.kg * l.rate) : Math.round(l.qty * l.rate), amount: l.isKg ? Math.round(l.kg * l.rate) : Math.round(l.qty * l.rate), unit: l.isKg ? 'kg' : 'piece' })),
        serviceRates,
        serviceItemCosts,
        serviceUnits,
        serviceClothesCount,
        totalItems: billSummary.totalServicePcs,
        extraServices: [],
        perKgDetails,
        serviceBreakdown: serviceBreakdownArr,
        service_breakdown: compactBreakdown,
        ...(nextAcceptedCats ? { riderAcceptedCategories: nextAcceptedCats } : {}),
        weight: billSummary.totalServiceKg,
        clothesWeightKg: billSummary.totalServiceKg,
        internalWeightKg: billSummary.totalServiceKg,
        riderRecordedWeightKg: billSummary.totalServiceKg,
        items: billSummary.totalServicePcs,
        clothesCount: billSummary.totalServicePcs,
        clothes: billSummary.totalServicePcs,
        totalPieces: billSummary.totalServicePcs,
        total: billSummary.totalBill,
        amount: billSummary.totalBill,
        totalCost: billSummary.totalBill,
        totalAmount: billSummary.totalBill,
        finalAmount: billSummary.totalBill,
        payableAmount: billSummary.totalBill,
        calculatedAmount: billSummary.totalBill,
        originalTotalCost: billSummary.totalBill,
        deliveryFee: billSummary.deliveryFee,
        deliveryCharge: billSummary.deliveryFee,
        freeDeliveryApplied: billSummary.deliveryFee <= 0,
        deliveryFeeManuallyOverridden: Boolean(paymentForm.deliveryFeeManualOverride),
        manualAmountOverride: Boolean(paymentForm.manualTotalOverride),
        convenienceFee: billSummary.convenienceFee,
        couponDiscount: billSummary.discount,
        walletAmountUsed: billSummary.walletUsed,
        amountPaid: resolvedAlreadyPaid,
        manualPaidAmount: resolvedAlreadyPaid,
        amountDue: isPaidNow ? 0 : Math.max(0, resolvedRemainingDue),
        remainingDueAmount: resolvedRemainingDue,
        ...(stampPaidAtNow ? { paidAt: serverTimestamp() } : {}),
        ...(orderDoc.partialBill && typeof orderDoc.partialBill === 'object' ? {
          partialBill: {
            ...orderDoc.partialBill,
            total: billSummary.totalBill,
            laterAmount: isPaidNow ? 0 : Math.max(0, resolvedRemainingDue),
            ...(isPaidNow ? { laterPaidAt: serverTimestamp() } : {}),
          },
        } : {}),
        paymentStatus: paymentForm.status,
        paymentMethod: paymentForm.method,
        paymentMethodOnDelivery: paymentForm.method,
        paymentDoneOnDelivery: isPaidNow,
        isPaid: isPaidNow,
        paymentId: paymentForm.paymentId.trim(),
        paymentNotes: paymentForm.notes.trim(),
        paymentUpdatedAt: serverTimestamp(),
        paymentUpdatedBy: actorEmail,
        breakdown: {
          ...(orderDoc.breakdown && typeof orderDoc.breakdown === 'object' ? orderDoc.breakdown : {}),
          perKg: { items: perKgItems, weight: billSummary.totalServiceKg, subtotal: billSummary.kgSubtotal },
          perPiece: { items: perPieceItems, subtotal: billSummary.pieceSubtotal },
          fees: { convenienceFee: billSummary.convenienceFee, chargesSubtotal: billSummary.deliveryFee, walletAmountUsed: billSummary.walletUsed, couponDiscount: billSummary.discount },
          couponDiscount: billSummary.discount,
          total: billSummary.totalBill,
          totalCost: billSummary.totalBill,
        },
        bags: shouldReleaseBags ? [] : orderBagsArr,
        juteBagIds: shouldReleaseBags ? [] : bagEdits.map((b) => b.id),
        ...(isReadyStatusNow ? { readyOnRack: true, deliveryReady: true } : {}),
        ...(isDeliveredNow ? { pendingJuteBagIds: [], partialDeliveryReady: false } : {}),
        ...(shouldReleaseBags ? {
          ...(isDeliveredNow ? {
            deliveredJuteBagIds: preservedDeliveredBagIds,
            juteBagsDelivered: true,
            juteBagsDeliveredAt: deliveredTs,
          } : {}),
          deliveryJuteBagIds: [],
          readyBagIds: [],
        } : {
          readyBagIds: readyBagIdsFromEdits,
          deliveryJuteBagIds: readyBagIdsFromEdits,
          ...(isReopeningFromDelivered && !hasPartialTrips ? { juteBagsDelivered: false, deliveredJuteBagIds: [] } : {}),
        }),
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail,
        lastEditedBy: actorEmail,
        lastEditedByName: auth.currentUser?.displayName || String(actorEmail).split('@')[0] || actorEmail,
        lastEditedByUid: auth.currentUser?.uid || '',
        lastEditedByRole: 'manager',
        lastEditedVia: 'manager_dashboard',
        lastEditReason: paymentForm.notes.trim() || 'Saved via Manager Order Editor',
        lastEditId: `edt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      };

      const safeOrderPatch = sanitizeCartPatch(rawOrderPatch);
      const batch = writeBatch(db);
      batch.set(doc(db, col, orderDoc.id), cleanObj(safeOrderPatch), { merge: true });

      const touchedSlotIds = Array.from(new Set(
        bagEdits.flatMap((b) => [b.orig_slot_id, b.slot_id])
          .map((x) => String(x || '').trim().toUpperCase())
          .filter(Boolean),
      ));
      const freshSlotSnaps = await Promise.all(
        touchedSlotIds.map((sid) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
      );
      const liveSlotIdsMap = new Map();
      freshSlotSnaps.forEach((sSnap, idx) => {
        const sid = touchedSlotIds[idx];
        liveSlotIdsMap.set(sid, sSnap?.exists() && Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : []);
      });

      const slotChanges = new Map();
      if (shouldReleaseBags) {
        bagEdits.forEach((b) => {
          if (!b.is_orphan) {
            batch.set(doc(db, 'jute_bags', b.id), {
              status: 'unassigned',
              bag_stage: null,
              service_lane: null,
              slot_id: null,
              current_order_id: null,
              current_collection: null,
              current_customer_name: null,
              current_customer_phone: null,
              current_service: null,
              order_global_number: null,
              area_zone: null,
              cloth_count: null,
              cloth_count_verified: null,
              verified_cloth_count: null,
              weight_kg: null,
              order_total_kg: null,
              order_total_pieces: null,
              service_breakdown: null,
              split_note: '',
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
              updated_at: serverTimestamp(),
              updated_by: actorEmail,
            }, { merge: true });
          }
          const prevSlot = String(b.orig_slot_id || b.slot_id || '').trim().toUpperCase();
          if (prevSlot) {
            if (!slotChanges.has(prevSlot)) slotChanges.set(prevSlot, new Set(liveSlotIdsMap.get(prevSlot) || []));
            slotChanges.get(prevSlot).delete(b.id);
          }
        });
      } else {
        bagEdits.forEach((b) => {
          if (b.is_orphan) return;
          const wt = String(b.weight_kg).trim() !== '' ? Math.max(0, round1(b.weight_kg)) : null;
          const pcs = String(b.cloth_count).trim() !== '' ? Math.max(0, Math.round(toNum(b.cloth_count))) : null;
          const nextSlot = String(b.slot_id || '').trim().toUpperCase();
          const prevSlot = String(b.orig_slot_id || '').trim().toUpperCase();
          const effectiveBagStage = orderForm.isStorePickup && b.bag_stage === 'ready_for_dispatch'
            ? 'awaiting_store_pickup'
            : b.bag_stage;
          batch.set(doc(db, 'jute_bags', b.id), cleanObj({
            service_lane: b.service_lane,
            current_service: canonicalServiceDisplay(b.service_lane),
            split_note: b.split_note.trim(),
            bag_stage: effectiveBagStage,
            is_store_pickup: Boolean(orderForm.isStorePickup),
            slot_id: nextSlot || null,
            weight_kg: wt,
            cloth_count: pcs,
            cloth_count_verified: pcs,
            verified_cloth_count: pcs,
            order_total_kg: billSummary.totalServiceKg,
            order_total_pieces: billSummary.totalServicePcs,
            service_breakdown: compactBreakdown,
            current_customer_name: orderForm.customerName.trim(),
            area_zone: orderForm.area,
            updated_at: serverTimestamp(),
            updated_by: actorEmail,
          }), { merge: true });
          if (nextSlot !== prevSlot) {
            if (prevSlot) {
              if (!slotChanges.has(prevSlot)) slotChanges.set(prevSlot, new Set(liveSlotIdsMap.get(prevSlot) || []));
              slotChanges.get(prevSlot).delete(b.id);
            }
            if (nextSlot) {
              if (!slotChanges.has(nextSlot)) slotChanges.set(nextSlot, new Set(liveSlotIdsMap.get(nextSlot) || []));
              slotChanges.get(nextSlot).add(b.id);
            }
          }
        });
      }
      slotChanges.forEach((idSet, slotId) => {
        const isCrate = slotId === 'CR1' || slotId === 'CR2';
        const arr = Array.from(idSet);
        batch.set(doc(db, 'dark_store_slots', slotId), {
          slotId,
          ...(isCrate ? { rackCode: slotId, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
          bagIds: arr,
          usedUnits: arr.length,
          updatedAt: serverTimestamp(),
        }, { merge: true });
      });

      const prevHist = Array.isArray(verDoc?.history) ? verDoc.history : [];
      const preservedVerPaidAt = verDoc?.payment?.paidAt || (orderDoc.paidAt && typeof orderDoc.paidAt?.toDate === 'function' ? orderDoc.paidAt.toDate().toISOString() : (typeof orderDoc.paidAt === 'string' ? orderDoc.paidAt : undefined));
      batch.set(doc(db, 'managerVerifications', orderDoc.id), cleanObj({
        source: col === 'hostels_orders' ? 'b2b' : 'b2c',
        orderId: orderDoc.id,
        pickupDate: orderForm.pickupDate || verDoc?.pickupDate || pickupDay(orderDoc) || todayIstDay(),
        customer: orderForm.customerName.trim(),
        isTestOrder: isTestNow,
        lines: reconciledLines,
        kg: billSummary.totalServiceKg,
        clothes: billSummary.totalServicePcs,
        service_breakdown: compactBreakdown,
        payment: {
          status: paymentForm.status, method: paymentForm.method, amount: billSummary.totalBill,
          paidAmount: resolvedAlreadyPaid, walletUsed: billSummary.walletUsed, remainingDue: resolvedRemainingDue,
          paymentId: paymentForm.paymentId.trim(), notes: paymentForm.notes.trim(),
          ...(stampPaidAtNow ? { paidAt: new Date().toISOString() } : (preservedVerPaidAt ? { paidAt: preservedVerPaidAt } : {})),
          updatedAt: new Date().toISOString(), updatedBy: actorEmail,
        },
        history: [...prevHist, { at: new Date().toISOString(), by: actorEmail, action: 'workbench_edit', reason: `Edited via Manager Order Editor (₹${billSummary.totalBill}, Paid ₹${resolvedAlreadyPaid}, Due ₹${resolvedRemainingDue})`, changes: [] }],
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail,
      }), { merge: true });

      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'order_workbench_saved',
        details: `Saved full order #${orderDoc.globalOrderNumber || orderDoc.id}: ₹${billSummary.totalBill}, Paid ₹${resolvedAlreadyPaid}, Due ₹${resolvedRemainingDue}, ${bagEdits.length} bag(s)`,
        metadata: { orderId: orderDoc.id, totalBill: billSummary.totalBill, alreadyPaid: resolvedAlreadyPaid, remainingDue: resolvedRemainingDue },
      });

      if (shouldReleaseBags) {
        setBagEdits([]);
      } else {
        setBagEdits((prev) => prev.map((b) => ({ ...b, orig_slot_id: String(b.slot_id || '').trim().toUpperCase() })));
      }
      setDirty(false);
      showToast(shouldReleaseBags ? `Saved Order #${orderDoc.globalOrderNumber || orderDoc.id} & released ${bagEdits.length} bag(s).` : `Saved all changes for Order #${orderDoc.globalOrderNumber || orderDoc.id}.`);
    } catch (err) {
      setSaveErr(err?.message || 'Failed to save changes.');
    } finally {
      setSaving(false);
    }
  };

  const handlePermanentDeleteOrder = async ({ reason }) => {
    if (!canDeleteOrder || !orderDoc?.id || deleteBusy) return;
    if (!cancelGuard.allowed) {
      setDeleteModalOpen(false);
      setSaveErr(cancelGuard.reason);
      return;
    }
    setDeleteBusy(true);
    try {
      const col = orderForm?.collection || 'cartdetails';
      const restorePayload = { ...orderDoc };
      // Atomically free every bag linked to this order and update their rack slot counts before deleting the order.
      const linkedSnap = await getDocs(
        query(collection(db, 'jute_bags'), where('current_order_id', '==', String(orderDoc.id)), limit(50)),
      ).catch(() => null);
      const bagsToFreeMap = new Map();
      if (linkedSnap) {
        linkedSnap.docs.forEach((d) => bagsToFreeMap.set(d.id, { id: d.id, ...d.data() }));
      }
      bagEdits.forEach((b) => {
        if (!b.is_orphan && b.id && !bagsToFreeMap.has(b.id)) {
          bagsToFreeMap.set(b.id, { id: b.id, slot_id: b.orig_slot_id || b.slot_id || '' });
        }
      });
      const freedBagIds = Array.from(bagsToFreeMap.keys());
      const slotIdsToClean = Array.from(
        new Set(
          Array.from(bagsToFreeMap.values())
            .flatMap((b) => [b.slot_id, b.conflict_slot_id])
            .map((x) => String(x || '').trim().toUpperCase())
            .filter(Boolean),
        ),
      );
      const slotSnaps = await Promise.all(
        slotIdsToClean.map((sid) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
      );
      const delBatch = writeBatch(db);
      freedBagIds.forEach((bid) => {
        delBatch.set(doc(db, 'jute_bags', bid), {
          status: 'unassigned',
          bag_stage: null,
          service_lane: null,
          slot_id: null,
          current_order_id: null,
          current_collection: null,
          current_customer_name: null,
          current_customer_phone: null,
          current_service: null,
          order_global_number: null,
          area_zone: null,
          cloth_count: null,
          cloth_count_verified: null,
          verified_cloth_count: null,
          weight_kg: null,
          order_total_kg: null,
          order_total_pieces: null,
          service_breakdown: null,
          split_note: '',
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
          updated_at: serverTimestamp(),
        }, { merge: true });
      });
      const freedSet = new Set(freedBagIds);
      slotSnaps.forEach((sSnap, idx) => {
        if (!sSnap?.exists()) return;
        const sid = slotIdsToClean[idx];
        const nextIds = (Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : []).filter((id) => !freedSet.has(id));
        delBatch.set(doc(db, 'dark_store_slots', sid), { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      });
      delBatch.delete(doc(db, col, String(orderDoc.id)));
      await delBatch.commit();
      await recordManagerDeletionReport(db, auth, {
        category: 'order_delete',
        actionLabel: `Deleted Order #${orderDoc.globalOrderNumber || orderDoc.id} from Order Editor`,
        reason,
        totalAmount: Number(orderDoc.totalCost ?? orderDoc.totalAmount ?? 0) || null,
        records: [{
          id: orderDoc.id,
          title: `Order #${orderDoc.globalOrderNumber || orderDoc.id.slice(-6)} · ${orderDoc.userName || orderDoc.customerName || 'Customer'}`,
          collection: col,
          amount: Number(orderDoc.totalCost ?? orderDoc.totalAmount ?? 0) || 0,
          status: orderDoc.status || 'unknown',
          reason,
          freedBags: freedBagIds,
          restorePayload,
        }],
      });
      setDeleteModalOpen(false);
      setOrderDoc(null);
      setOrderForm(null);
      setPaymentForm(null);
      setActiveOrderRef(null);
      setToast(`Order deleted and snapshot archived to Deletion Reports.`);
    } finally {
      setDeleteBusy(false);
    }
  };

  const isOrderCancelled = String(orderDoc?.status || orderForm?.status || '').toLowerCase().includes('cancel');
  const pickupRiderName = orderDoc?.pickupRiderName || orderDoc?.riderName || '';
  const deliveryRiderName = orderDoc?.deliveryRiderName || (orderDoc?.deliveryRiderId ? orderDoc?.riderName : '') || '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 92 }}>
      {/* Lookup Bar */}
      <div style={cardStyle}>
        <form onSubmit={handleLookup} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ position: 'relative', flex: '1 1 260px' }}>
            <Search size={15} style={{ position: 'absolute', left: 12, top: 11, color: 'var(--ck-text-muted)' }} />
            <input
              value={lookupText}
              onChange={(e) => setLookupText(e.target.value)}
              placeholder="Enter order # (e.g. 3574), doc ID, 10-digit phone, or 4-char bag code…"
              style={{ ...inputStyle, paddingLeft: 36, paddingTop: 10, paddingBottom: 10, fontSize: 13 }}
            />
          </div>
          <button type="submit" disabled={lookupBusy} style={{ ...navyBtn, padding: '10px 18px' }}>
            {lookupBusy ? <Loader2 size={14} className="spin" /> : <Search size={14} />} Open Order
          </button>
          <button type="button" onClick={() => setShowRecent((v) => !v)} style={outlineBtn}>
            {showRecent ? 'Hide Recent' : 'Recent Orders'}
          </button>
        </form>
        {lookupError && <div style={{ marginTop: 8, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', padding: '8px 12px', borderRadius: 10, fontSize: 12, fontWeight: 700 }}>{lookupError}</div>}

        {lookupResults.length > 1 && (
          <div style={{ marginTop: 10, border: '1px solid var(--ck-border-strong)', borderRadius: 12, overflow: 'hidden', background: 'var(--ck-surface)' }}>
            {lookupResults.map((ord) => (
              <button key={`${ord._collection}:${ord.id}`} type="button" onClick={() => openOrder(ord)} style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', cursor: 'pointer', textAlign: 'left', fontSize: 12 }}>
                <span>
                  <strong className="tabular" style={{ color: 'var(--ck-text)' }}>#{ord.globalOrderNumber || ord.id.slice(-6)}</strong>
                  <span style={{ marginLeft: 8, fontWeight: 700, color: 'var(--ck-text-dim)' }}>{ord.userName || ord.customerName || 'Customer'}</span>
                  <span className="tabular" style={{ marginLeft: 8, color: 'var(--ck-text-muted)' }}>{ord.userMobile || ord.phone || ''}</span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', borderRadius: 99, padding: '2px 8px', fontSize: 10, fontWeight: 800, textTransform: 'uppercase' }}>{ord.status || 'pending'}</span>
                  <strong className="tabular" style={{ color: 'var(--ck-accent-2)' }}>₹{round0(ord.totalCost ?? ord.amount ?? 0).toLocaleString('en-IN')}</strong>
                </span>
              </button>
            ))}
          </div>
        )}

        {showRecent && recentOrders.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-text-muted)', marginBottom: 6 }}>Recent Orders</div>
            <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
              {recentOrders.map((ord) => {
                const active = orderDoc?.id === ord.id;
                return (
                  <button key={ord.id} type="button" onClick={() => openOrder(ord)} style={{ flexShrink: 0, borderRadius: 10, border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`, background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface)', color: active ? 'var(--ck-accent-2)' : 'var(--ck-text)', padding: '7px 11px', textAlign: 'left', cursor: 'pointer' }}>
                    <div className="tabular" style={{ fontSize: 12, fontWeight: 900 }}>#{ord.globalOrderNumber || ord.id.slice(-5)}</div>
                    <div style={{ fontSize: 10.5, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }}>{ord.userName || ord.customerName || 'Customer'}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {toast && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', borderRadius: 12, padding: '10px 14px', fontSize: 12.5, fontWeight: 700 }}>
          <CheckCircle2 size={15} /> {toast}
        </div>
      )}

      {loadingOrder && (
        <div style={{ ...cardStyle, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, padding: 48, color: 'var(--ck-text-dim)', fontSize: 13, fontWeight: 700 }}>
          <Loader2 size={18} className="spin" /> Loading order details…
        </div>
      )}

      {!loadingOrder && !orderDoc && (
        <div style={{ ...cardStyle, textAlign: 'center', padding: 48, borderStyle: 'dashed', borderColor: 'var(--ck-border-strong)' }}>
          <Edit3 size={28} style={{ color: 'var(--ck-accent)', margin: '0 auto 8px' }} />
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--ck-text)' }}>Enter an order number above to open the full editor</div>
          <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', marginTop: 4 }}>Edit services, bags (contents, weight in kg, pieces, slot), details, rider, and live billing &amp; payment balance together.</div>
        </div>
      )}

      {!loadingOrder && orderDoc && orderForm && paymentForm && (
        <>
          {isOrderCancelled && (
            <div style={{ background: 'var(--ck-danger-solid)', border: '1px solid var(--ck-danger-border)', color: '#ffffff', borderRadius: 14, padding: '14px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 900, textTransform: 'uppercase' }}>
                <AlertTriangle size={18} /> STOP: This order is CANCELLED
              </div>
              <div style={{ fontSize: 12, marginTop: 4, opacity: 0.92, fontWeight: 600 }}>
                {bagEdits.length > 0 ? `${bagEdits.length} jute bag(s) are still attached. Release them below before processing.` : 'Do not process or dispatch this order.'}
              </div>
            </div>
          )}

          {/* Header Summary */}
          <div style={{ ...cardStyle, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <span className="tabular" style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', borderRadius: 10, padding: '4px 12px', fontSize: 14, fontWeight: 900 }}>#{orderDoc.globalOrderNumber || orderDoc.id.slice(-6)}</span>
              <button
                type="button"
                className="ck-link-btn"
                style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}
                title="Open customer dossier"
                onClick={() => openCustomer({
                  userId: orderDoc.userId || orderDoc.uid || '',
                  name: orderForm.customerName || orderDoc.userName || orderDoc.customerName || 'Customer',
                  phone: orderForm.customerPhone || orderDoc.userMobile || orderDoc.phone || '',
                  address: orderForm.address || '',
                  orderId: orderDoc.id,
                  order: orderDoc,
                })}
              >
                {orderForm.customerName || orderDoc.userName || orderDoc.customerName || 'Customer'}
              </button>
              <button type="button" onClick={() => { navigator.clipboard?.writeText(orderDoc.id); setCopiedId(true); setTimeout(() => setCopiedId(false), 1500); }} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface)', borderRadius: 8, padding: '4px 9px', fontFamily: 'monospace', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', cursor: 'pointer' }}>
                {copiedId ? <Check size={12} color="var(--ck-accent-2)" /> : <Copy size={12} />} {orderDoc.id}
              </button>
              <span style={{ background: 'var(--ck-surface)', color: 'var(--ck-text-dim)', border: '1px solid var(--ck-border-strong)', borderRadius: 8, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase' }}>{orderForm.collection}</span>
              <span className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Placed: {formatIst24h(orderDoc.createdAt || orderDoc.orderTimestamp)}</span>
              {orderForm.isTestOrder && <StatusPill tone="warn" size="xs" label="Test Order" />}
              {dirty && <span style={{ background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 99, padding: '2px 9px', fontSize: 10, fontWeight: 900, textTransform: 'uppercase' }}>Unsaved Changes</span>}
            </div>
            <button type="button" onClick={() => hydrateFormsFromDocs(orderDoc, verDoc, linkedBagDocs, orderForm.collection)} style={outlineBtn}>
              <RefreshCw size={12} /> Reload Live DB
            </button>
            {canDeleteOrder && (
              <button
                type="button"
                className="ck-btn-danger"
                style={{ padding: '7px 12px', fontSize: 11.5, ...(!cancelGuard.allowed ? { opacity: 0.45, cursor: 'not-allowed' } : {}) }}
                disabled={!cancelGuard.allowed}
                title={!cancelGuard.allowed ? cancelGuard.reason : 'Permanently delete order'}
                onClick={() => { if (cancelGuard.allowed) setDeleteModalOpen(true); }}
              >
                <Trash2 size={12} /> Delete Order
              </button>
            )}
          </div>

          {/* Section 1: Customer, Address, Schedule & Rider */}
          <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--ck-border)', paddingBottom: 10 }}>
              <User size={16} color="var(--ck-accent-2)" />
              <strong style={{ fontSize: 13.5, color: 'var(--ck-text)' }}>1. Order &amp; Customer Details</strong>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
              <div><label style={lblStyle}>Customer Name *</label><input disabled={isViewer} value={orderForm.customerName} onChange={(e) => { setOrderForm({ ...orderForm, customerName: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              <div><label style={lblStyle}>Phone</label><input disabled={isViewer} value={orderForm.customerPhone} onChange={(e) => { setOrderForm({ ...orderForm, customerPhone: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              <div>
                <label style={lblStyle}>Order Status</label>
                <select
                  disabled={isViewer}
                  value={orderForm.status}
                  onChange={(e) => {
                    const nextStatus = e.target.value;
                    if (nextStatus === 'delivered' && orderForm.status !== 'delivered') {
                      const todayDay = todayIstDay();
                      const isOldDrop = Boolean(orderForm.dropDate && orderForm.dropDate < todayDay);
                      setOrderForm({
                        ...orderForm,
                        status: nextStatus,
                        deliveredDate: isOldDrop ? orderForm.dropDate : todayDay,
                        isBackdatedCleanup: isOldDrop,
                        autoReleaseBagsOnDeliver: true,
                      });
                    } else {
                      setOrderForm({ ...orderForm, status: nextStatus });
                    }
                    markDirty();
                  }}
                  style={inputStyle}
                >
                  {CANONICAL_STATUSES.map((st) => {
                    const blockCancelOpt = st === 'cancelled' && !cancelGuard.allowed && orderForm.status !== 'cancelled';
                    return (
                      <option key={st} value={st} disabled={blockCancelOpt}>
                        {blockCancelOpt ? `${st} (blocked: part delivered)` : st}
                      </option>
                    );
                  })}
                </select>
              </div>
              {orderForm.status === 'delivered' && (
                <div style={{ gridColumn: '1 / -1', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 12, padding: '10px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14, fontSize: 12 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, color: 'var(--ck-text)' }}>
                    Actual Delivery Date (IST):
                    <input
                      type="date"
                      disabled={isViewer}
                      value={orderForm.deliveredDate || todayIstDay()}
                      onChange={(e) => {
                        const dt = e.target.value;
                        const todayDay = todayIstDay();
                        setOrderForm({
                          ...orderForm,
                          deliveredDate: dt,
                          isBackdatedCleanup: Boolean(dt && dt < todayDay),
                        });
                        markDirty();
                      }}
                      style={{ ...inputStyle, width: 148, padding: '4px 8px' }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    <input
                      type="checkbox"
                      disabled={isViewer}
                      checked={Boolean(orderForm.isBackdatedCleanup)}
                      onChange={(e) => { setOrderForm({ ...orderForm, isBackdatedCleanup: e.target.checked }); markDirty(); }}
                    />
                    Historical cleanup (don&apos;t count in Today&apos;s rider deliveries)
                  </label>
                  {bagEdits.length > 0 && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                      <input
                        type="checkbox"
                        disabled={isViewer}
                        checked={orderForm.autoReleaseBagsOnDeliver !== false}
                        onChange={(e) => { setOrderForm({ ...orderForm, autoReleaseBagsOnDeliver: e.target.checked }); markDirty(); }}
                      />
                      Auto-release {bagEdits.length} attached bag{bagEdits.length === 1 ? '' : 's'} &amp; clear rack slot{bagEdits.length === 1 ? '' : 's'}
                    </label>
                  )}
                </div>
              )}
              {orderForm.status === 'cancelled' && !String(orderDoc.status || '').toLowerCase().includes('cancel') && (
                <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)' }}>
                  <label style={{ ...lblStyle, color: 'var(--ck-danger)', marginBottom: 0 }}>Canonical Cancellation Reason (required) *</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {CANCEL_REASONS.map((r) => {
                      const active = cancelReasonChoice === r;
                      return (
                        <button
                          key={r}
                          type="button"
                          disabled={isViewer}
                          onClick={() => {
                            setCancelReasonChoice(r);
                            setOrderForm({ ...orderForm, cancelReason: r === 'Other' ? '' : r });
                            markDirty();
                          }}
                          className={active ? 'ck-btn-danger' : 'ck-btn-secondary'}
                          style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 999 }}
                        >
                          {r}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    disabled={isViewer}
                    value={orderForm.cancelReason}
                    onChange={(e) => { setOrderForm({ ...orderForm, cancelReason: e.target.value }); markDirty(); }}
                    placeholder={cancelReasonChoice === 'Other' ? 'Describe cancellation reason (min 3 chars)…' : `Selected: ${cancelReasonChoice} (edit or add context)`}
                    style={{ ...inputStyle, borderColor: 'var(--ck-danger-border)' }}
                  />
                </div>
              )}
              <div>
                <label style={lblStyle}>Area (19 Canonical Zones)</label>
                <select disabled={isViewer} value={orderForm.area} onChange={(e) => { setOrderForm({ ...orderForm, area: e.target.value }); markDirty(); }} style={inputStyle}>
                  <option value="">Select area…</option>
                  {ALL_AREA_NAMES.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <label style={{ ...lblStyle, marginBottom: 0 }}>Full Address</label>
                  {!isViewer && (
                    <button type="button" onClick={() => setShowPinPicker((v) => !v)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 'none', background: 'none', color: 'var(--ck-accent-2)', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}>
                      <MapPin size={11} /> {showPinPicker ? 'Hide Map Pin' : 'Edit Map Pin'}
                    </button>
                  )}
                </div>
                <textarea rows={2} disabled={isViewer} value={orderForm.address} onChange={(e) => { setOrderForm({ ...orderForm, address: e.target.value }); markDirty(); }} style={inputStyle} />
              </div>
              {showPinPicker && (
                <div style={{ gridColumn: '1 / -1', background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', borderRadius: 12, padding: 10 }}>
                  <OrderLocationPinPicker
                    latitude={orderForm.lat}
                    longitude={orderForm.lng}
                    addressText={orderForm.address}
                    onChange={({ latitude, longitude, area }) => { setOrderForm((prev) => ({ ...prev, lat: latitude, lng: longitude, ...(area ? { area } : {}) })); markDirty(); }}
                  />
                </div>
              )}
              <div><label style={lblStyle}>Pickup Date</label><input type="date" disabled={isViewer} value={orderForm.pickupDate} onChange={(e) => { setOrderForm({ ...orderForm, pickupDate: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              <div><label style={lblStyle}>Pickup Slot (24h)</label><input list="mgr-wb-slots" disabled={isViewer} value={orderForm.pickupSlot} onChange={(e) => { setOrderForm({ ...orderForm, pickupSlot: e.target.value }); markDirty(); }} placeholder="18:00 - 22:00" style={inputStyle} /></div>
              <div><label style={lblStyle}>Drop Date</label><input type="date" disabled={isViewer} value={orderForm.dropDate} onChange={(e) => { setOrderForm({ ...orderForm, dropDate: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              <div><label style={lblStyle}>Drop Slot (24h)</label><input list="mgr-wb-slots" disabled={isViewer} value={orderForm.dropSlot} onChange={(e) => { setOrderForm({ ...orderForm, dropSlot: e.target.value }); markDirty(); }} placeholder="18:00 - 22:00" style={inputStyle} /></div>
              <datalist id="mgr-wb-slots">{SLOT_OPTIONS.map((s) => <option key={s} value={s} />)}</datalist>
              <div><label style={lblStyle}>Store / Ops Note</label><input disabled={isViewer} value={orderForm.darkStoreNote} onChange={(e) => { setOrderForm({ ...orderForm, darkStoreNote: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              <div><label style={lblStyle}>Customer Note</label><input disabled={isViewer} value={orderForm.customerNote} onChange={(e) => { setOrderForm({ ...orderForm, customerNote: e.target.value }); markDirty(); }} style={inputStyle} /></div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: '10px 14px', fontSize: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <input type="checkbox" disabled={isViewer} checked={orderForm.isSubscriptionOrder} onChange={(e) => { setOrderForm({ ...orderForm, isSubscriptionOrder: e.target.checked }); markDirty(); }} /> Subscription Order
                </label>
                {orderForm.isSubscriptionOrder && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                    Sub kg: <input type="number" step="0.1" min="0" disabled={isViewer} value={orderForm.subscriptionKgUsed} onChange={(e) => { setOrderForm({ ...orderForm, subscriptionKgUsed: e.target.value }); markDirty(); }} style={{ ...inputStyle, width: 68, padding: '4px 6px' }} />
                  </label>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <input type="checkbox" disabled={isViewer} checked={orderForm.andesPassApplied} onChange={(e) => { setOrderForm({ ...orderForm, andesPassApplied: e.target.checked }); markDirty(); }} /> Andes Pass Applied
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <input type="checkbox" disabled={isViewer} checked={Boolean(orderForm.isStorePickup)} onChange={(e) => { setOrderForm({ ...orderForm, isStorePickup: e.target.checked }); markDirty(); }} /> Pure Store Walk-In (no rider)
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-violet)' }}>
                  <input type="checkbox" disabled={isViewer} checked={Boolean(orderForm.isEmployeeOrder)} onChange={(e) => { setOrderForm({ ...orderForm, isEmployeeOrder: e.target.checked }); markDirty(); }} /> Employee Order (Low Priority)
                </label>
                {orderForm.isEmployeeOrder && (
                  <input
                    disabled={isViewer}
                    placeholder="Employee name"
                    value={orderForm.employeeName || ''}
                    onChange={(e) => { setOrderForm({ ...orderForm, employeeName: e.target.value }); markDirty(); }}
                    style={{ ...inputStyle, width: 150, padding: '4px 8px' }}
                  />
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-warn)' }}>
                  <input type="checkbox" disabled={isViewer} checked={Boolean(orderForm.isTestOrder)} onChange={(e) => { setOrderForm({ ...orderForm, isTestOrder: e.target.checked }); markDirty(); }} />
                  <FlaskConical size={12} /> This order was a test order (exclude from revenue &amp; reports)
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {Boolean(orderForm.isStorePickup) ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 800, color: 'var(--ck-accent-2)', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 99, padding: '4px 10px', fontSize: 11.5 }}>
                    Walk-in · Store Only (No Rider)
                  </span>
                ) : (
                  <>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                      <Truck size={14} color="var(--ck-accent-2)" /> Pickup:{' '}
                      {pickupRiderName ? (
                        <button
                          type="button"
                          className="ck-link-btn"
                          style={{ color: 'var(--ck-text)', fontWeight: 700 }}
                          title="Open pickup rider profile"
                          onClick={() => openRider(orderDoc.pickupRiderId || orderDoc.riderId || pickupRiderName)}
                        >
                          {pickupRiderName}
                        </button>
                      ) : (
                        <strong style={{ color: 'var(--ck-text)' }}>Unassigned</strong>
                      )}
                      <span>· Delivery:</span>
                      {deliveryRiderName ? (
                        <button
                          type="button"
                          className="ck-link-btn"
                          style={{ color: 'var(--ck-text)', fontWeight: 700 }}
                          title="Open delivery rider profile"
                          onClick={() => openRider(orderDoc.deliveryRiderId || orderDoc.riderId || deliveryRiderName)}
                        >
                          {deliveryRiderName}
                        </button>
                      ) : (
                        <strong style={{ color: 'var(--ck-text)' }}>Unassigned</strong>
                      )}
                    </span>
                    {!isViewer && (() => {
                      const stNorm = String(orderDoc.status || '').toLowerCase().trim();
                      const partReadyOk = Boolean(partialMeta.isPartReady || partialMeta.isRestReady || orderDoc.partialDeliveryReady === true);
                      const blockedNotReady = !partReadyOk && (['reached laundry facility', 'reached store', 'processing', 'washing', 'drying', 'ironing', 'folding'].includes(stNorm) || orderDoc.readyOnRack === false);
                      return (
                        <>
                          {(partialMeta.restAssignBanner || partialMeta.partReadyLabel) && (
                            <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 99, background: partialMeta.amountDue > 0 ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', color: partialMeta.amountDue > 0 ? 'var(--ck-warn)' : 'var(--ck-accent-2)', border: `1px solid ${partialMeta.amountDue > 0 ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}` }}>
                              {partialMeta.restAssignBanner || partialMeta.partReadyLabel}
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={blockedNotReady}
                            title={blockedNotReady ? 'Bags must be Ready on Rack before assigning a delivery rider' : undefined}
                            onClick={() => setRiderPickerOpen((v) => !v)}
                            style={{ ...navyBtn, ...(blockedNotReady ? { opacity: 0.45, cursor: 'not-allowed' } : {}) }}
                          >
                            {orderDoc.riderId || orderDoc.deliveryRiderId ? 'Reassign' : 'Assign Rider'}
                          </button>
                          {(orderDoc.riderId || orderDoc.pickupRiderId || orderDoc.deliveryRiderId) && (
                            <button type="button" disabled={riderBusy} onClick={handleUnassignRider} style={{ border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', borderRadius: 10, padding: '7px 11px', fontSize: 11.5, fontWeight: 800, cursor: 'pointer' }}>Unassign</button>
                          )}
                        </>
                      );
                    })()}
                  </>
                )}
              </div>
            </div>

            {riderPickerOpen && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 12, padding: 10 }}>
                <select value={selectedRiderId} onChange={(e) => setSelectedRiderId(e.target.value)} style={{ ...inputStyle, flex: '1 1 220px' }}>
                  <option value="">Select rider…</option>
                  {riders.map((r) => <option key={r.id} value={r.id}>{r.name} {r.onDuty ? '(On duty)' : '(Off duty)'}</option>)}
                </select>
                <button type="button" disabled={riderBusy || !selectedRiderId} onClick={handleAssignRider} style={blueBtn}>{riderBusy ? 'Assigning…' : 'Confirm Assign'}</button>
                <button type="button" onClick={() => setRiderPickerOpen(false)} style={outlineBtn}>Cancel</button>
              </div>
            )}
          </section>

          {/* Section 2: Services Editor */}
          <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--ck-border)', paddingBottom: 10 }}>
              <Repeat size={16} color="var(--ck-accent-2)" />
              <strong style={{ fontSize: 13.5, color: 'var(--ck-text)' }}>2. Services Editor</strong>
              <span className="tabular" style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', borderRadius: 99, padding: '2px 9px', fontSize: 10.5, fontWeight: 800 }}>{serviceLines.length} line(s) · {billSummary.totalServiceKg} kg · {billSummary.totalServicePcs} pcs</span>
            </div>

            {!isViewer && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Quick add:</span>
                {CORE_QUICK_SERVICES.map((svc) => {
                  const liveRate = lookupCatalogRate(svc.name, svc.isKg, catalog.byKey) || svc.fallbackRate;
                  return (
                    <button key={svc.name} type="button" onClick={() => addServiceLine({ ...svc, rate: liveRate })} style={{ ...outlineBtn, padding: '5px 10px', fontSize: 11 }}>
                      <Plus size={11} /> {svc.name} ₹{liveRate}{svc.isKg ? '/kg' : '/pc'}
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 620, borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--ck-border-strong)', textAlign: 'left', fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                    <th style={{ padding: '6px 8px 6px 0' }}>Service</th>
                    <th style={{ padding: '6px 8px' }}>Type</th>
                    <th style={{ padding: '6px 8px' }}>Weight (kg)</th>
                    <th style={{ padding: '6px 8px' }}>Pieces (pcs)</th>
                    <th style={{ padding: '6px 8px' }}>Rate (₹)</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Subtotal</th>
                    {!isViewer && <th style={{ padding: '6px 0 6px 8px', textAlign: 'right' }}>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {serviceLines.length === 0 ? (
                    <tr><td colSpan={7} style={{ padding: 20, textAlign: 'center', color: 'var(--ck-text-muted)' }}>No services yet. Add one above or search the live catalog below.</td></tr>
                  ) : serviceLines.map((line, idx) => {
                    const sub = line.isKg ? Math.round(Math.max(0, toNum(line.kg)) * Math.max(0, toNum(line.rate))) : Math.round(Math.max(0, Math.round(toNum(line.qty))) * Math.max(0, toNum(line.rate)));
                    const isWash = line.group === 'wash_fold' || line.group === 'wash_iron';
                    return (
                      <tr key={line.uid} style={{ borderBottom: '1px solid var(--ck-border)' }}>
                        <td style={{ padding: '8px 8px 8px 0' }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center', minWidth: 185 }}>
                            <input disabled={isViewer} value={line.name} onChange={(e) => { const nm = e.target.value; setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, name: nm, group: groupFromName(nm) } : x))); markDirty(); }} style={{ ...inputStyle, flex: 1, minWidth: 110 }} />
                            {!isViewer && (
                              <select
                                aria-label="Change service"
                                value=""
                                onChange={(e) => {
                                  const nm = e.target.value;
                                  if (!nm) return;
                                  const preset = CORE_QUICK_SERVICES.find((s) => s.name === nm);
                                  const catHit = catalog.list.find((c) => c.name === nm);
                                  const picked = preset || catHit;
                                  if (!picked) return;
                                  const nextIsKg = Boolean(picked.isKg);
                                  const nextRate = toNum(picked.rate ?? picked.fallbackRate) || lookupCatalogRate(picked.name, nextIsKg, catalog.byKey);
                                  setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, name: picked.name, group: picked.group || groupFromName(picked.name), isKg: nextIsKg, rate: nextRate, kg: nextIsKg ? (toNum(x.kg) > 0 ? x.kg : 1) : 0 } : x)));
                                  markDirty();
                                }}
                                style={{ ...outlineBtn, padding: '4px 6px', fontSize: 10.5, width: 72, cursor: 'pointer' }}
                              >
                                <option value="">Change</option>
                                {CORE_QUICK_SERVICES.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                                {catalog.list.filter((c) => !CORE_QUICK_SERVICES.some((s) => s.name.toLowerCase() === c.name.toLowerCase())).slice(0, 60).map((c) => (
                                  <option key={c.id || c.name} value={c.name}>{c.name} (₹{c.rate})</option>
                                ))}
                              </select>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '8px' }}><select disabled={isViewer} value={line.isKg ? 'kg' : 'pc'} onChange={(e) => { setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, isKg: e.target.value === 'kg' } : x))); markDirty(); }} style={{ ...inputStyle, width: 78 }}><option value="kg">Per kg</option><option value="pc">Per pc</option></select></td>
                        <td style={{ padding: '8px' }}><input type="number" step="0.1" min="0" disabled={isViewer} value={line.kg} onChange={(e) => { setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, kg: e.target.value } : x))); markDirty(); }} style={{ ...inputStyle, width: 74, fontFamily: 'monospace' }} /></td>
                        <td style={{ padding: '8px' }}><input type="number" min="0" disabled={isViewer} value={line.qty} onChange={(e) => { setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x))); markDirty(); }} style={{ ...inputStyle, width: 74, fontFamily: 'monospace' }} /></td>
                        <td style={{ padding: '8px' }}><input type="number" min="0" disabled={isViewer} value={line.rate} onChange={(e) => { setServiceLines((prev) => prev.map((x, i) => (i === idx ? { ...x, rate: e.target.value } : x))); markDirty(); }} style={{ ...inputStyle, width: 74, fontFamily: 'monospace' }} /></td>
                        <td className="tabular" style={{ padding: '8px', textAlign: 'right', fontWeight: 900, color: 'var(--ck-text)' }}>₹{sub.toLocaleString('en-IN')}</td>
                        {!isViewer && (
                          <td style={{ padding: '8px 0 8px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {isWash && <button type="button" onClick={() => switchWashLine(idx)} style={{ ...outlineBtn, padding: '4px 8px', fontSize: 10.5, marginRight: 4 }}>{line.group === 'wash_fold' ? '→ Iron' : '→ Fold'}</button>}
                            <button type="button" onClick={() => { setServiceLines((prev) => prev.filter((_, i) => i !== idx)); markDirty(); }} style={{ border: 'none', background: 'transparent', color: 'var(--ck-danger)', cursor: 'pointer', padding: 4 }}><Trash2 size={14} /></button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {!isViewer && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 12 }}>
                <div>
                  <label style={lblStyle}>Add from Live Price Catalog</label>
                  <input value={catalogQuery} onChange={(e) => setCatalogQuery(e.target.value)} placeholder="Search blazer, saree, blanket, sneaker…" style={inputStyle} />
                  {catalogQuery.trim().length > 0 && (
                    <div style={{ marginTop: 6, maxHeight: 150, overflowY: 'auto', border: '1px solid var(--ck-border-strong)', borderRadius: 10, background: 'var(--ck-surface-2)' }}>
                      {filteredCatalog.length === 0 ? <div style={{ padding: 8, fontSize: 11, color: 'var(--ck-text-muted)' }}>No match.</div> : filteredCatalog.map((item) => (
                        <button key={item.id} type="button" onClick={() => { addServiceLine(item); setCatalogQuery(''); }} style={{ display: 'flex', width: '100%', justifyContent: 'space-between', padding: '7px 10px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', cursor: 'pointer', fontSize: 12 }}>
                          <strong style={{ color: 'var(--ck-text)' }}>{item.name}</strong>
                          <span className="tabular" style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--ck-accent-2)' }}>₹{item.rate}{item.isKg ? '/kg' : '/pc'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label style={lblStyle}>Add Custom Service</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input value={customSvcName} onChange={(e) => setCustomSvcName(e.target.value)} placeholder="Service name" style={{ ...inputStyle, flex: '1 1 120px' }} />
                    <select value={customSvcIsKg ? 'kg' : 'pc'} onChange={(e) => setCustomSvcIsKg(e.target.value === 'kg')} style={{ ...inputStyle, width: 78 }}><option value="pc">Per pc</option><option value="kg">Per kg</option></select>
                    <input type="number" min="0" value={customSvcRate} onChange={(e) => setCustomSvcRate(e.target.value)} placeholder="₹" style={{ ...inputStyle, width: 68 }} />
                    <button type="button" onClick={() => { if (!customSvcName.trim()) return; addServiceLine({ name: customSvcName.trim(), isKg: customSvcIsKg, rate: toNum(customSvcRate) }); setCustomSvcName(''); setCustomSvcRate(''); }} style={navyBtn}>Add</button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Section 3: Jute Bags & Per-Bag Weight (kg) */}
          <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--ck-border)', paddingBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Package size={16} color="var(--ck-accent-2)" />
                <strong style={{ fontSize: 13.5, color: 'var(--ck-text)' }}>3. Jute Bags, Contents &amp; Weight (kg)</strong>
                <MetricFormulaEye {...(getExplainerItem('workbench', 'bagless_and_release') || {})} />
                <span className="tabular" style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', borderRadius: 99, padding: '2px 9px', fontSize: 10.5, fontWeight: 800 }}>{bagTotals.count} bag(s) · {bagTotals.kg} kg · {bagTotals.pcs} pcs</span>
              </div>
              {!isViewer && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {bagEdits.length > 0 && <button type="button" onClick={syncBagsToServices} style={outlineBtn}>Sync Bags → Services</button>}
                  {bagEdits.length === 1 && <button type="button" onClick={syncServicesToSingleBag} style={outlineBtn}>Copy Services → Bag</button>}
                  <button type="button" onClick={() => { setAttachOpen((v) => !v); setAttachErr(''); }} style={navyBtn}><Plus size={12} /> Attach Free Bag</button>
                </div>
              )}
            </div>

            {bagEdits.length > 0 && (bagTotals.kg !== billSummary.totalServiceKg || bagTotals.pcs !== billSummary.totalServicePcs) && (
              <div style={{ background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 10, padding: '8px 12px', fontSize: 12, fontWeight: 600 }}>
                Bag totals (<strong>{bagTotals.kg} kg · {bagTotals.pcs} pcs</strong>) differ from services (<strong>{billSummary.totalServiceKg} kg · {billSummary.totalServicePcs} pcs</strong>).
              </div>
            )}

            {attachOpen && (
              <div style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 12, color: 'var(--ck-text)' }}>Attach Free Bag</strong>
                  <button type="button" onClick={() => setAttachOpen(false)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--ck-text-dim)' }}><X size={15} /></button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                  <input value={attachCodeInput} onChange={(e) => { setAttachCodeInput(e.target.value); setAttachSelectedBagId(''); }} placeholder="4-char code" style={{ ...inputStyle, fontFamily: 'monospace', textTransform: 'uppercase' }} />
                  <select value={attachSelectedBagId} onChange={(e) => { setAttachSelectedBagId(e.target.value); setAttachCodeInput(''); }} style={inputStyle}>
                    <option value="">Free bags ({freeBags.length})</option>
                    {freeBags.slice(0, 150).map((b) => <option key={b.id} value={b.id}>{bagDisplayCode(b)}{b.slot_id ? ` · ${b.slot_id}` : ''}</option>)}
                  </select>
                  <select value={attachLane} onChange={(e) => setAttachLane(e.target.value)} style={inputStyle}>
                    {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                  <input type="number" step="0.1" min="0" value={attachWeightKg} onChange={(e) => setAttachWeightKg(e.target.value)} placeholder="Weight (kg)" style={inputStyle} />
                  <input type="number" min="0" value={attachPieces} onChange={(e) => setAttachPieces(e.target.value)} placeholder="Pieces" style={inputStyle} />
                  <select value={attachSlotId} onChange={(e) => setAttachSlotId(e.target.value)} style={inputStyle}>
                    <option value="">No slot</option>
                    {sortedSlotIds.map((sid) => <option key={sid} value={sid}>{sid} ({slotOccupancyMap.get(sid) || 0}{sid === 'CR1' || sid === 'CR2' ? '/25' : '/3'})</option>)}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input value={attachNote} onChange={(e) => setAttachNote(e.target.value)} placeholder="What's inside this bag?" style={{ ...inputStyle, flex: '1 1 200px' }} />
                  <button type="button" disabled={attachBusy} onClick={handleAttachFreeBag} style={blueBtn}>{attachBusy ? 'Attaching…' : 'Attach Bag'}</button>
                </div>
                {attachErr && <div style={{ color: 'var(--ck-danger)', fontSize: 12, fontWeight: 700 }}>{attachErr}</div>}
              </div>
            )}

            {bagEdits.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 18, color: 'var(--ck-text-muted)', fontSize: 12 }}>
                Proceeding without bags (0 attached). Orders can progress and complete without jute bags.
              </div>
            ) : bagEdits.map((b, idx) => (
              <div key={b.id} style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => openBag(b.code || b.id)}
                      title={`Open bag ${b.code || b.id} on Dark Store floor`}
                      style={{
                        background: 'var(--ck-surface-2)',
                        border: '1px solid var(--ck-border-strong)',
                        color: 'var(--ck-accent-2)',
                        borderRadius: 8,
                        padding: '3px 9px',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontSize: 12,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {b.code}
                    </button>
                    {b.is_orphan && <span style={{ background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 6, padding: '2px 7px', fontSize: 10, fontWeight: 900 }}>DETACHED / STALE</span>}
                    {b.conflict_flag && <span style={{ background: 'var(--ck-danger-solid)', color: '#ffffff', borderRadius: 6, padding: '2px 7px', fontSize: 10, fontWeight: 900 }}>CONFLICT</span>}
                  </div>
                  {!isViewer && (
                    <button type="button" onClick={() => handleReleaseBag(b)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', borderRadius: 8, padding: '4px 9px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                      <Trash2 size={11} /> Release
                    </button>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8 }}>
                  <div>
                    <label style={lblStyle}>Service / Lane</label>
                    <select disabled={isViewer} value={b.service_lane} onChange={(e) => { const lane = e.target.value; setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, service_lane: lane, current_service: canonicalServiceDisplay(lane) } : x))); markDirty(); }} style={inputStyle}>
                      {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={lblStyle}>Weight (kg)</label>
                    <input type="number" step="0.1" min="0" disabled={isViewer} value={b.weight_kg} onChange={(e) => { setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, weight_kg: e.target.value } : x))); markDirty(); }} placeholder="0.0" style={{ ...inputStyle, fontFamily: 'monospace' }} />
                  </div>
                  <div>
                    <label style={lblStyle}>Pieces (pcs)</label>
                    <input type="number" min="0" disabled={isViewer} value={b.cloth_count} onChange={(e) => { setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, cloth_count: e.target.value } : x))); markDirty(); }} placeholder="0" style={{ ...inputStyle, fontFamily: 'monospace' }} />
                  </div>
                  <div>
                    <label style={lblStyle}>Rack Slot</label>
                    <select disabled={isViewer} value={b.slot_id} onChange={(e) => {
                      const sid = e.target.value;
                      if (sid && sid !== b.orig_slot_id && sid !== 'CR1' && sid !== 'CR2') {
                        const occ = slotOccupancyMap.get(sid) || 0;
                        if (occ > 0) {
                          setConfirmModal({
                            title: `Share rack slot ${sid}?`,
                            message: `Slot ${sid} already has ${occ}/3 bag(s). Share this slot with bag ${b.code}?`,
                            confirmLabel: 'Share Slot',
                            onConfirm: () => {
                              setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, slot_id: sid } : x)));
                              markDirty();
                            },
                          });
                          return;
                        }
                      }
                      setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, slot_id: sid } : x)));
                      markDirty();
                    }} style={inputStyle}>
                      <option value="">No slot</option>
                      {sortedSlotIds.map((sid) => <option key={sid} value={sid}>{sid} ({slotOccupancyMap.get(sid) || 0}{sid === 'CR1' || sid === 'CR2' ? '/25' : '/3'})</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={lblStyle}>Bag Stage</label>
                    <select disabled={isViewer} value={b.bag_stage} onChange={(e) => { setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, bag_stage: e.target.value } : x))); markDirty(); }} style={inputStyle}>
                      {BAG_STAGES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={lblStyle}>Contents / Label</label>
                    <input disabled={isViewer} value={b.split_note} onChange={(e) => { setBagEdits((prev) => prev.map((x, i) => (i === idx ? { ...x, split_note: e.target.value } : x))); markDirty(); }} placeholder="e.g. 2 blazers" style={inputStyle} />
                  </div>
                </div>
              </div>
            ))}
          </section>

          {/* Delivery Trips (Part Deliveries) */}
          {(partialMeta.hadPartialDeliveries || partialMeta.trips.length > 0) && (
            <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--ck-border)', paddingBottom: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 900, color: 'var(--ck-text)' }}>
                  <Truck size={15} color="var(--ck-accent-2)" /> Delivery Trips ({partialMeta.trips.length})
                </span>
                <span className="tabular" style={{ fontSize: 11.5, fontWeight: 700, color: partialMeta.amountDue > 0 ? 'var(--ck-warn)' : 'var(--ck-ok)' }}>
                  {partialMeta.moneySplitLabel || `Delivered ${partialMeta.deliveredCount} · Pending ${partialMeta.pendingCount}`}
                </span>
              </div>
              {partialMeta.trips.length > 0 && (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: 'var(--ck-text-muted)', borderBottom: '1px solid var(--ck-border)' }}>
                        <th style={{ padding: '6px 8px' }}>Time (IST)</th>
                        <th style={{ padding: '6px 8px' }}>Rider</th>
                        <th style={{ padding: '6px 8px' }}>Bags</th>
                        <th style={{ padding: '6px 8px' }}>Handed To / Reason</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Paid / Left</th>
                      </tr>
                    </thead>
                    <tbody>
                      {partialMeta.trips.map((t) => {
                        const rObj = riders.find((r) => r.id === t.riderId);
                        return (
                          <tr key={t.index} style={{ borderBottom: '1px solid var(--ck-border)' }}>
                            <td className="tabular" style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>{t.atMs ? formatIst24h(t.atMs) : '—'}</td>
                            <td style={{ padding: '7px 8px' }}>{rObj?.name || t.riderId || '—'}</td>
                            <td style={{ padding: '7px 8px', fontFamily: 'monospace' }}>{t.bags.map((b) => (b.service ? `${b.bagId} (${b.service})` : b.bagId)).join(', ') || '—'}</td>
                            <td style={{ padding: '7px 8px', color: 'var(--ck-text-dim)' }}>{[t.handedTo, t.reasonText, t.note].filter(Boolean).join(' · ') || '—'}</td>
                            <td className="tabular" style={{ padding: '7px 8px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700 }}>
                              Paid ₹{fmtInrPlain(t.amountPaid)}{t.amountLeft > 0 ? ` · Left ₹${fmtInrPlain(t.amountLeft)}` : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {partialMeta.pendingBagIds.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                  <strong style={{ color: 'var(--ck-text)' }}>Pending bags:</strong>{' '}
                  <span style={{ fontFamily: 'monospace' }}>{partialMeta.pendingBagIds.join(', ')}</span>
                </div>
              )}
            </section>
          )}

          {/* Section 4: Billing & Payment Reconciliation */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: 14 }}>
            <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderBottom: '1px solid var(--ck-border)', paddingBottom: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 900, color: 'var(--ck-text)' }}><IndianRupee size={16} color="var(--ck-accent-2)" /> 4. Payment Editor</span>
                {!isViewer && billSummary.remainingDue > 0 && (
                  <button type="button" onClick={() => { setPaymentForm((prev) => ({ ...prev, alreadyPaid: String(Math.max(0, billSummary.totalBill - billSummary.walletUsed)), status: 'completed' })); markDirty(); }} style={{ ...blueBtn, padding: '5px 10px', fontSize: 11 }}>
                    {billSummary.alreadyPaid > 0 ? `Mark remaining ₹${fmtInrPlain(billSummary.remainingDue)} paid` : 'Mark Full Balance Paid'}
                  </button>
                )}
              </div>
              {editPreview.hasPartialPayment && (
                <div style={{
                  padding: '9px 12px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 600,
                  border: `1px solid ${editPreview.needsRefund ? 'var(--ck-danger-border)' : 'var(--ck-warn-border)'}`,
                  background: editPreview.needsRefund ? 'var(--ck-danger-soft)' : 'var(--ck-warn-soft)',
                  color: editPreview.needsRefund ? 'var(--ck-danger)' : 'var(--ck-warn)',
                }}>
                  {editPreview.needsRefund
                    ? `₹${fmtInrPlain(editPreview.alreadyPaid)} was already paid. New total ₹${fmtInrPlain(editPreview.newTotal)} is lower: refund ₹${fmtInrPlain(editPreview.overpaidBy)} required.`
                    : `₹${fmtInrPlain(editPreview.alreadyPaid)} was already paid on an earlier delivery trip. Updated balance due will be ₹${fmtInrPlain(editPreview.newDue)}.`}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div><label style={lblStyle}>Payment Status</label><select disabled={isViewer} value={paymentForm.status} onChange={(e) => { setPaymentForm({ ...paymentForm, status: e.target.value }); markDirty(); }} style={inputStyle}>{PAYMENT_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></div>
                <div>
                  <label style={lblStyle}>Method (UPI Default)</label>
                  <select
                    disabled={isViewer || paymentForm.method === 'Cash'}
                    value={paymentForm.method === 'Cash' ? 'UPI' : paymentForm.method}
                    onChange={(e) => { setPaymentForm({ ...paymentForm, method: e.target.value }); markDirty(); }}
                    style={inputStyle}
                  >
                    {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    {paymentForm.method && paymentForm.method !== 'Cash' && !PAYMENT_METHODS.some((m) => m.id === paymentForm.method) && (
                      <option value={paymentForm.method}>{paymentForm.method}</option>
                    )}
                  </select>
                </div>
                {!isViewer && (
                  <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => {
                          const nextMethod = paymentForm.method === 'Cash' ? 'UPI' : 'Cash';
                          setPaymentForm({ ...paymentForm, method: nextMethod });
                          setShowCashFallback(nextMethod === 'Cash');
                          markDirty();
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 8,
                          border: `1px solid ${paymentForm.method === 'Cash' ? 'var(--ck-warn-border)' : 'var(--ck-border-strong)'}`,
                          background: paymentForm.method === 'Cash' ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)',
                          color: paymentForm.method === 'Cash' ? 'var(--ck-warn)' : 'var(--ck-text-dim)',
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {paymentForm.method === 'Cash' ? 'Cash (Fallback) Selected · Switch back to UPI' : 'Cash (Fallback)'}
                      </button>
                    </div>
                    {(showCashFallback || paymentForm.method === 'Cash') && paymentForm.method === 'Cash' && (
                      <div style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', fontSize: 11.5, fontWeight: 600 }}>
                        Fallback option: use Cash only when UPI/Online isn&apos;t possible.
                      </div>
                    )}
                  </div>
                )}
                <div>
                  <label style={{ ...lblStyle, display: 'flex', justifyContent: 'space-between' }}>
                    <span>Delivery Fee (₹) {paymentForm.deliveryFeeManualOverride ? '(Manual)' : '(Auto)'}</span>
                    <input type="checkbox" disabled={isViewer} checked={Boolean(paymentForm.deliveryFeeManualOverride)} onChange={(e) => { setPaymentForm({ ...paymentForm, deliveryFeeManualOverride: e.target.checked, deliveryFee: String(billSummary.deliveryFee) }); markDirty(); }} />
                  </label>
                  <input type="number" min="0" disabled={isViewer || !paymentForm.deliveryFeeManualOverride} value={paymentForm.deliveryFeeManualOverride ? paymentForm.deliveryFee : billSummary.deliveryFee} onChange={(e) => { setPaymentForm({ ...paymentForm, deliveryFee: e.target.value }); markDirty(); }} style={{ ...inputStyle, fontFamily: 'monospace', background: paymentForm.deliveryFeeManualOverride ? 'var(--ck-surface)' : 'var(--ck-surface-2)', opacity: paymentForm.deliveryFeeManualOverride ? 1 : 0.72 }} />
                </div>
                <div><label style={lblStyle}>Convenience Fee (₹)</label><input type="number" min="0" disabled={isViewer} value={paymentForm.convenienceFee} onChange={(e) => { setPaymentForm({ ...paymentForm, convenienceFee: e.target.value }); markDirty(); }} style={{ ...inputStyle, fontFamily: 'monospace' }} /></div>
                <div><label style={lblStyle}>Discount / Cover (₹)</label><input type="number" min="0" disabled={isViewer} value={paymentForm.discount} onChange={(e) => { setPaymentForm({ ...paymentForm, discount: e.target.value }); markDirty(); }} style={{ ...inputStyle, fontFamily: 'monospace' }} /></div>
                <div><label style={lblStyle}>Wallet Used (₹)</label><input type="number" min="0" disabled={isViewer} value={paymentForm.walletUsed} onChange={(e) => { setPaymentForm({ ...paymentForm, walletUsed: e.target.value }); markDirty(); }} style={{ ...inputStyle, fontFamily: 'monospace' }} /></div>
                <div><label style={lblStyle}>Already Paid (₹)</label><input type="number" min="0" disabled={isViewer} value={paymentForm.alreadyPaid} onChange={(e) => { setPaymentForm({ ...paymentForm, alreadyPaid: e.target.value }); markDirty(); }} style={{ ...inputStyle, fontFamily: 'monospace' }} /></div>
                <div>
                  <label style={{ ...lblStyle, display: 'flex', justifyContent: 'space-between' }}>
                    <span>Total Override</span>
                    <input
                      type="checkbox"
                      disabled={isViewer}
                      checked={paymentForm.manualTotalOverride}
                      onChange={(e) => {
                        const nextOn = e.target.checked;
                        const nextManual = String(billSummary.computedTotal);
                        setPaymentForm({
                          ...paymentForm,
                          manualTotalOverride: nextOn,
                          manualTotal: nextManual,
                          ...(nextOn && paymentForm.status === 'completed' ? { alreadyPaid: String(Math.max(0, round0(nextManual || 0))) } : {}),
                        });
                        markDirty();
                      }}
                    />
                  </label>
                  <input
                    type="number"
                    min="0"
                    disabled={isViewer || !paymentForm.manualTotalOverride}
                    value={paymentForm.manualTotalOverride ? paymentForm.manualTotal : billSummary.computedTotal}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setPaymentForm({
                        ...paymentForm,
                        manualTotal: nextVal,
                        ...(paymentForm.status === 'completed' ? { alreadyPaid: String(Math.max(0, round0(nextVal || 0))) } : {}),
                      });
                      markDirty();
                    }}
                    style={{ ...inputStyle, fontFamily: 'monospace', background: paymentForm.manualTotalOverride ? 'var(--ck-surface)' : 'var(--ck-surface-2)', opacity: paymentForm.manualTotalOverride ? 1 : 0.72 }}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}><label style={lblStyle}>Payment Ref / Transaction ID</label><input disabled={isViewer} value={paymentForm.paymentId} onChange={(e) => { setPaymentForm({ ...paymentForm, paymentId: e.target.value }); markDirty(); }} placeholder="UPI / PhonePe / Cash receipt" style={{ ...inputStyle, fontFamily: 'monospace' }} /></div>
                <div style={{ gridColumn: '1 / -1' }}><label style={lblStyle}>Payment Notes</label><input disabled={isViewer} value={paymentForm.notes} onChange={(e) => { setPaymentForm({ ...paymentForm, notes: e.target.value }); markDirty(); }} style={inputStyle} /></div>
              </div>
            </section>

            <section style={{ ...cardStyle, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 14 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9, fontSize: 13 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--ck-text)', borderBottom: '1px solid var(--ck-border)', paddingBottom: 10, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span>Live Bill &amp; Balance Summary</span>
                  <MetricFormulaEye {...(getExplainerItem('workbench', 'bill_formula') || {})} />
                </strong>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Per-Kg Services ({billSummary.totalServiceKg} kg)</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>₹{billSummary.kgSubtotal.toLocaleString('en-IN')}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Per-Piece Services ({billSummary.totalServicePcs} pcs)</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>₹{billSummary.pieceSubtotal.toLocaleString('en-IN')}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Delivery + Convenience Fees</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>+ ₹{(billSummary.deliveryFee + billSummary.convenienceFee).toLocaleString('en-IN')}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Discounts / Coupon / Cover</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-accent-2)' }}>- ₹{billSummary.discount.toLocaleString('en-IN')}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--ck-border-strong)', paddingTop: 10, fontSize: 15.5, fontWeight: 900, color: 'var(--ck-text)' }}><span>Total Order Bill</span><span className="tabular" style={{ fontFamily: 'monospace' }}>₹{billSummary.totalBill.toLocaleString('en-IN')}</span></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Less Wallet Used</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>- ₹{billSummary.walletUsed.toLocaleString('en-IN')}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--ck-text-dim)' }}><span>Less Already Paid</span><strong className="tabular" style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>- ₹{billSummary.alreadyPaid.toLocaleString('en-IN')}</strong></div>
              </div>
              <div style={{
                borderRadius: 12,
                padding: '14px 16px',
                border: `1.5px solid ${billSummary.remainingDue > 0 ? 'var(--ck-danger-border)' : billSummary.remainingDue < 0 ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}`,
                background: billSummary.remainingDue > 0 ? 'var(--ck-danger-soft)' : billSummary.remainingDue < 0 ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)',
                color: billSummary.remainingDue > 0 ? 'var(--ck-danger)' : billSummary.remainingDue < 0 ? 'var(--ck-warn)' : 'var(--ck-accent-2)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 900, textTransform: 'uppercase' }}>
                    {billSummary.remainingDue > 0 ? 'Remaining Amount to Pay' : billSummary.remainingDue < 0 ? 'Overpaid / Refund Due' : 'Fully Paid'}
                  </span>
                  <span style={{ fontFamily: 'monospace', fontSize: 24, fontWeight: 900 }}>₹{Math.abs(billSummary.remainingDue).toLocaleString('en-IN')}</span>
                </div>
                <div style={{ fontSize: 11, fontWeight: 600, marginTop: 4 }}>
                  {billSummary.remainingDue === 0 ? 'Settled (₹0 due).' : billSummary.remainingDue > 0 ? `Collect via ${paymentForm.method}.` : 'Verify refund or wallet credit.'}
                </div>
              </div>
              {orderDoc?.id && <HistoryList history={verDoc?.history} orderId={orderDoc.id} />}
            </section>
          </div>
        </>
      )}

      {/* Sticky Save Bar */}
      {orderDoc && orderForm && !isViewer && (
        <div style={{ position: 'sticky', bottom: 10, zIndex: 30, background: 'var(--ck-surface-frosted)', backdropFilter: 'blur(12px)', border: '1px solid var(--ck-accent-border)', borderRadius: 14, padding: '12px 16px', boxShadow: 'var(--ck-shadow-md)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ fontSize: 12.5 }}>
            {saveErr ? (
              <span style={{ color: 'var(--ck-danger)', fontWeight: 700 }}>{saveErr}</span>
            ) : (
              <span className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                Bill: <strong style={{ color: 'var(--ck-text)' }}>₹{billSummary.totalBill.toLocaleString('en-IN')}</strong> · Paid: <strong style={{ color: 'var(--ck-accent-2)' }}>₹{(billSummary.walletUsed + billSummary.alreadyPaid).toLocaleString('en-IN')}</strong> · {billSummary.remainingDue >= 0 ? 'Remaining' : 'Refund'}: <strong style={{ color: billSummary.remainingDue > 0 ? 'var(--ck-danger)' : 'var(--ck-ok)' }}>₹{Math.abs(billSummary.remainingDue).toLocaleString('en-IN')}</strong>
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {dirty && <button type="button" disabled={saving} onClick={() => hydrateFormsFromDocs(orderDoc, verDoc, linkedBagDocs, orderForm.collection)} style={outlineBtn}>Discard</button>}
            <button type="button" disabled={saving} onClick={handleSaveAll} style={{ ...navyBtn, padding: '10px 18px' }}>
              {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />} {saving ? 'Saving…' : 'Save All Changes'}
            </button>
          </div>
        </div>
      )}

      {/* Admin-Only Permanent Delete Modal */}
      <ConfirmDeleteModal
        open={Boolean(deleteModalOpen && canDeleteOrder && orderDoc)}
        title="Permanently Delete Order"
        itemLabel={orderDoc ? `Order #${orderDoc.globalOrderNumber || orderDoc.id.slice(-6)} · ${orderDoc.userName || orderDoc.customerName || 'Customer'}` : ''}
        description="Deletes this order document from Firestore and archives a full restorePayload snapshot in Deletion Reports. Cannot be undone."
        busy={deleteBusy}
        onClose={() => !deleteBusy && setDeleteModalOpen(false)}
        onConfirm={handlePermanentDeleteOrder}
      />

      {/* In-App Confirmation Modal (Share slot / Release bag) */}
      {confirmModal && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9720 }}>
          <div className="ck-overlay" onClick={() => setConfirmModal(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              {confirmModal.title}
            </div>
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>{confirmModal.message}</p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setConfirmModal(null)}>Cancel</button>
                <button
                  type="button"
                  className={confirmModal.danger ? 'ck-btn-danger' : 'ck-btn-primary'}
                  onClick={() => {
                    const fn = confirmModal.onConfirm;
                    setConfirmModal(null);
                    fn?.();
                  }}
                >
                  {confirmModal.confirmLabel || 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* In-App Unassign Rider Reason Prompt */}
      {unassignPrompt && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9720 }}>
          <div className="ck-overlay" onClick={() => setUnassignPrompt(null)} />
          <div role="dialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 430 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              Unassign Rider
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                executeUnassignRider(unassignPrompt.reason);
              }}
              style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <label style={{ fontSize: 12.5, color: 'var(--ck-text-dim)' }}>Reason for unassigning rider (optional):</label>
              <input
                className="ck-input"
                autoFocus
                value={unassignPrompt.reason}
                onChange={(e) => setUnassignPrompt({ reason: e.target.value })}
                placeholder="Unassigned from Order Editor"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setUnassignPrompt(null)}>Cancel</button>
                <button type="submit" className="ck-btn-danger">Unassign Rider</button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
