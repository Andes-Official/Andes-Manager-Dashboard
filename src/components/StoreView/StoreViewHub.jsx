import React, { Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { logManagerActivity } from '../../lib/staffActivityLog';
import ManualDeliveryPaymentModal from '../Ops/ManualDeliveryPaymentModal';
import {
  computeManualDeliveryPaymentPatch,
  getManualDeliveryDueState,
  DELIVERY_PAYMENT_OUTCOMES,
} from '../../lib/manualDeliveryPayment';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  Clock,
  Columns3,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Footprints,
  Grid3X3,
  Layers,
  MapPin,
  MessageSquareWarning,
  MoreVertical,
  MoveRight,
  Package,
  Phone,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Trash2,
  Unlink,
  User,
  UserCheck,
  WashingMachine,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  fetchCustomerWalletSummary,
  fetchUserProfile,
  maskPhone,
} from '../../firebase';
import { ActionMenu, ConfirmDeleteModal, MetricFormulaEye, RollingNumber, StatusPill } from '../ui';
import CockpitChart from '../ui/CockpitChart';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useScreenLock } from '../../context/ScreenLockContext';
import { useOverlayEscape } from '../../lib/overlayStack';

let _scanAudioCtx = null;

function playScanChime(kind = 'ok') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!_scanAudioCtx || _scanAudioCtx.state === 'closed') {
      _scanAudioCtx = new AudioCtx();
    }
    const ctx = _scanAudioCtx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    if (kind === 'ok') {
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.start();
      osc.stop(ctx.currentTime + 0.17);
    } else if (kind === 'warn') {
      osc.frequency.setValueAtTime(520, ctx.currentTime);
      gain.gain.setValueAtTime(0.07, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc.start();
      osc.stop(ctx.currentTime + 0.19);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(260, ctx.currentTime);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.start();
      osc.stop(ctx.currentTime + 0.23);
    }
  } catch { /* ignore audio errors */ }
}
import { normalizeAreaKey } from '../../lib/puneAreas';
import { getOrderPartialMeta } from '../../lib/partialDelivery';
import { formatActionableError } from '../../lib/errorGuidance';
import ManagerAreaPickerModal from './ManagerAreaPickerModal';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { classifyPipelineStage, humanizeOrderStatus, isCancelledOrder, isOrderDelivered, isTestOrderLike } from '../../lib/orders';
import {
  formatBreakPolicySummary,
  formatHhmm12,
  inferWorkerRoleId,
  parseOrderContents,
  resolveOrderLinkedBags,
  resolveWorkerSchedule,
  WORKER_ROLE_LABELS,
} from '../../lib/orderBagDetails';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import {
  subscribeSharedActiveOrders,
  subscribeSharedComplaints,
  subscribeSharedDarkStoreConfig,
  subscribeSharedDarkStoreSlots,
  subscribeSharedJuteBags,
  subscribeSharedRecentOrders,
  subscribeSharedRiderLiveLocations,
  subscribeSharedRiders,
  subscribeSharedRiderShifts,
  subscribeSharedSalaryWorkers,
  subscribeSharedStoreConfig,
  subscribeSharedWorkerShifts,
} from '../../lib/liveCollections';
import { ConfirmDeleteSheet } from '../Ops/shared';
import BagHoverPopover from './BagHoverPopover';
import { clearBagHover, moveBagHover, setBagHover, subscribeBagHover, getBagHover } from './bagHoverStore';

const FOOTWEAR_KW_RX = /shoe|sneaker|loafer|sandal|crocs|birkenstock|backpack|trolley|hand bag|laptop bag|leather bag|duffle/i;

function orderHasFootwearKw(o) {
  if (!o) return false;
  const check = (val) => {
    if (!val) return false;
    if (typeof val === 'string') return FOOTWEAR_KW_RX.test(val);
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (check(val[i])) return true;
      }
      return false;
    }
    if (typeof val === 'object') {
      for (const k in val) {
        if (!Object.prototype.hasOwnProperty.call(val, k)) continue;
        if (FOOTWEAR_KW_RX.test(k)) return true;
        const v = val[k];
        if (typeof v === 'string' && FOOTWEAR_KW_RX.test(v)) return true;
      }
    }
    return false;
  };
  return check(o.services) || check(o.bags);
}

const BagHoverHost = React.memo(function BagHoverHost({ ordersByIdMap, bagsByOrderIdMap, showRawPhone }) {
  const [hover, setHover] = useState(() => getBagHover());

  useEffect(() => subscribeBagHover(setHover), []);

  useEffect(() => {
    if (!hover) return undefined;
    const clear = () => clearBagHover();
    window.addEventListener('scroll', clear, true);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('blur', clear);
    };
  }, [hover]);

  const popoverData = useMemo(() => {
    if (!hover?.bag) return null;
    const b = hover.bag;
    const oid = String(b?.current_order_id || '').trim();
    const order = oid ? ordersByIdMap.get(oid) || null : null;
    const siblingBags = oid ? bagsByOrderIdMap.get(oid) || [b] : [b];
    return { bag: b, order, siblingBags, x: hover.x, y: hover.y };
  }, [hover, ordersByIdMap, bagsByOrderIdMap]);

  return <BagHoverPopover data={popoverData} showRawPhone={showRawPhone} />;
});
import { evaluateStaleRackBag, classifyOrderDelay, resolveOrderPhase } from '../../lib/delayClassification';

const CustomerDrawer = lazyWithRetry(() => import('../Ops/CustomerDrawer'));
const LiveActivityBoard = lazyWithRetry(() => import('./LiveActivityBoard'));
const LiveTeamMapTab = lazyWithRetry(() => import('../Ops/LiveTeamMapTab'));
const ManagerManualBagOrderModal = lazyWithRetry(() => import('./ManagerManualBagOrderModal'));
const WorkerBreakPolicyModal = lazyWithRetry(() => import('./WorkerBreakPolicyModal'));
import {
  BAG_STAGES,
  bagDisplayCode,
  bagIsInCirculation,
  canonicalServiceDisplay,
  computeBagPriorityMeta,
  computeQrLabelMetrics,
  DEFAULT_QR_PRINT_DIMS,
  DEFAULT_QUEUE_POLICY,
  effectiveOrderStatus,
  expandBagAliasSet,
  generateQrDataUrl,
  generateShortCode,
  isShortCode,
  laneMeta,
  parseBagCode,
  printBagStickers,
  purposeMeta,
  QR_PRINT_MAX_MM,
  QR_PRINT_MIN_MM,
  stageMeta,
  stripBagAliasesFromOrderDoc,
  summarizeDarkStoreFloor,
  WORKFLOW_LANES,
} from '../../lib/darkStore';
import {
  loadProfileQrPrintDims,
  QR_PRINT_PRESETS,
  readCachedQrPrintDims,
  saveProfileQrPrintDims,
  subscribeQrPrintDimsEvent,
} from '../../lib/qrPrintSettings';

const STORE_SECTIONS = [
  { id: 'floor', label: 'Floor Map & Racks', icon: Grid3X3 },
  { id: 'priority', label: 'Live Priority Queue', icon: Star },
  { id: 'orders', label: 'Store Orders (B2C)', icon: Layers },
  { id: 'scan', label: 'Scan / Lookup Bag', icon: QrCode },
  { id: 'bags', label: 'Jute Bags & Stickers', icon: Package },
  { id: 'footwear', label: 'Footwear & Bags (2-Day)', icon: Footprints },
  { id: 'live_board', label: 'Live Activity Board', icon: Columns3 },
  { id: 'live_map', label: 'Live Team Map', icon: MapPin },
  { id: 'ops', label: 'Complaints, Machines & Shifts', icon: WashingMachine },
];

const SHELF_ORDER = ['U', '1', '2', '3', '4'];
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

const storeViewCache = {
  layout: null,
  slots: [],
  bags: [],
};

function istDayBounds(dateStr) {
  const startMs = Date.parse(`${dateStr}T00:00:00.000+05:30`);
  const endMs = Date.parse(`${dateStr}T23:59:59.999+05:30`);
  return {
    startTs: Timestamp.fromMillis(Number.isFinite(startMs) ? startMs : Date.now() - 86400000),
    endTs: Timestamp.fromMillis(Number.isFinite(endMs) ? endMs : Date.now()),
  };
}

function fmtTime(val) {
  if (!val) return '—';
  const d = typeof val?.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtDate(val) {
  if (!val) return '—';
  const d = typeof val?.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
}

const FREE_BAG_CLEAR_PATCH = Object.freeze({
  status: 'unassigned',
  current_order_id: null,
  current_collection: null,
  current_customer_name: null,
  current_customer_phone: null,
  current_service: null,
  service_lane: null,
  bag_stage: null,
  slot_id: null,
  slot_placed_at: null,
  cloth_count: null,
  cloth_count_verified: null,
  verified_cloth_count: null,
  weight_kg: null,
  order_total_pieces: null,
  order_total_kg: null,
  service_breakdown: null,
  order_global_number: null,
  order_number: null,
  globalOrderNumber: null,
  area_zone: null,
  area_lat: null,
  area_lng: null,
  lane_overridden_by_manager: false,
  order_items_summary: '',
  split_note: '',
  assigned_worker_id: null,
  assigned_worker_name: null,
  assigned_worker_role: null,
  assigned_worker_at: null,
  priority_pinned: false,
  priority_pin_note: null,
  delivery_rack_override: false,
  delivery_rack_override_rack: null,
  delivery_rack_override_reason: null,
  bag_notes: [],
  latest_bag_note: null,
  latest_bag_note_at: null,
  latest_bag_note_by: null,
  is_store_pickup: false,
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
});

function bagMatchesCode(bag, rawCode) {
  if (!bag) return false;
  const clean = parseBagCode(rawCode).toUpperCase();
  if (!clean) return false;
  return [
    bag.id,
    bag.short_code,
    bag.pending_short_code,
    ...(Array.isArray(bag.legacy_ids) ? bag.legacy_ids : []),
  ]
    .filter(Boolean)
    .some((x) => String(x).toUpperCase() === clean);
}

const tsToMs = (val) => {
  if (!val) return null;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number' && Number.isFinite(val.seconds)) return val.seconds * 1000;
  if (typeof val?._seconds === 'number' && Number.isFinite(val._seconds)) return val._seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  const p = Date.parse(val);
  return Number.isNaN(p) ? null : p;
};

function computeElapsedWorkedMins(sh, nowMs) {
  if (!sh) return 0;
  const st = String(sh.status || '').toLowerCase();
  const shDay = String(sh.date || '').slice(0, 10);
  if (shDay && shDay < todayIst()) {
    return Math.max(0, Math.round(Number(sh.worked_minutes || sh.prior_worked_minutes || 0)));
  }
  const checkedOut = st === 'checked_out' || (Boolean(sh.check_out_at) && st !== 'between_blocks' && st !== 'reopened');
  if (checkedOut) return Math.max(0, Math.round(Number(sh.worked_minutes || 0)));
  if (st === 'between_blocks' || st === 'reopened') {
    return Math.max(0, Math.round(Number(sh.prior_worked_minutes ?? sh.worked_minutes ?? 0)));
  }
  const prior = Math.max(0, Number(sh.prior_worked_minutes || 0));
  const ciMs = tsToMs(sh.check_in_at);
  if (!ciMs) return Math.round(prior);
  const totalSinceCheckIn = Math.max(0, Math.floor((nowMs - ciMs) / 60000));
  const recordedBreaks = Math.max(0, Number(sh.break_minutes || 0) - Number(sh.prior_break_minutes || 0));
  let ongoingBreak = 0;
  if (sh.break_start_at && !sh.break_end_at) {
    const bsMs = tsToMs(sh.break_start_at);
    if (bsMs) ongoingBreak = Math.max(0, Math.floor((nowMs - bsMs) / 60000));
  }
  return Math.max(0, Math.round(prior + Math.max(0, totalSinceCheckIn - recordedBreaks - ongoingBreak)));
}

function fmtWorkedMins(mins) {
  const m = Math.max(0, Math.round(Number(mins || 0)));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}m` : `${rem}m`;
}

export default function StoreViewHub({
  isAdmin,
  isDeveloper = false,
  isViewer = false,
  user = null,
  permissions = {},
  section: controlledSection,
  onSectionChange,
  selectedRack: controlledRack,
  onRackChange,
  onOpenCreateOrder,
  onOpenOrderEditor,
  pendingOrderTarget = null,
  onPendingOrderHandled = null,
  initialBagSearch = '',
  onBagSearchHandled = null,
  onOpenCameraScanner = null,
}) {
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const [localSection, setLocalSection] = useState('floor');
  const section = controlledSection || localSection;
  const setSection = (val) => {
    const next = typeof val === 'function' ? val(section) : val;
    setLocalSection(next);
    if (onSectionChange) onSectionChange(next);
  };
  const { notify: consoleNotify } = useConsoleNotice();
  const { isLocked: screenLocked } = useScreenLock();
  const { openCustomer, openOrderEditor, openRider } = useOpsNavigation();
  const [actionModal, setActionModal] = useState(null);
  const [overrideTarget, setOverrideTarget] = useState(null);
  const [globalScanText, setGlobalScanText] = useState('');
  const [scanFlash, setScanFlash] = useState(null); // { tone: 'ok'|'warn'|'error', text: string }
  const globalScanRef = useRef(null);

  const canDeleteBags = Boolean(!isViewer && (isAdmin || permissions?.canDelete));
  const canEditStoreConfig = Boolean(!isViewer && (isAdmin || permissions?.canEditDarkStore));
  const canEditFloorLayout = Boolean(!isViewer && (isAdmin || permissions?.canEditFloorLayout));
  const canEditOrdersBags = Boolean(!isViewer && (isAdmin || permissions?.canEditDarkStoreOrders));
  const canManageBagQrs = Boolean(!isViewer && (isAdmin || permissions?.canManageBagQrs || permissions?.canEditDarkStore));
  const canEditEmployeeLogs = Boolean(!isViewer && (isAdmin || permissions?.canEditEmployeeLogs));
  const canEditWorkerPolicies = Boolean(!isViewer && (isAdmin || permissions?.canEditWorkerPolicies));
  const canResetWorkerPins = Boolean(!isViewer && (isAdmin || permissions?.canResetWorkerPins));
  const canViewWorkerPins = Boolean(isAdmin || isDeveloper || permissions?.canManageWorkers || permissions?.canResetWorkerPins);
  const canManageQueuePolicy = Boolean(!isViewer && (isAdmin || permissions?.canManageQueuePolicy));

  // Live Firestore state (mirrors everything from andes_now_store + dark_store_*)
  const [layout, setLayout] = useState(() => storeViewCache.layout);
  const [queuePolicy, setQueuePolicy] = useState(DEFAULT_QUEUE_POLICY);
  const [savingQueuePolicy, setSavingQueuePolicy] = useState(false);
  const [slots, setSlots] = useState(() => storeViewCache.slots);
  const [bags, setBags] = useState(() => storeViewCache.bags);
  const [orders, setOrders] = useState([]);
  const [extraLinkedOrders, setExtraLinkedOrders] = useState({});
  const fetchedLinkedIdsRef = useRef(new Set());
  const [missingLinkedOrderIds, setMissingLinkedOrderIds] = useState(() => new Set());
  const [coreLoaded, setCoreLoaded] = useState(() => ({
    bags: storeViewCache.bags.length > 0,
    orders: false,
    shifts: false,
  }));
  const [rackDeliveryPayModal, setRackDeliveryPayModal] = useState(null); // { bag, order, orderId, orderLabel, colName, dueState, submitting }
  const [complaints, setComplaints] = useState([]);
  const [complaintsLoaded, setComplaintsLoaded] = useState(false);
  const [showAllComplaints, setShowAllComplaints] = useState(false);
  const [machineLogs, setMachineLogs] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [todayShifts, setTodayShifts] = useState([]);
  const [workerActivityLogs, setWorkerActivityLogs] = useState([]);
  const [boardDate, setBoardDate] = useState(() => todayIst());
  const [boardShifts, setBoardShifts] = useState([]);
  const [boardLogs, setBoardLogs] = useState([]);
  const [boardBagHistory, setBoardBagHistory] = useState([]);
  const [boardRiders, setBoardRiders] = useState([]);
  const [boardRiderShifts, setBoardRiderShifts] = useState({});
  const [boardRiderLocations, setBoardRiderLocations] = useState({});
  const [riderDailyOrderCap, setRiderDailyOrderCap] = useState(20);
  const [boardLoading, setBoardLoading] = useState(false);
  const [breakModalWorker, setBreakModalWorker] = useState(null);
  const [historyModalWorker, setHistoryModalWorker] = useState(null);
  const [historyModalRows, setHistoryModalRows] = useState([]);
  const [historyModalLoading, setHistoryModalLoading] = useState(false);
  const [scanOrderExpanded, setScanOrderExpanded] = useState(true);

  const liveOverrideBag = useMemo(
    () =>
      overrideTarget?.bag?.id
        ? bags.find((b) => b.id === overrideTarget.bag.id) || overrideTarget.bag
        : overrideTarget?.bag || null,
    [overrideTarget, bags],
  );

  const patchLocalBags = (patches) => {
    if (!Array.isArray(patches) || patches.length === 0) return;
    const byId = new Map(patches.filter((p) => p?.id && p?.patch).map((p) => [p.id, p.patch]));
    if (byId.size === 0) return;
    setBags((prev) => {
      const seen = new Set();
      const updated = prev.map((b) => {
        const p = byId.get(b.id);
        if (!p) return b;
        seen.add(b.id);
        return { ...b, ...p };
      });
      for (const [id, patch] of byId.entries()) {
        if (!seen.has(id)) updated.push({ id, ...patch });
      }
      return updated;
    });
    setOverrideTarget((cur) => {
      if (!cur?.bag) return cur;
      const p = byId.get(cur.bag.id);
      return p ? { ...cur, bag: { ...cur.bag, ...p } } : cur;
    });
  };

  // Floor map state
  const [localRack, setLocalRack] = useState('A');
  const selectedRack = controlledRack || localRack;
  const setSelectedRack = (val) => {
    const next = typeof val === 'function' ? val(selectedRack) : val;
    setLocalRack(next);
    if (onRackChange) onRackChange(next);
  };
  const [selectedSlotId, setSelectedSlotId] = useState(null);

  // Live Priority Queue sort & filter state
  const [pqSearch, setPqSearch] = useState('');
  const deferredPqSearch = useDeferredValue(pqSearch);
  const [pqSortBy, setPqSortBy] = useState('score'); // score | age | code | slot | customer | lane | stage
  const [pqSortDir, setPqSortDir] = useState('desc'); // desc | asc
  const [pqStatusFilter, setPqStatusFilter] = useState('all'); // all | pinned | delayed | on_time
  const [pqLaneFilter, setPqLaneFilter] = useState('all');

  // Store Orders filter & sort
  const [orderView, setOrderView] = useState('unprocessed'); // unprocessed | ready
  const [orderSearch, setOrderSearch] = useState('');
  const deferredOrderSearch = useDeferredValue(orderSearch);
  const [orderSortBy, setOrderSortBy] = useState('created'); // created | orderNumber | customer | status
  const [orderSortDir, setOrderSortDir] = useState('desc');
  const [maxStaleHours, setMaxStaleHours] = useState(200);
  const [showStaleOnly, setShowStaleOnly] = useState(false);

  // Bag Scanner / Lookup state
  const scanInputRef = useRef(null);
  const [scanInput, setScanInput] = useState('');
  const [lookedUpBagId, setLookedUpBagId] = useState('');
  const [lookedUpOrderFallback, setLookedUpOrderFallback] = useState(null);
  const [showCustomerHover, setShowCustomerHover] = useState(false);
  const [hoverPreview, setHoverPreview] = useState(null);
  const [drawerRow, setDrawerRow] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pinResetModal, setPinResetModal] = useState(null); // { worker, pin }
  const [moveBagModal, setMoveBagModal] = useState(null); // { bag, slot }
  const [pinBagModal, setPinBagModal] = useState(null); // { bag, note }
  const [createBagsModal, setCreateBagsModal] = useState(null); // { count, customCode }
  const [reassignQrModal, setReassignQrModal] = useState(null); // { bag, code }

  // Bag Migration / Sticker Studio state
  const [bagFilter, setBagFilter] = useState('all');
  const [bagSearch, setBagSearch] = useState('');
  const deferredBagSearch = useDeferredValue(bagSearch);
  useEffect(() => {
    const seed = String(initialBagSearch || '').trim();
    if (!seed) return;
    if (section === 'scan') {
      setScanInput(seed);
      setLookedUpBagId(seed);
      setShowCustomerHover(false);
    } else {
      setSection('bags');
      setBagFilter('all');
      setBagSearch(seed);
    }
    onBagSearchHandled?.();
  }, [initialBagSearch, onBagSearchHandled, section]);
  const [bagSortBy, setBagSortBy] = useState('code'); // code | slot | age | customer
  const [bagSortDir, setBagSortDir] = useState('asc');
  const [selectedBagIds, setSelectedBagIds] = useState(() => new Set());
  const [stickerModal, setStickerModal] = useState(null);
  const [previewQr, setPreviewQr] = useState('');
  const bagSearchInputRef = useRef(null);
  const [scanAutoPaste, setScanAutoPaste] = useState(true);
  const [scannedBagRowId, setScannedBagRowId] = useState('');
  const [scanNotice, setScanNotice] = useState(null);
  const [undoToast, setUndoToast] = useState(null);
  const undoToastTimerRef = useRef(null);
  useEffect(() => () => {
    if (undoToastTimerRef.current) window.clearTimeout(undoToastTimerRef.current);
  }, []);
  const [recentBagTimes, setRecentBagTimes] = useState(() => ({}));
  const [replacingOldBag, setReplacingOldBag] = useState(null);
  const [replaceNewCode, setReplaceNewCode] = useState('');

  // Per-profile default QR print dimensions (60x60mm, 1mm margin default)
  const profileUid = user?.uid || auth.currentUser?.uid || null;
  const [printDims, setPrintDims] = useState(() => readCachedQrPrintDims(profileUid));
  const [showDimSettings, setShowDimSettings] = useState(false);
  const [draftW, setDraftW] = useState(() => readCachedQrPrintDims(profileUid).widthMm);
  const [draftH, setDraftH] = useState(() => readCachedQrPrintDims(profileUid).heightMm);
  const [draftM, setDraftM] = useState(() => readCachedQrPrintDims(profileUid).marginMm);
  const [savingDims, setSavingDims] = useState(false);
  const [dimsSavedMsg, setDimsSavedMsg] = useState('');
  const [dimsErr, setDimsErr] = useState('');

  // Revealed worker PINs
  const [revealedPins, setRevealedPins] = useState(() => new Set());
  const [confirmStoreAction, setConfirmStoreAction] = useState(null); // { kind: 'delete_bag' | 'free_bag' | 'bulk_free_stale' | 'reopen_shift' | 'undo_paste', target }
  const [openBagMenuId, setOpenBagMenuId] = useState('');
  const openBagMenuAnchorRef = useRef(null);
  const [areaPickerState, setAreaPickerState] = useState(null);
  const [pinResetSaving, setPinResetSaving] = useState(false);
  const historyReqIdRef = useRef(0);
  const scanFlashTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (scanFlashTimerRef.current) window.clearTimeout(scanFlashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setSelectedBagIds(new Set());
  }, [bagFilter, bagSearch, maxStaleHours, showStaleOnly, section]);

  useEffect(() => {
    if (
      overrideTarget || actionModal || stickerModal || confirmStoreAction ||
      pinResetModal || moveBagModal || pinBagModal || createBagsModal ||
      reassignQrModal || areaPickerState || breakModalWorker || historyModalWorker
    ) {
      clearBagHover();
    }
  }, [
    overrideTarget, actionModal, stickerModal, confirmStoreAction,
    pinResetModal, moveBagModal, pinBagModal, createBagsModal,
    reassignQrModal, areaPickerState, breakModalWorker, historyModalWorker,
  ]);

  useOverlayEscape(Boolean(stickerModal), () => setStickerModal(null));
  useOverlayEscape(Boolean(historyModalWorker), () => setHistoryModalWorker(null));
  useOverlayEscape(Boolean(pinResetModal && !pinResetSaving), () => setPinResetModal(null));
  useOverlayEscape(Boolean(moveBagModal), () => setMoveBagModal(null));
  useOverlayEscape(Boolean(pinBagModal), () => setPinBagModal(null));
  useOverlayEscape(Boolean(createBagsModal), () => setCreateBagsModal(null));
  useOverlayEscape(Boolean(reassignQrModal), () => setReassignQrModal(null));
  useOverlayEscape(Boolean(actionModal), () => setActionModal(null));

  const notify = (msg) => {
    const text = String(msg || '').trim();
    if (!text) return;
    const lower = text.toLowerCase();
    if (/(failed|error|unable|could not|denied|invalid|must be|full \(3\/3\))/.test(lower)) {
      consoleNotify.warn(text);
    } else if (/(moved|pinned|unpinned|updated|re-tagged|generated|activated|reverted|deleted|reset|marked|released|cleared|saved|created)/.test(lower)) {
      consoleNotify.success(text);
    } else {
      consoleNotify.info(text);
    }
  };

  useEffect(() => {
    if (!pendingOrderTarget?.order || !coreLoaded.bags) return;
    const ord = pendingOrderTarget.order;
    const linked =
      bags.find((b) => String(b.current_order_id || '').trim() === String(ord.id || '').trim()) ||
      resolveOrderLinkedBags(ord.id, ord, bags).find((lb) => lb.bagObj)?.bagObj ||
      null;
    setOverrideTarget({ order: ord, bag: linked });
    onPendingOrderHandled?.();
  }, [pendingOrderTarget, coreLoaded.bags, bags, onPendingOrderHandled]);

  // Core listeners: floor layout, slots, bags + top KPI counts (shared ref-counted channels = 0 duplicate reads!)
  useEffect(() => {
    const unsubs = [];
    let tokenRetried = false;

    const onSubErr = (label) => (err) => {
      const code = String(err?.code || '').toLowerCase();
      if (!tokenRetried && (code.includes('permission-denied') || code.includes('unauthenticated')) && auth.currentUser) {
        tokenRetried = true;
        auth.currentUser.getIdToken(true).catch(() => {});
        return;
      }
      console.error(`StoreViewHub ${label} listener failed:`, err);
      notify(formatActionableError(err, label));
    };

    unsubs.push(subscribeSharedDarkStoreConfig('layout', (data) => {
      if (data) {
        storeViewCache.layout = data;
        setLayout(data);
      }
    }, onSubErr('floor layout')));
    unsubs.push(subscribeSharedDarkStoreConfig('queue_policy', (data) => {
      if (data) setQueuePolicy({ ...DEFAULT_QUEUE_POLICY, ...data });
    }, () => {}));
    unsubs.push(subscribeSharedDarkStoreSlots((list) => {
      const safeList = list || [];
      storeViewCache.slots = safeList;
      setSlots(safeList);
    }, onSubErr('slots')));
    unsubs.push(subscribeSharedJuteBags((payload) => {
      const list = payload?.bags || [];
      storeViewCache.bags = list;
      setBags(list);
      setCoreLoaded((prev) => (prev.bags ? prev : { ...prev, bags: true }));
    }, (err) => {
      setCoreLoaded((prev) => (prev.bags ? prev : { ...prev, bags: true }));
      onSubErr('jute bags')(err);
    }));
    unsubs.push(subscribeSharedWorkerShifts(
      todayIst(),
      (list) => {
        setTodayShifts(list || []);
        setCoreLoaded((prev) => (prev.shifts ? prev : { ...prev, shifts: true }));
      },
      (err) => {
        setCoreLoaded((prev) => (prev.shifts ? prev : { ...prev, shifts: true }));
        onSubErr('worker shifts')(err);
      },
    ));
    unsubs.push(subscribeSharedSalaryWorkers((list) => {
      setWorkers(list || []);
    }, () => {}));
    let recentOrdersRef = null;
    let activeOrdersRef = null;
    const commitOrders = () => {
      if (recentOrdersRef === null || activeOrdersRef === null) return;
      const byId = new Map();
      for (const o of recentOrdersRef) {
        if (o?.id) byId.set(o.id, o);
      }
      for (const o of activeOrdersRef) {
        if (o?.id) byId.set(o.id, o);
      }
      setOrders(Array.from(byId.values()));
      setCoreLoaded((prev) => (prev.orders ? prev : { ...prev, orders: true }));
    };
    unsubs.push(subscribeSharedRecentOrders(
      300,
      (res) => {
        recentOrdersRef = res?.orders || [];
        commitOrders();
      },
      (err) => {
        recentOrdersRef = [];
        commitOrders();
        onSubErr('orders')(err);
      },
    ));
    unsubs.push(subscribeSharedActiveOrders(
      (list) => {
        activeOrdersRef = list || [];
        commitOrders();
      },
      () => {
        activeOrdersRef = [];
        commitOrders();
      },
    ));
    unsubs.push(subscribeSharedComplaints(
      (rows) => {
        setComplaints(rows || []);
        setComplaintsLoaded(true);
      },
      (err) => {
        setComplaintsLoaded(true);
        notify(formatActionableError(err, 'complaints'));
      },
    ));
    return () => {
      unsubs.forEach((u) => u());
    };
  }, []);

  // Lazy-attach machine logs & activity logs on Ops or Live Activity Board tab
  useEffect(() => {
    clearBagHover();
    if (section !== 'ops' && section !== 'live_board') return undefined;
    const unsubs = [
      onSnapshot(
        query(collection(db, 'worker_activity_logs'), where('date', '==', todayIst())),
        (s) => {
          const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
          list.sort((a, b) => Number(b.timestampMs || 0) - Number(a.timestampMs || 0));
          setWorkerActivityLogs(list);
        },
        () => {},
      ),
    ];
    if (section === 'ops') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'machine_logs'), orderBy('startedAt', 'desc'), limit(40)),
          (s) => setMachineLogs(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
          () => {},
        ),
      );
    }
    return () => unsubs.forEach((u) => u());
  }, [section]);

  // Date-independent live board feeds (kept warm across boardDate changes!)
  useEffect(() => {
    if (section !== 'live_board') return undefined;
    const unsubRiders = subscribeSharedRiders(
      (payload) => setBoardRiders(payload?.riders || []),
      () => {},
    );
    const unsubRiderLocs = subscribeSharedRiderLiveLocations(
      (rows) => {
        const m = {};
        (rows || []).forEach((d) => { m[d.id] = d; });
        setBoardRiderLocations(m);
      },
      () => {},
    );
    const unsubStoreCfg = subscribeSharedStoreConfig(
      (cfg) => setRiderDailyOrderCap(cfg?.riderDailyOrderCap || 20),
      () => {},
    );
    return () => {
      unsubRiders();
      unsubRiderLocs();
      unsubStoreCfg();
    };
  }, [section]);

  // Date-scoped live board data (rider shifts, bag history, optional past day snapshot)
  useEffect(() => {
    if (section !== 'live_board') return undefined;
    let alive = true;
    const viewingToday = boardDate === todayIst();
    const { startTs, endTs } = istDayBounds(boardDate);
    setBoardLoading(true);
    const unsubRiderShifts = subscribeSharedRiderShifts(
      boardDate,
      (byRider) => { if (alive) setBoardRiderShifts(byRider || {}); },
      () => {},
    );

    let unsubBagHist = () => {};
    if (viewingToday) {
      unsubBagHist = onSnapshot(
        query(
          collection(db, 'bag_assignment_history'),
          where('timestamp', '>=', startTs),
          where('timestamp', '<=', endTs),
          orderBy('timestamp', 'desc'),
          limit(250),
        ),
        (snap) => {
          if (snap.metadata?.fromCache && snap.empty && navigator.onLine !== false) return;
          if (alive) {
            setBoardBagHistory(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
            setBoardLoading(false);
          }
        },
        () => { if (alive) setBoardLoading(false); },
      );
    } else {
      Promise.all([
        getDocs(query(collection(db, 'worker_shifts'), where('date', '==', boardDate))),
        getDocs(query(collection(db, 'worker_activity_logs'), where('date', '==', boardDate))),
        getDocs(
          query(
            collection(db, 'bag_assignment_history'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(250),
          ),
        ).catch(() => ({ docs: [] })),
      ])
        .then(([sSnap, lSnap, hSnap]) => {
          if (!alive) return;
          setBoardShifts(sSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
          const logs = lSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          logs.sort((a, b) => Number(b.timestampMs || 0) - Number(a.timestampMs || 0));
          setBoardLogs(logs);
          setBoardBagHistory((hSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
        })
        .catch(() => {})
        .finally(() => { if (alive) setBoardLoading(false); });
    }

    return () => {
      alive = false;
      unsubRiderShifts();
      unsubBagHist();
    };
  }, [section, boardDate]);

  useEffect(() => {
    let alive = true;
    const cached = readCachedQrPrintDims(profileUid);
    setPrintDims(cached);
    setDraftW(cached.widthMm);
    setDraftH(cached.heightMm);
    setDraftM(cached.marginMm);

    loadProfileQrPrintDims(profileUid).then((loaded) => {
      if (!alive) return;
      setPrintDims(loaded);
      setDraftW(loaded.widthMm);
      setDraftH(loaded.heightMm);
      setDraftM(loaded.marginMm);
    });

    const unsub = subscribeQrPrintDimsEvent(profileUid, (nextDims) => {
      setPrintDims(nextDims);
      setDraftW(nextDims.widthMm);
      setDraftH(nextDims.heightMm);
      setDraftM(nextDims.marginMm);
    });

    return () => {
      alive = false;
      unsub();
    };
  }, [profileUid]);

  useEffect(() => {
    let alive = true;
    const first = stickerModal?.[0];
    if (!first) { setPreviewQr(''); return undefined; }
    const code = first.pending_short_code || first.short_code || first.id;
    generateQrDataUrl(code, 360).then((url) => { if (alive) setPreviewQr(url); });
    return () => { alive = false; };
  }, [stickerModal]);

  const handleSaveDefaultDims = async (nextRaw) => {
    setDimsErr('');
    setDimsSavedMsg('');
    setSavingDims(true);
    try {
      const saved = await saveProfileQrPrintDims(
        nextRaw || { widthMm: draftW, heightMm: draftH, marginMm: draftM },
        profileUid,
      );
      setPrintDims(saved);
      setDraftW(saved.widthMm);
      setDraftH(saved.heightMm);
      setDraftM(saved.marginMm);
      setDimsSavedMsg(`Saved ${saved.widthMm} × ${saved.heightMm} mm for your profile.`);
      notify(`Saved default print size: ${saved.widthMm} × ${saved.heightMm} mm`);
    } catch (err) {
      setDimsErr(formatActionableError(err, 'Save print dimensions'));
    } finally {
      setSavingDims(false);
    }
  };

  const isCrateRack = (r) =>
    Boolean(r && (r.kind === 'crate' || r.purpose === 'unassigned_crate' || r.code === 'CR1' || r.code === 'CR2'));
  const racks = useMemo(() => {
    const base = layout?.racks || [];
    const codes = new Set(base.map((r) => r.code));
    const defaultCrates = [
      { id: 'CR1', code: 'CR1', name: 'Crate 1 · Unassigned Bags', kind: 'crate', purpose: 'unassigned_crate', upperPurpose: 'unassigned_crate', x: 27, y: 81.5, w: 12.5, h: 10, shelves: ['1'], sections: [1], defaultCapacity: 25, excluded: false },
      { id: 'CR2', code: 'CR2', name: 'Crate 2 · Unassigned Bags', kind: 'crate', purpose: 'unassigned_crate', upperPurpose: 'unassigned_crate', x: 40.5, y: 81.5, w: 12.5, h: 10, shelves: ['1'], sections: [1], defaultCapacity: 25, excluded: false },
    ];
    return [...base, ...defaultCrates.filter((c) => !codes.has(c.code))];
  }, [layout?.racks]);
  const landmarks = layout?.landmarks || [];

  const bagsBySlot = useMemo(() => {
    const m = new Map();
    for (const b of bags) {
      if (b?.retired_legacy_bag) continue;
      const slot = String(b?.slot_id || b?.rack_slot || b?.conflict_slot_id || '').trim().toUpperCase();
      if (!slot) continue;
      const isCrate = slot === 'CR1' || slot === 'CR2';
      if (!isCrate && !bagIsInCirculation(b) && !b?.conflict_flag) continue;
      if (!m.has(slot)) m.set(slot, []);
      m.get(slot).push(b);
    }
    return m;
  }, [bags]);

  const conflictBags = useMemo(
    () => bags.filter((b) => !b?.retired_legacy_bag && Boolean(b?.conflict_flag)),
    [bags],
  );

  const slotsByRack = useMemo(() => {
    const m = new Map();
    for (const s of slots) {
      if (s?.archivedLegacy) continue;
      if (!m.has(s.rackCode)) m.set(s.rackCode, []);
      m.get(s.rackCode).push(s);
    }
    return m;
  }, [slots]);

  const floorRackChartData = useMemo(() => {
    if (section !== 'floor') {
      return { rackBars: [], rackEmpty: true, rackOption: {}, laneData: [], laneTotal: 0, laneEmpty: true };
    }
    const rackBars = racks
      .filter((r) => !r.excluded)
      .map((r) => {
        const rSlots = slotsByRack.get(r.code) || [];
        const isCrate = r && (r.kind === 'crate' || r.purpose === 'unassigned_crate' || r.code === 'CR1' || r.code === 'CR2');
        const crateSlot = isCrate ? slots.find((s) => s.slotId === r.code) : null;
        const cap = isCrate
          ? (crateSlot?.excluded ? 0 : Number(crateSlot?.capacity ?? r.defaultCapacity ?? 25))
          : rSlots.reduce((sum, sl) => sum + (sl.excluded ? 0 : Number(sl.capacity ?? 1)), 0);
        const used = isCrate
          ? (bagsBySlot.get(r.code) || []).length
          : rSlots.reduce((sum, sl) => sum + (bagsBySlot.get(sl.slotId)?.length || 0), 0);
        return { code: r.code, used, free: Math.max(0, cap - used) };
      });
    const knownLaneIds = new Set(WORKFLOW_LANES.map((wl) => wl.id));
    const laneCounts = {};
    let otherLaneCount = 0;
    for (const b of bags) {
      if (b?.retired_legacy_bag || !bagIsInCirculation(b)) continue;
      const l = String(b.service_lane || 'wash_fold');
      if (knownLaneIds.has(l)) laneCounts[l] = (laneCounts[l] || 0) + 1;
      else otherLaneCount += 1;
    }
    const laneColors = { wash_fold: '#2563eb', wash_iron: '#4f46e5', iron_only: '#0284c7', dry_clean: '#d97706', shoes: '#ea580c' };
    const laneData = WORKFLOW_LANES.map((wl) => ({
      id: wl.id,
      name: wl.label,
      value: laneCounts[wl.id] || 0,
      color: laneColors[wl.id] || wl.color,
    })).filter((x) => x.value > 0);
    if (otherLaneCount > 0) {
      laneData.push({ id: 'other', name: 'Other', value: otherLaneCount, color: '#64748b' });
    }
    const laneTotal = laneData.reduce((s, x) => s + x.value, 0);
    return {
      rackEmpty: !rackBars.length,
      laneEmpty: !laneData.length,
      laneData,
      laneTotal,
      rackOption: {
        grid: { left: 10, right: 14, top: 12, bottom: 26, containLabel: true },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { bottom: 0, itemWidth: 9, itemHeight: 8 },
        xAxis: { type: 'category', data: rackBars.map((r) => r.code) },
        yAxis: { type: 'value', minInterval: 1 },
        series: [
          { name: 'Used', type: 'bar', stack: 'cap', barMaxWidth: 20, data: rackBars.map((r) => r.used), itemStyle: { color: '#2589f5' } },
          { name: 'Free', type: 'bar', stack: 'cap', barMaxWidth: 20, data: rackBars.map((r) => r.free), itemStyle: { color: 'rgba(148,163,184,0.28)', borderRadius: [3, 3, 0, 0] } },
        ],
      },
    };
  }, [section, racks, slots, slotsByRack, bagsBySlot, bags]);

  const archivedSlotSet = useMemo(
    () => new Set(slots.filter((s) => s?.archivedLegacy).map((s) => s.slotId)),
    [slots],
  );
  const archivedCount = archivedSlotSet.size;
  const archivedBagsToRelocate = useMemo(() => {
    const out = [];
    const seen = new Set();
    for (const s of slots) {
      if (!s?.archivedLegacy) continue;
      for (const bid of s.bagIds || []) {
        const b = bags.find((x) => x.id === bid);
        seen.add(bid);
        out.push({ bagId: bid, slotId: s.slotId, bag: b || { id: bid, slot_id: s.slotId } });
      }
    }
    for (const b of bags) {
      if (b.slot_id && archivedSlotSet.has(b.slot_id) && !seen.has(b.id)) {
        out.push({ bagId: b.id, slotId: b.slot_id, bag: b });
      }
    }
    return out;
  }, [slots, bags, archivedSlotSet]);

  const areaClaimMap = useMemo(() => {
    const map = new Map();
    if (!areaPickerState) return map;
    for (const r of racks) {
      if (areaPickerState.mode === 'rack' && r.code === areaPickerState.rackCode) continue;
      for (const a of r.areas || []) {
        const k = normalizeAreaKey(a);
        if (k && !map.has(k)) map.set(k, `Rack ${r.code}`);
      }
      for (const [sh, ov] of Object.entries(r.shelfOverrides || {})) {
        if (areaPickerState.mode === 'shelf' && r.code === areaPickerState.rackCode && sh === areaPickerState.shelf) continue;
        for (const a of ov?.areas || []) {
          const k = normalizeAreaKey(a);
          if (k && !map.has(k)) map.set(k, `Rack ${r.code} Shelf ${sh}`);
        }
      }
    }
    return map;
  }, [racks, areaPickerState]);

  const saveRackAreas = async (rackCode, nextAreas, { applyAllShelves = false } = {}) => {
    if (!canEditFloorLayout) return;
    try {
      const updatedRacks = racks.map((r) => {
        if (r.code !== rackCode) return r;
        const nextOv = { ...(r.shelfOverrides || {}) };
        if (applyAllShelves) {
          for (const sh of Object.keys(nextOv)) {
            if (nextOv[sh]?.areas) nextOv[sh] = { ...nextOv[sh], areas: [] };
          }
        }
        return { ...r, areas: nextAreas, shelfOverrides: nextOv };
      });
      await setDoc(doc(db, 'dark_store_config', 'layout'), { racks: updatedRacks, updatedAt: serverTimestamp() }, { merge: true });
      const rackObj = racks.find((r) => r.code === rackCode);
      const shelfOv = rackObj?.shelfOverrides || {};
      const targetSlots = slots.filter((s) => !s?.archivedLegacy && s.rackCode === rackCode && s.shelf !== 'U');
      const batch = writeBatch(db);
      for (const s of targetSlots) {
        const hasCustom = Array.isArray(shelfOv?.[s.shelf]?.areas) && shelfOv[s.shelf].areas.length > 0;
        if (applyAllShelves || !hasCustom) {
          batch.set(doc(db, 'dark_store_slots', s.slotId), { areas: nextAreas, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      await batch.commit();
      notify(`Updated Rack ${rackCode} areas (${nextAreas.length})`);
    } catch (err) {
      const msg = formatActionableError(err, 'Save rack areas');
      notify(msg);
      throw new Error(msg);
    }
  };

  const saveShelfAreas = async (rackCode, shelf, nextAreas) => {
    if (!canEditFloorLayout) return;
    try {
      const updatedRacks = racks.map((r) => {
        if (r.code !== rackCode) return r;
        const ov = { ...(r.shelfOverrides || {}) };
        ov[shelf] = { ...(ov[shelf] || {}), areas: nextAreas };
        return { ...r, shelfOverrides: ov };
      });
      await setDoc(doc(db, 'dark_store_config', 'layout'), { racks: updatedRacks, updatedAt: serverTimestamp() }, { merge: true });
      const shelfSlots = (slotsByRack.get(rackCode) || []).filter((s) => s.shelf === shelf);
      const batch = writeBatch(db);
      for (const s of shelfSlots) {
        batch.set(doc(db, 'dark_store_slots', s.slotId), { areas: nextAreas, updatedAt: serverTimestamp() }, { merge: true });
      }
      await batch.commit();
      notify(`Updated Rack ${rackCode} Shelf ${shelf} areas`);
    } catch (err) {
      const msg = formatActionableError(err, 'Save shelf areas');
      notify(msg);
      throw new Error(msg);
    }
  };

  const saveSlotAreas = async (slotId, nextAreas) => {
    if (!canEditFloorLayout || !slotId) return;
    try {
      await setDoc(doc(db, 'dark_store_slots', slotId), { areas: nextAreas, updatedAt: serverTimestamp() }, { merge: true });
      notify(`Updated Rack ${slotId} areas (${nextAreas.length})`);
    } catch (err) {
      const msg = formatActionableError(err, 'Save rack areas');
      notify(msg);
      throw new Error(msg);
    }
  };

  const existingCodes = useMemo(() => {
    const set = new Set();
    for (const b of bags) {
      set.add(String(b.id || '').toUpperCase());
      if (b.short_code) set.add(String(b.short_code).toUpperCase());
      if (b.pending_short_code) set.add(String(b.pending_short_code).toUpperCase());
    }
    return set;
  }, [bags]);

  // Same active B2C store orders split as All Orders (includes active 'order placed' orders)
  const inFlightOrders = useMemo(() => {
    const done = new Set(['delivered', 'delivered_at_next_door', 'delivered at next door', 'completed', 'cancelled', 'canceled', 'archived', 'refunded', 'abandoned']);
    return orders.filter((o) => {
      if (!o || o.deleted === true || o.isDeleted === true || isTestOrderLike(o)) return false;
      const st = effectiveOrderStatus(o);
      return Boolean(st) && !done.has(st);
    });
  }, [orders]);

  const { unprocessedOrders, readyOrders } = useMemo(() => {
    const unproc = [];
    const ready = [];
    for (let i = 0; i < inFlightOrders.length; i += 1) {
      const o = inFlightOrders[i];
      const pm = getOrderPartialMeta(o);
      if (classifyPipelineStage({ ...o, status: effectiveOrderStatus(o) }) === 'ready' || pm.isPartReady || o.partialDeliveryReady === true) {
        ready.push(o);
      } else {
        unproc.push(o);
      }
    }
    return { unprocessedOrders: unproc, readyOrders: ready };
  }, [inFlightOrders]);

  const footwearOrders = useMemo(() => {
    const shoeBagOrderIds = new Set();
    for (const b of bags) {
      if (!bagIsInCirculation(b)) continue;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      const lane = String(b?.service_lane || '').toLowerCase().trim();
      const svc = String(b?.current_service || '').toLowerCase().trim();
      const slot = String(b?.slot_id || b?.rack_slot || '').trim().toUpperCase();
      if (
        lane === 'shoes' ||
        svc.includes('shoe') ||
        svc.includes('footwear') ||
        /^[A-Z]U\d+$/.test(slot)
      ) {
        shoeBagOrderIds.add(oid);
      }
    }
    return orders.filter((o) => {
      if (!o || o.deleted === true || o.isDeleted === true || isTestOrderLike(o)) return false;
      if (resolveOrderPhase(o) === 'terminal') return false;
      const st = effectiveOrderStatus(o);
      if (['delivered', 'delivered_at_next_door', 'delivered at next door', 'completed', 'cancelled', 'canceled', 'archived', 'refunded', 'abandoned'].includes(st)) return false;
      if (shoeBagOrderIds.has(o.id)) return true;
      if (o.hasShoes || o.shoeStage || (o.shoePairs && o.shoePairs > 0)) return true;
      return orderHasFootwearKw(o);
    });
  }, [orders, bags]);

  const lookedUpBag = useMemo(() => {
    if (!lookedUpBagId) return null;
    const clean = parseBagCode(lookedUpBagId).toUpperCase();
    return bags.find((b) => {
      if (String(b.id || '').toUpperCase() === clean) return true;
      if (String(b.short_code || '').toUpperCase() === clean) return true;
      if (String(b.pending_short_code || '').toUpperCase() === clean) return true;
      return (b.legacy_ids || []).some((x) => String(x).toUpperCase() === clean);
    }) || null;
  }, [bags, lookedUpBagId]);

  const lookedUpOrder = useMemo(() => {
    if (!lookedUpBag?.current_order_id) return null;
    return orders.find((o) => o.id === lookedUpBag.current_order_id) || lookedUpOrderFallback || null;
  }, [lookedUpBag, orders, lookedUpOrderFallback]);

  const lookedUpOrderContents = useMemo(
    () => parseOrderContents(lookedUpOrder),
    [lookedUpOrder],
  );
  const lookedUpLinkedBags = useMemo(
    () => resolveOrderLinkedBags(lookedUpBag?.current_order_id, lookedUpOrder, bags),
    [lookedUpBag?.current_order_id, lookedUpOrder, bags],
  );
  const orderBagCounts = useMemo(() => {
    const m = new Map();
    for (const b of bags) {
      const oid = String(b?.current_order_id || '').trim();
      if (oid && bagIsInCirculation(b)) m.set(oid, (m.get(oid) || 0) + 1);
    }
    return m;
  }, [bags]);
  const ordersByIdMap = useMemo(() => {
    const m = new Map();
    for (const [id, o] of Object.entries(extraLinkedOrders || {})) {
      if (o) m.set(String(id).trim(), o);
    }
    for (const o of orders || []) {
      if (o?.id) m.set(String(o.id).trim(), o);
    }
    return m;
  }, [orders, extraLinkedOrders]);

  // Fetch any active bag's current_order_id missing from the latest 300 orders so cancelled orders are never missed
  useEffect(() => {
    const missing = [];
    for (const b of bags || []) {
      if (!bagIsInCirculation(b)) continue;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid || ordersByIdMap.has(oid) || fetchedLinkedIdsRef.current.has(oid)) continue;
      fetchedLinkedIdsRef.current.add(oid);
      missing.push(oid);
    }
    if (missing.length === 0) return;
    let alive = true;
    const chunks = [];
    for (let i = 0; i < missing.length; i += 30) {
      chunks.push(missing.slice(i, i + 30));
    }
    (async () => {
      const additions = {};
      const missingNow = [];
      for (const chunk of chunks) {
        if (!alive) return;
        const pairs = await Promise.all(
          chunk.map(async (oid) => {
            const snap = await getDoc(doc(db, 'cartdetails', oid)).catch(() => null);
            if (snap?.exists()) return [oid, { id: snap.id, _collection: 'cartdetails', ...(snap.data() || {}) }];
            const hSnap = await getDoc(doc(db, 'hostels_orders', oid)).catch(() => null);
            if (hSnap?.exists()) return [oid, { id: hSnap.id, _collection: 'hostels_orders', ...(hSnap.data() || {}) }];
            return [oid, null];
          }),
        );
        for (const p of pairs) {
          if (!p) continue;
          if (p[1]) additions[p[0]] = p[1];
          else missingNow.push(p[0]);
        }
      }
      if (!alive) return;
      if (Object.keys(additions).length > 0) {
        setExtraLinkedOrders((prev) => ({ ...prev, ...additions }));
      }
      if (missingNow.length > 0) {
        setMissingLinkedOrderIds((prev) => {
          const next = new Set(prev);
          for (const id of missingNow) next.add(id);
          return next;
        });
      }
    })();
    return () => { alive = false; };
  }, [bags, ordersByIdMap]);

  const orphanBagsInStore = useMemo(() => {
    return (bags || []).filter((b) => {
      if (!bagIsInCirculation(b)) return false;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) return false;
      const ord = ordersByIdMap.get(oid);
      if (ord) return ord.deleted === true || ord.isDeleted === true;
      return missingLinkedOrderIds.has(oid);
    });
  }, [bags, ordersByIdMap, missingLinkedOrderIds]);

  const floorSummary = useMemo(() => summarizeDarkStoreFloor(bags, slots), [bags, slots]);

  const cancelledBagsInStore = useMemo(() => {
    return (bags || []).filter((b) => {
      if (!bagIsInCirculation(b)) return false;
      if (b?.order_cancelled === true) return true;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) return false;
      const ord = ordersByIdMap.get(oid);
      if (!ord) return false;
      return ord.deleted === true || /cancel/i.test(String(ord.status || ord.zoneStatus || ''));
    });
  }, [bags, ordersByIdMap]);
  const bagsByOrderIdMap = useMemo(() => {
    const m = new Map();
    for (const b of bags || []) {
      if (!bagIsInCirculation(b)) continue;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      if (!m.has(oid)) m.set(oid, []);
      m.get(oid).push(b);
    }
    return m;
  }, [bags]);
  const bindBagHover = (b) => {
    if (!b) return {};
    return {
      onMouseEnter: (e) => {
        if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return;
        setBagHover(b, null, e.clientX, e.clientY);
      },
      onMouseMove: (e) => {
        if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return;
        moveBagHover(e.clientX, e.clientY);
      },
      onMouseLeave: clearBagHover,
      onMouseDown: clearBagHover,
    };
  };
  const bagOrderTag = (b) => {
    const oid = String(b?.current_order_id || '').trim();
    const mapped = oid ? ordersByIdMap.get(oid) : null;
    const liveNum = mapped?.globalOrderNumber ?? mapped?.orderNumber ?? mapped?.order_number;
    if (liveNum != null && String(liveNum).trim() !== '' && String(liveNum).trim() !== '0') {
      return `#${String(liveNum).trim()}`;
    }
    const direct = b?.order_number ?? b?.order_global_number ?? b?.globalOrderNumber;
    return direct != null && String(direct).trim() !== '' && String(direct).trim() !== '0'
      ? `#${String(direct).trim()}`
      : '';
  };

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    const oid = String(lookedUpBag?.current_order_id || '').trim();
    if (!oid || ordersByIdMap.has(oid)) {
      setLookedUpOrderFallback(null);
      return undefined;
    }
    const primaryCol = lookedUpBag?.current_collection === 'hostels_orders' ? 'hostels_orders' : 'cartdetails';
    const altCol = primaryCol === 'cartdetails' ? 'hostels_orders' : 'cartdetails';
    getDoc(doc(db, primaryCol, oid))
      .then((snap) => (snap.exists() ? snap : getDoc(doc(db, altCol, oid))))
      .then((snap) => {
        if (!active) return;
        setLookedUpOrderFallback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
      })
      .catch(() => {
        if (active) setLookedUpOrderFallback(null);
      });
    return () => { active = false; };
  }, [lookedUpBag?.current_order_id, lookedUpBag?.current_collection, ordersByIdMap]);

  const triggerGlobalQrLookup = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const parsed = parseBagCode(clean).toUpperCase();
    const activeMatched = bags.find((b) => !b.retired_legacy_bag && bagMatchesCode(b, parsed));
    const matched = activeMatched || bags.find((b) => bagMatchesCode(b, parsed));
    if (matched) {
      const isConflict = Boolean(matched.conflict_flag);
      const tone = isConflict ? 'warn' : 'ok';
      playScanChime(tone);
      setScanFlash({
        tone,
        text: isConflict
          ? `Conflict bag ${bagDisplayCode(matched)} — review slot ${matched.slot_id || 'unassigned'}`
          : `Found ${bagDisplayCode(matched)}${matched.slot_id ? ` · ${matched.slot_id}` : ''}${matched.current_customer_name ? ` · ${matched.current_customer_name}` : ''}`,
      });
      setLookedUpBagId(bagDisplayCode(matched));
      setSection('scan');
    } else {
      playScanChime('error');
      setScanFlash({ tone: 'error', text: `No bag found matching "${parsed || clean}"` });
      setLookedUpBagId(parsed || clean);
      setSection('scan');
    }
    setGlobalScanText('');
    if (scanFlashTimerRef.current) window.clearTimeout(scanFlashTimerRef.current);
    scanFlashTimerRef.current = window.setTimeout(() => setScanFlash(null), 3200);
  };

  const scannerStateRef = useRef({});
  useEffect(() => {
    scannerStateRef.current = {
      triggerGlobalQrLookup,
      section,
      hasModal: Boolean(
        pinResetModal || moveBagModal || pinBagModal || createBagsModal ||
        overrideTarget || drawerRow || stickerModal || actionModal ||
        confirmStoreAction || reassignQrModal || areaPickerState ||
        breakModalWorker || historyModalWorker || showDimSettings
      ),
    };
  });

  // Global "/" focus + rapid <60ms/char USB/BT HID scanner burst detection across Floor/Bags/Priority/Footwear
  useEffect(() => {
    if (screenLocked || section === 'live_board' || section === 'live_map' || section === 'ops') return undefined;
    let burstBuf = '';
    let lastTs = 0;
    let burstFastCount = 0;
    const onGlobalKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const st = scannerStateRef.current;
      if (st.hasModal) return;
      const tag = String(document.activeElement?.tagName || '').toLowerCase();
      if (e.key === '/' && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        e.preventDefault();
        globalScanRef.current?.focus();
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const now = Date.now();
      const delta = now - lastTs;
      lastTs = now;
      if (delta > 160) {
        burstBuf = '';
        burstFastCount = 0;
      } else if (delta > 0 && delta < 60) {
        burstFastCount += 1;
      }
      if (e.key === 'Enter' && burstBuf.trim().length >= 3 && (burstFastCount >= 2 || st.section === 'scan')) {
        e.preventDefault();
        const code = burstBuf.trim();
        burstBuf = '';
        burstFastCount = 0;
        st.triggerGlobalQrLookup(code);
        return;
      }
      if (e.key.length === 1) {
        burstBuf += e.key;
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [screenLocked, section]);

  useEffect(() => {
    if (section !== 'scan') return undefined;
    const t = setTimeout(() => scanInputRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [section]);

  const submitScanLookup = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return;
    setLookedUpBagId(val);
    setScanInput('');
    setShowCustomerHover(false);
    setTimeout(() => scanInputRef.current?.focus(), 30);
  };

  const handleHoverCustomer = async () => {
    setShowCustomerHover(true);
    const uid = String(lookedUpOrder?.userId || lookedUpBag?.user_id || '').trim();
    if (!uid || hoverPreview?.uid === uid) return;
    setHoverPreview({ uid, loading: true, profile: null, wallet: null });
    try {
      const [profile, wallet] = await Promise.all([
        fetchUserProfile(uid).catch(() => null),
        fetchCustomerWalletSummary(uid).catch(() => null),
      ]);
      setHoverPreview({ uid, loading: false, profile, wallet });
    } catch {
      setHoverPreview({ uid, loading: false, profile: null, wallet: null });
    }
  };

  const openBagCustomerDrawer = () => {
    if (!lookedUpBag && !lookedUpOrder) return;
    const ord = lookedUpOrder || null;
    const addr = String(
      ord?.address || ord?.location?.userEnteredAddress || ord?.location?.address || lookedUpBag?.area_zone || ''
    ).trim();
    const cust = {
      userId: String(ord?.userId || ord?.uid || lookedUpBag?.user_id || '').trim(),
      name: String(ord?.userName || ord?.customerName || lookedUpBag?.current_customer_name || 'Customer').trim(),
      phone: String(ord?.userMobile || ord?.customerNumber || ord?.phoneNumber || lookedUpBag?.current_customer_phone || '').trim(),
      address: addr,
      orderId: ord?.id || lookedUpBag?.current_order_id || '',
      order: ord,
    };
    setShowCustomerHover(false);
    openCustomer(cust);
  };

  // Actions
  const moveBagToSlot = async (bag, targetSlotId, { skipConfirm = false } = {}) => {
    const cleanTarget = String(targetSlotId || '').trim().toUpperCase();
    if (!cleanTarget) return;
    if (slots.length > 0 && !slots.some((s) => s.slotId === cleanTarget)) {
      consoleNotify.warn(`Rack "${cleanTarget}" does not exist on the floor map.`);
      return;
    }
    const isCrate = cleanTarget === 'CR1' || cleanTarget === 'CR2';
    const occCount = (bagsBySlot.get(cleanTarget) || []).filter((x) => x.id !== bag.id).length;
    if (!isCrate && occCount >= 3) {
      consoleNotify.warn(`Rack ${cleanTarget} is full (3/3 max). Please pick another slot.`);
      return;
    }
    if (!isCrate && occCount >= 1 && !skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Share Rack ${cleanTarget}?`,
        description: `Rack ${cleanTarget} already holds ${occCount} bag${occCount === 1 ? '' : 's'} (standard is 1 per slot, max 3 for small bags or tight racks). Keep ${bagDisplayCode(bag)} here too (${occCount + 1}/3)?`,
        confirmLabel: `Keep Here (${occCount + 1}/3)`,
        tone: 'warn',
        onConfirm: () => moveBagToSlot(bag, cleanTarget, { skipConfirm: true }),
      });
      return;
    }
    try {
      await runTransaction(db, async (tx) => {
        const bagRef = doc(db, 'jute_bags', bag.id);
        const bagSnap = await tx.get(bagRef);
        const liveSlotId = bagSnap.exists() ? (bagSnap.data()?.slot_id || '') : (bag.slot_id || '');
        const newSlotRef = doc(db, 'dark_store_slots', cleanTarget);
        const newSlotSnap = await tx.get(newSlotRef);
        const oldSlotRef = liveSlotId && liveSlotId !== cleanTarget ? doc(db, 'dark_store_slots', liveSlotId) : null;
        const oldSlotSnap = oldSlotRef ? await tx.get(oldSlotRef) : null;

        tx.set(bagRef, { slot_id: cleanTarget, slot_placed_at: serverTimestamp(), updated_at: serverTimestamp() }, { merge: true });
        if (oldSlotSnap && oldSlotSnap.exists()) {
          const nextOldIds = (oldSlotSnap.data()?.bagIds || []).filter((x) => x !== bag.id);
          tx.set(oldSlotRef, { bagIds: nextOldIds, usedUnits: nextOldIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
        const existingNewIds = newSlotSnap.exists() ? (newSlotSnap.data()?.bagIds || []) : [];
        const nextIds = Array.from(new Set([...existingNewIds, bag.id]));
        tx.set(newSlotRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      });
      notify(`Moved ${bagDisplayCode(bag)} -> ${cleanTarget}`);
    } catch (err) {
      notify(formatActionableError(err, `Move ${bagDisplayCode(bag)}`));
    }
  };

  const savePinnedBag = async (bag, pinned, note = '') => {
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        priority_pinned: pinned,
        priority_pin_note: pinned ? String(note || '').trim() : '',
        priority_pinned_at: pinned ? serverTimestamp() : null,
        priority_pinned_by: pinned ? (auth.currentUser?.email || 'manager') : null,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(pinned ? `Pinned ${bagDisplayCode(bag)} to top` : `Unpinned ${bagDisplayCode(bag)}`);
    } catch (err) {
      notify(formatActionableError(err, 'Update pin'));
    }
  };

  const togglePinBag = async (bag, pinned) => {
    if (pinned) {
      setPinBagModal({
        bag,
        note: bag.priority_pin_note || 'Heavy load — process first',
      });
      return;
    }
    setActionModal({
      kind: 'confirm',
      title: `Unpin Bag ${bagDisplayCode(bag)}?`,
      description: `Remove ${bagDisplayCode(bag)} from the pinned top of the Priority Queue?`,
      confirmLabel: 'Unpin Bag',
      tone: 'blue',
      onConfirm: () => savePinnedBag(bag, false, ''),
    });
  };

  const overrideBagStage = async (bag, newStage, { skipConfirm = false } = {}) => {
    if (!skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Change Stage for ${bagDisplayCode(bag)}?`,
        description: `Change bag ${bagDisplayCode(bag)} stage to "${stageMeta(newStage).label}"? This clears any active worker assignment on this bag.`,
        confirmLabel: 'Change Stage',
        tone: 'warn',
        onConfirm: () => overrideBagStage(bag, newStage, { skipConfirm: true }),
      });
      return;
    }
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        bag_stage: newStage,
        assigned_worker_id: null,
        assigned_worker_name: null,
        assigned_worker_role: null,
        assigned_worker_at: null,
        updated_at: serverTimestamp(),
        last_scanned_by: auth.currentUser?.email || 'manager',
        last_scanned_at: serverTimestamp(),
      }, { merge: true });
      notify(`Updated ${bagDisplayCode(bag)} -> ${stageMeta(newStage).label}`);
    } catch (err) {
      notify(formatActionableError(err, 'Update bag stage'));
    }
  };

  const overrideBagLane = async (bag, newLane, { skipConfirm = false } = {}) => {
    if (!skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Re-tag Lane for ${bagDisplayCode(bag)}?`,
        description: `Re-tag bag ${bagDisplayCode(bag)} service lane to "${laneMeta(newLane).label}"?`,
        confirmLabel: 'Re-tag Lane',
        tone: 'blue',
        onConfirm: () => overrideBagLane(bag, newLane, { skipConfirm: true }),
      });
      return;
    }
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        service_lane: newLane,
        current_service: canonicalServiceDisplay(newLane),
        lane_overridden_by_manager: true,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(`Re-tagged ${bagDisplayCode(bag)} -> ${laneMeta(newLane).label}`);
    } catch (err) {
      notify(formatActionableError(err, 'Update lane'));
    }
  };

  const generateBagQr = async (bag, { skipConfirm = false } = {}) => {
    if (!skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Generate 4-Char QR for ${bagDisplayCode(bag)}?`,
        description: `Generate a new 4-char QR code for bag ${bagDisplayCode(bag)}? It will appear as Pending Paste until confirmed.`,
        confirmLabel: 'Generate QR',
        tone: 'blue',
        onConfirm: () => generateBagQr(bag, { skipConfirm: true }),
      });
      return;
    }
    try {
      const code = generateShortCode(existingCodes);
      await setDoc(doc(db, 'jute_bags', bag.id), {
        pending_short_code: code,
        qr_version: 2,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(`Generated 4-char QR ${code} for ${bag.id}`);
    } catch (err) {
      notify(formatActionableError(err, 'Generate QR'));
    }
  };

  useEffect(() => {
    if (section !== 'bags') return;
    const id = window.setTimeout(() => bagSearchInputRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [section]);

  const confirmPasted = async (bag, { skipConfirm = false } = {}) => {
    const code = bag.pending_short_code || bag.short_code;
    if (!code) return;
    if (!skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Confirm QR "${code}" Pasted?`,
        description: `Mark QR "${code}" as physically pasted on bag "${bag.id}"? This activates ${code} as the primary QR.`,
        confirmLabel: 'Mark Pasted',
        tone: 'blue',
        onConfirm: () => confirmPasted(bag, { skipConfirm: true }),
      });
      return;
    }
    const legacyIds = Array.from(new Set([...(bag.legacy_ids || []), bag.id]));
    const actorEmail = auth.currentUser?.email || 'manager';
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        short_code: code,
        pending_short_code: null,
        legacy_ids: legacyIds,
        pasted_confirmed_at: serverTimestamp(),
        pasted_confirmed_by: actorEmail,
        qr_version: 2,
        updated_at: serverTimestamp(),
      }, { merge: true });
      await addDoc(collection(db, 'bag_assignment_history'), {
        event: 'qr_pasted',
        action: 'qr_pasted',
        bag_id: bag.id,
        bag_code: code,
        order_id: bag.current_order_id || null,
        by: actorEmail,
        actor_id: actorEmail,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      setRecentBagTimes((prev) => ({ ...prev, [bag.id]: Date.now() }));
      setScannedBagRowId(bag.id);
      if (skipConfirm) {
        if (undoToastTimerRef.current) window.clearTimeout(undoToastTimerRef.current);
        const timerId = window.setTimeout(() => setUndoToast(null), 3500);
        undoToastTimerRef.current = timerId;
        setUndoToast({ bag, prevCode: code, timerId });
      }
      notify(`Activated ${code} as primary QR`);
    } catch (err) {
      notify(formatActionableError(err, 'Activate QR'));
    }
  };

  const undoConfirmPasted = async (bag, prevCode) => {
    if (!bag || !prevCode) return;
    const actorEmail = auth.currentUser?.email || 'manager';
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        pending_short_code: prevCode,
        pasted_confirmed_at: null,
        pasted_confirmed_by: null,
        updated_at: serverTimestamp(),
      }, { merge: true });
      await addDoc(collection(db, 'bag_assignment_history'), {
        event: 'qr_paste_undone',
        action: 'qr_paste_undone',
        bag_id: bag.id,
        bag_code: prevCode,
        by: actorEmail,
        actor_id: actorEmail,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      if (undoToastTimerRef.current) {
        window.clearTimeout(undoToastTimerRef.current);
        undoToastTimerRef.current = null;
      }
      setUndoToast(null);
      setScanNotice({ type: 'amber', text: `Undid paste for ${prevCode}` });
      notify(`Reverted paste confirmation on ${prevCode}`);
    } catch (err) {
      notify(formatActionableError(err, 'Undo paste'));
    }
  };

  const addNewBag = () => {
    setCreateBagsModal({ count: '1', customCode: '' });
  };

  const logBagStaffActivity = (action, details, metadata = null) => {
    logManagerActivity(db, auth, { action, details, metadata });
  };

  const detachBagsFromLinkedOrders = async (freedBags) => {
    const aliasSetsByOrder = new Map();
    const allAliases = new Set();
    for (const b of freedBags || []) {
      const bagAliases = [];
      for (const cand of [b?.id, b?.short_code, b?.pending_short_code, ...(Array.isArray(b?.legacy_ids) ? b.legacy_ids : [])]) {
        const norm = String(cand || '').trim();
        if (norm) {
          bagAliases.push(norm);
          allAliases.add(norm);
        }
      }
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      const hintCol = String(b?.current_collection || 'cartdetails').trim() || 'cartdetails';
      const key = `${hintCol}::${oid}`;
      if (!aliasSetsByOrder.has(key)) {
        aliasSetsByOrder.set(key, { oid, hintCol, aliases: new Set() });
      }
      const bucket = aliasSetsByOrder.get(key);
      for (const norm of bagAliases) bucket.aliases.add(norm);
    }
    if (allAliases.size === 0) return;

    const pendingPatches = [];
    const touchedPaths = new Set();
    const collectPatch = (colName, oid, od, aliases) => {
      const docKey = `${colName}::${oid}`;
      if (touchedPaths.has(docKey)) return;
      const { changed, patch } = stripBagAliasesFromOrderDoc(od, aliases);
      if (!changed) return;
      touchedPaths.add(docKey);
      pendingPatches.push({ colName, oid, patch });
    };

    for (const { oid, hintCol, aliases } of aliasSetsByOrder.values()) {
      const cols = Array.from(new Set([hintCol, 'cartdetails', 'hostels_orders']));
      for (const colName of cols) {
        const oSnap = await getDoc(doc(db, colName, oid)).catch(() => null);
        if (oSnap && oSnap.exists()) {
          collectPatch(colName, oid, oSnap.data() || {}, Array.from(aliases));
          break;
        }
      }
    }

    // Sweep orphan order refs only when needed (trimmed query cost)
    const aliasArr = Array.from(allAliases);
    const sweepAliases = Array.from(new Set(
      (freedBags || []).flatMap((b) => [b?.id, b?.short_code]).filter(Boolean).map((x) => String(x).trim()),
    )).slice(0, 2);
    for (const colName of ['cartdetails', 'hostels_orders']) {
      for (const a of sweepAliases) {
        const qs = await getDocs(query(collection(db, colName), where('juteBagIds', 'array-contains', a), limit(10))).catch(() => null);
        if (qs) {
          qs.docs.forEach((d) => collectPatch(colName, d.id, d.data() || {}, aliasArr));
        }
      }
      if (aliasSetsByOrder.size === 0) {
        const recentSnap = await getDocs(query(collection(db, colName), orderBy('updatedAt', 'desc'), limit(40))).catch(() => null);
        if (recentSnap) {
          recentSnap.docs.forEach((d) => collectPatch(colName, d.id, d.data() || {}, aliasArr));
        }
      }
    }

    for (let i = 0; i < pendingPatches.length; i += 200) {
      const batch = writeBatch(db);
      for (const { colName, oid, patch } of pendingPatches.slice(i, i + 200)) {
        batch.set(doc(db, colName, oid), { ...patch, updatedAt: serverTimestamp() }, { merge: true });
      }
      await batch.commit();
    }
  };

  const handleMarkOrderDelivered = async (bag, { skipConfirm = false, paymentChoice = null, prefetchedOrder = null } = {}) => {
    if (!canEditOrdersBags || !bag?.id) return;
    const orderId = String(bag.current_order_id || bag.conflict_order_id || '').trim();
    const orderLabel = bag.order_global_number || bag.order_number || bag.conflict_order_number || orderId;
    const bagCode = bagDisplayCode(bag);
    if (!skipConfirm && !paymentChoice) {
      // Check payment due BEFORE showing a blind confirmation dialog!
      let orderDoc = prefetchedOrder || (orderId ? (ordersByIdMap?.get(orderId) || null) : null);
      let resolvedCol = String(bag.current_collection || 'cartdetails').trim() || 'cartdetails';
      if (orderId && !orderDoc) {
        const cols = Array.from(new Set([resolvedCol, 'cartdetails', 'hostels_orders']));
        for (const colName of cols) {
          const oSnap = await getDoc(doc(db, colName, orderId)).catch(() => null);
          if (oSnap && oSnap.exists()) {
            orderDoc = { id: oSnap.id, ...oSnap.data() };
            resolvedCol = colName;
            break;
          }
        }
      }
      if (orderId && orderDoc) {
        const dueState = getManualDeliveryDueState(orderDoc);
        if (dueState.requiresPaymentPrompt) {
          setRackDeliveryPayModal({
            bag,
            order: orderDoc,
            orderId,
            orderLabel: `#${orderLabel}`,
            colName: resolvedCol,
            dueState,
            submitting: false,
          });
          return;
        }
      }
      setActionModal({
        kind: 'confirm',
        title: orderId ? `Mark Order #${orderLabel} Delivered?` : `Release Bag ${bagCode}?`,
        description: orderId
          ? `Mark Order #${orderLabel} as DELIVERED and release bag ${bagCode}? All bags linked to this order will reset to Unassigned and prompt to be placed in Crate 1 (CR1) or Crate 2 (CR2).`
          : `Release bag ${bagCode} as Unassigned (Marked Delivered) and prompt for Crate 1 (CR1) or Crate 2 (CR2)?`,
        confirmLabel: 'Mark Delivered & Release',
        tone: 'blue',
        onConfirm: () => handleMarkOrderDelivered(bag, { skipConfirm: true, prefetchedOrder: orderDoc }),
      });
      return;
    }
    const actorEmail = auth.currentUser?.email || auth.currentUser?.displayName || 'manager';
    const actorName = auth.currentUser?.displayName || actorEmail;
    const actorUid = auth.currentUser?.uid || '';
    const actorRole = isDeveloper ? 'developer' : isAdmin ? 'admin' : 'manager';
    try {
      if (paymentChoice) {
        setRackDeliveryPayModal((prev) => (prev ? { ...prev, submitting: true } : prev));
      }
      const linkedOrderBags = orderId
        ? bags.filter(
            (b) =>
              b?.id === bag.id
              || String(b?.current_order_id || '').trim() === orderId
              || String(b?.conflict_order_id || '').trim() === orderId,
          )
        : [bag];
      const allAliases = Array.from(
        new Set(
          linkedOrderBags
            .flatMap((b) => [b.id, b.short_code, b.pending_short_code])
            .filter(Boolean)
            .map((x) => String(x).trim()),
        ),
      );
      const batch = writeBatch(db);
      if (orderId) {
        const hintCol = String(bag.current_collection || 'cartdetails').trim() || 'cartdetails';
        const cols = Array.from(new Set([hintCol, 'cartdetails', 'hostels_orders']));
        for (const colName of cols) {
          const oSnap = await getDoc(doc(db, colName, orderId)).catch(() => null);
          if (oSnap && oSnap.exists()) {
            const od = oSnap.data() || {};
            const aliasSet = new Set(allAliases.map((x) => x.toUpperCase()));
            const nextBags = Array.isArray(od.bags)
              ? od.bags.filter((entry) => !aliasSet.has(String(entry?.bagId || entry?.bag_id || '').trim().toUpperCase()))
              : [];
            const payPatch = computeManualDeliveryPaymentPatch(
              od,
              paymentChoice || {},
              { email: actorEmail, name: actorName, uid: actorUid, role: actorRole },
              { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
            );
            batch.set(
              doc(db, colName, orderId),
              {
                status: 'delivered',
                zoneStatus: 'delivered',
                deliveredAt: serverTimestamp(),
                deliveredMarkedAt: serverTimestamp(),
                deliveryCompletedAt: serverTimestamp(),
                deliveredReason: 'manual_rack_inspection',
                juteBagsDelivered: true,
                juteBagsDeliveredAt: serverTimestamp(),
                deliveredJuteBagIds: linkedOrderBags.length > 0 ? arrayUnion(...linkedOrderBags.map((b) => b.id)) : arrayUnion(bag.id),
                juteBagIds: allAliases.length > 0 ? arrayRemove(...allAliases) : arrayRemove(bag.id),
                deliveryJuteBagIds: allAliases.length > 0 ? arrayRemove(...allAliases) : arrayRemove(bag.id),
                readyBagIds: allAliases.length > 0 ? arrayRemove(...allAliases) : arrayRemove(bag.id),
                receivedJuteBagIds: allAliases.length > 0 ? arrayRemove(...allAliases) : arrayRemove(bag.id),
                bags: nextBags,
                conflictFlag: false,
                conflictStatus: 'resolved',
                updatedAt: serverTimestamp(),
                ...payPatch,
              },
              { merge: true },
            );
            break;
          }
        }
      }
      const bagClearBase = {
        ...FREE_BAG_CLEAR_PATCH,
        conflict_status: 'resolved',
        awaiting_crate_return: true,
        last_delivered_order_id: orderId || null,
        last_delivered_order_number: orderLabel ? String(orderLabel) : null,
      };
      const slotRemovals = new Map();
      const localPatches = [];
      for (const b of linkedOrderBags) {
        batch.set(
          doc(db, 'jute_bags', b.id),
          {
            ...bagClearBase,
            last_delivered_at: serverTimestamp(),
            updated_at: serverTimestamp(),
          },
          { merge: true },
        );
        localPatches.push({
          id: b.id,
          patch: { ...bagClearBase, last_delivered_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        });
        if (b.slot_id) {
          if (!slotRemovals.has(b.slot_id)) slotRemovals.set(b.slot_id, new Set());
          for (const al of expandBagAliasSet([b.id, b.short_code, b.pending_short_code])) {
            slotRemovals.get(b.slot_id).add(al);
          }
        }
      }
      await batch.commit();
      for (const [sid, remSet] of slotRemovals.entries()) {
        await runTransaction(db, async (tx) => {
          const sRef = doc(db, 'dark_store_slots', sid);
          const sSnap = await tx.get(sRef);
          if (!sSnap.exists()) return;
          const nextIds = (sSnap.data()?.bagIds || []).filter((x) => !remSet.has(String(x || '').trim()));
          tx.set(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }).catch(() => {});
      }
      patchLocalBags(localPatches);
      setOverrideTarget((prev) => {
        if (!prev || prev.bag?.id === bag.id) {
          return { bag: { ...bag, ...bagClearBase, last_delivered_at: new Date().toISOString() } };
        }
        return prev;
      });
      await addDoc(collection(db, 'bag_assignment_history'), {
        action: 'marked_delivered_from_rack',
        event: 'marked_delivered_from_rack',
        bag_id: bag.id,
        bag_code: bagCode,
        released_bag_ids: linkedOrderBags.map((b) => b.id),
        previous_order_id: orderId || null,
        order_number: orderLabel ? String(orderLabel) : null,
        previous_slot_id: bag.slot_id || null,
        by: actorEmail,
        actor_id: actorEmail,
        actor_name: actorName,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      logBagStaffActivity(
        'dark_store_order_marked_delivered',
        `Marked Order #${orderLabel || '—'} delivered from rack inspection & freed ${linkedOrderBags.length} bag(s) (${bagCode}) — awaiting CR1/CR2 crate return`,
      );
      notify(`Order #${orderLabel || '—'} marked delivered · Put ${bagCode} in Crate 1 (CR1) or Crate 2 (CR2)`);
    } catch (err) {
      notify(formatActionableError(err, 'Mark order delivered'));
    }
  };

  const handleMarkBagConflict = async (bag, explicitReason, { skipConfirm = false } = {}) => {
    if (!canEditOrdersBags || !bag?.id) return;
    const bagCode = bagDisplayCode(bag);
    const orderId = String(bag.current_order_id || '').trim();
    const orderLabel = bag.order_global_number || bag.order_number || orderId;
    if (!skipConfirm) {
      setActionModal({
        kind: 'prompt',
        title: `Mark Bag ${bagCode} as CONFLICT`,
        description: `${orderId ? `Order #${orderLabel}. ` : ''}Enter the conflict reason. This will highlight the bag in magenta across all 4 apps until resolved or reassigned.`,
        inputLabel: 'Conflict Reason',
        inputValue: typeof explicitReason === 'string' && explicitReason.trim() ? explicitReason.trim() : 'Not physically on rack',
        placeholder: 'e.g. Not physically on rack',
        confirmLabel: 'Mark as Conflict',
        tone: 'danger',
        onConfirm: (val) => handleMarkBagConflict(bag, String(val || '').trim() || 'Not physically on rack', { skipConfirm: true }),
      });
      return;
    }
    const reason = String(explicitReason || '').trim() || 'Not physically on rack';
    const actor = auth.currentUser?.email || auth.currentUser?.displayName || 'manager';
    const actorUid = auth.currentUser?.uid || '';
    try {
      const bagPatch = {
        conflict_flag: true,
        conflict_status: 'open',
        conflict_reason: reason,
        conflict_slot_id: bag.slot_id || null,
        conflict_order_id: orderId || null,
        conflict_order_number: orderLabel ? String(orderLabel) : null,
        conflict_customer_name: bag.current_customer_name || null,
        conflict_marked_by: actor,
        conflict_marked_by_uid: actorUid,
        conflict_marked_role: 'manager',
      };
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'jute_bags', bag.id),
        { ...bagPatch, conflict_marked_at: serverTimestamp(), updated_at: serverTimestamp() },
        { merge: true },
      );
      if (orderId) {
        const hintCol = String(bag.current_collection || 'cartdetails').trim() || 'cartdetails';
        const cols = Array.from(new Set([hintCol, 'cartdetails', 'hostels_orders']));
        for (const colName of cols) {
          const oSnap = await getDoc(doc(db, colName, orderId)).catch(() => null);
          if (oSnap && oSnap.exists()) {
            batch.set(
              doc(db, colName, orderId),
              {
                conflictFlag: true,
                conflictStatus: 'open',
                conflictReason: reason,
                conflictBagIds: arrayUnion(bag.id),
                conflictSlotId: bag.slot_id || null,
                conflictMarkedAt: serverTimestamp(),
                conflictMarkedBy: actor,
                conflictMarkedByUid: actorUid,
                updatedAt: serverTimestamp(),
              },
              { merge: true },
            );
            break;
          }
        }
      }
      await batch.commit();
      patchLocalBags([
        { id: bag.id, patch: { ...bagPatch, conflict_marked_at: new Date().toISOString(), updated_at: new Date().toISOString() } },
      ]);
      await addDoc(collection(db, 'bag_assignment_history'), {
        action: 'conflict_marked',
        event: 'conflict_marked',
        bag_id: bag.id,
        bag_code: bagCode,
        order_id: orderId || null,
        slot_id: bag.slot_id || null,
        reason,
        by: actor,
        actor_id: actor,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      logBagStaffActivity(
        'dark_store_bag_conflict_marked',
        `Marked bag ${bagCode}${orderId ? ` (Order #${orderLabel})` : ''} as CONFLICT: ${reason}`,
      );
      notify(`Marked bag ${bagCode} as CONFLICT`);
    } catch (err) {
      notify(err?.message || 'Failed to mark conflict');
    }
  };

  const handleClearBagConflict = async (bag, { skipConfirm = false } = {}) => {
    if (!canEditOrdersBags || !bag?.id) return;
    const bagCode = bagDisplayCode(bag);
    if (!skipConfirm) {
      setActionModal({
        kind: 'confirm',
        title: `Clear Conflict on Bag ${bagCode}?`,
        description: `Mark the conflict on Bag ${bagCode} as resolved without changing the order's delivery status?`,
        confirmLabel: 'Clear Conflict',
        tone: 'blue',
        onConfirm: () => handleClearBagConflict(bag, { skipConfirm: true }),
      });
      return;
    }
    const actor = auth.currentUser?.email || auth.currentUser?.displayName || 'manager';
    const actorUid = auth.currentUser?.uid || '';
    const orderId = String(bag.current_order_id || bag.conflict_order_id || '').trim();
    try {
      const bagPatch = {
        conflict_flag: false,
        conflict_status: 'resolved',
        conflict_reason: null,
        conflict_resolved_by: actor,
        conflict_resolved_by_uid: actorUid,
      };
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'jute_bags', bag.id),
        { ...bagPatch, conflict_resolved_at: serverTimestamp(), updated_at: serverTimestamp() },
        { merge: true },
      );
      if (orderId) {
        const hintCol = String(bag.current_collection || 'cartdetails').trim() || 'cartdetails';
        const cols = Array.from(new Set([hintCol, 'cartdetails', 'hostels_orders']));
        for (const colName of cols) {
          const oSnap = await getDoc(doc(db, colName, orderId)).catch(() => null);
          if (oSnap && oSnap.exists()) {
            const od = oSnap.data() || {};
            const remainingConflicts = (Array.isArray(od.conflictBagIds) ? od.conflictBagIds : []).filter((x) => x !== bag.id);
            const allResolved = remainingConflicts.length === 0;
            batch.set(
              doc(db, colName, orderId),
              {
                ...(allResolved ? { conflictFlag: false, conflictStatus: 'resolved', conflictResolved: true } : {}),
                conflictResolvedAt: serverTimestamp(),
                conflictResolvedBy: actor,
                conflictResolvedByUid: actorUid,
                conflictBagIds: arrayRemove(bag.id),
                updatedAt: serverTimestamp(),
              },
              { merge: true },
            );
            break;
          }
        }
      }
      await batch.commit();
      patchLocalBags([
        { id: bag.id, patch: { ...bagPatch, conflict_resolved_at: new Date().toISOString(), updated_at: new Date().toISOString() } },
      ]);
      await addDoc(collection(db, 'bag_assignment_history'), {
        action: 'conflict_cleared',
        event: 'conflict_cleared',
        bag_id: bag.id,
        bag_code: bagCode,
        order_id: orderId || null,
        by: actor,
        actor_id: actor,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      logBagStaffActivity('dark_store_bag_conflict_cleared', `Cleared conflict on bag ${bagCode}`);
      notify(`Cleared conflict on bag ${bagCode}`);
    } catch (err) {
      notify(err?.message || 'Failed to clear conflict');
    }
  };

  const handleUnassignBag = async (bag) => {
    if (!canEditOrdersBags || !bag?.id) return;
    const actorEmail = auth.currentUser?.email || 'manager';
    try {
      const baseClearPatch = { ...FREE_BAG_CLEAR_PATCH };
      await setDoc(doc(db, 'jute_bags', bag.id), { ...baseClearPatch, updated_at: serverTimestamp() }, { merge: true });
      const slotCandidates = Array.from(new Set([bag.slot_id, bag.conflict_slot_id].filter(Boolean)));
      const aliasSet = expandBagAliasSet([bag.id, bag.short_code, bag.pending_short_code]);
      for (const sid of slotCandidates) {
        await runTransaction(db, async (tx) => {
          const sRef = doc(db, 'dark_store_slots', sid);
          const sSnap = await tx.get(sRef);
          if (!sSnap.exists()) return;
          const nextIds = (sSnap.data()?.bagIds || []).filter((x) => !aliasSet.has(String(x || '').trim()));
          tx.set(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }).catch(() => {});
      }
      await detachBagsFromLinkedOrders([bag]);
      patchLocalBags([{ id: bag.id, patch: { ...baseClearPatch, updated_at: new Date().toISOString() } }]);
      await addDoc(collection(db, 'bag_assignment_history'), {
        action: 'manual_unassign',
        event: 'manual_unassign',
        bag_id: bag.id,
        bag_code: bagDisplayCode(bag),
        previous_order_id: bag.current_order_id || null,
        by: actorEmail,
        actor_id: actorEmail,
        portal: 'manager',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      logBagStaffActivity(
        'dark_store_bag_unassigned',
        `Force-freed bag ${bagDisplayCode(bag)}${bag.current_order_id ? ` (was Order ${bag.current_order_id})` : ''}`,
      );
      setRecentBagTimes((prev) => ({ ...prev, [bag.id]: Date.now() }));
      notify(`Freed bag ${bagDisplayCode(bag)} — place in Crate 1 (CR1) or Crate 2 (CR2)`);
    } catch (err) {
      notify(err?.message || 'Failed to free bag');
    }
  };

  const handleReassignShortCode = async (bag, rawCode) => {
    if (!canManageBagQrs || !bag?.id) return false;
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!isShortCode(clean)) {
      notify('Use 4 characters from 2-9 and A-Z (excluding 0, O, 1, I, L).');
      return false;
    }
    const duplicate = bags.find(
      (other) =>
        other.id !== bag.id &&
        [other.id, other.short_code, other.pending_short_code]
          .filter(Boolean)
          .some((c) => String(c).toUpperCase() === clean),
    );
    if (duplicate) {
      notify(`Code ${clean} is already used by bag ${duplicate.id}.`);
      return false;
    }
    const legacyIds = Array.from(new Set([...(bag.legacy_ids || []), bag.id]));
    try {
      await setDoc(
        doc(db, 'jute_bags', bag.id),
        {
          pending_short_code: clean,
          legacy_ids: legacyIds,
          pasted_confirmed_at: null,
          pasted_confirmed_by: null,
          qr_version: 2,
          updated_at: serverTimestamp(),
        },
        { merge: true },
      );
      setRecentBagTimes((prev) => ({ ...prev, [bag.id]: Date.now() }));
      setScannedBagRowId(bag.id);
      logBagStaffActivity('dark_store_bag_qr_reassigned', `Reassigned 4-char QR ${clean} to bag ${bag.id}`);
      notify(`Reassigned QR ${clean} to ${bag.id} (confirm paste when ready)`);
      return true;
    } catch (err) {
      notify(err?.message || 'Failed to reassign QR');
      return false;
    }
  };

  const executeCreateBags = async (countRaw, printDirect = false, customCodeRaw = '') => {
    if (!canManageBagQrs) return;
    const customTrim = String(customCodeRaw || '').trim();
    const codes = [];
    if (customTrim) {
      const cleanCustom = parseBagCode(customTrim).toUpperCase();
      if (!cleanCustom || cleanCustom.includes('/')) {
        notify('Enter a valid Bag ID without slashes.');
        return;
      }
      const dup = bags.find((b) =>
        [b.id, b.short_code, b.pending_short_code]
          .filter(Boolean)
          .some((c) => String(c).toUpperCase() === cleanCustom),
      );
      if (dup) {
        notify(`Bag ${cleanCustom} already exists.`);
        return;
      }
      codes.push(cleanCustom);
    } else {
      const count = Math.max(1, Math.min(50, Number(countRaw) || 1));
      const tmp = new Set(existingCodes);
      for (let i = 0; i < count; i += 1) {
        const code = generateShortCode(tmp);
        tmp.add(code);
        codes.push(code);
      }
    }
    const batch = writeBatch(db);
    const created = [];
    const ts = Date.now();
    for (const code of codes) {
      const isShort = isShortCode(code);
      const obj = {
        id: code,
        bag_id: code,
        ...(isShort ? { short_code: code, pending_short_code: code, qr_version: 2 } : { qr_version: 1 }),
        legacy_ids: [],
        status: 'unassigned',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };
      batch.set(doc(db, 'jute_bags', code), obj, { merge: true });
      created.push(obj);
    }
    try {
      await batch.commit();
      setCreateBagsModal(null);
      setRecentBagTimes((prev) => {
        const next = { ...prev };
        created.forEach((b, idx) => { next[b.id] = ts + idx; });
        return next;
      });
      if (created[0]) setScannedBagRowId(created[0].id);
      logBagStaffActivity('dark_store_bags_created', `Created ${created.length} bag${created.length === 1 ? '' : 's'}: ${codes.slice(0, 6).join(', ')}${codes.length > 6 ? '…' : ''}`);
      notify(`Created ${created.length} new bag${created.length === 1 ? '' : 's'}`);
      if (printDirect) {
        await printBagStickers(
          created.map((b) => ({ code: b.pending_short_code || b.short_code || b.id })),
          printDims,
        ).catch((err) => notify(err?.message || 'Created bag, but print popup was blocked'));
      } else {
        setStickerModal(created);
      }
    } catch (err) {
      notify(err?.message || 'Failed to create bags');
    }
  };

  const quickCreateAndPrintOne = () => executeCreateBags(1, true);

  const replaceOldBagWithNewCode = async (oldBag, rawNewCode) => {
    if (!canManageBagQrs || !oldBag?.id) return null;
    const newCode = parseBagCode(rawNewCode).toUpperCase();
    if (!newCode || newCode === String(oldBag.id).toUpperCase()) {
      notify('Enter a different valid new bag QR code.');
      return null;
    }
    const targetBag = bags.find(
      (b) => !b.retired_legacy_bag && b.id !== oldBag.id && bagMatchesCode(b, newCode),
    );
    if (
      targetBag &&
      bagIsInCirculation(targetBag) &&
      targetBag.current_order_id &&
      targetBag.current_order_id !== oldBag.current_order_id
    ) {
      notify(`Bag ${newCode} is currently active on Order #${targetBag.current_order_id}. Choose a Free bag or free it first.`);
      return null;
    }
    const actorEmail = auth.currentUser?.email || 'manager';
    try {
      const batch = writeBatch(db);
      if (targetBag) {
        const targetId = targetBag.id;
        const mergedLegacy = Array.from(
          new Set([...(targetBag.legacy_ids || []), ...(oldBag.legacy_ids || []), oldBag.id]),
        );
        batch.set(
          doc(db, 'jute_bags', targetId),
          {
            status: oldBag.status || 'unassigned',
            bag_stage: oldBag.bag_stage || null,
            service_lane: oldBag.service_lane || targetBag.service_lane || null,
            slot_id: oldBag.slot_id || null,
            slot_placed_at: oldBag.slot_id ? (oldBag.slot_placed_at || serverTimestamp()) : null,
            current_order_id: oldBag.current_order_id || null,
            current_collection: oldBag.current_collection || null,
            current_customer_name: oldBag.current_customer_name || null,
            current_customer_phone: oldBag.current_customer_phone || null,
            current_service: oldBag.current_service || null,
            order_global_number: oldBag.order_global_number || null,
            cloth_count: oldBag.cloth_count ?? null,
            cloth_count_verified: oldBag.cloth_count_verified ?? null,
            verified_cloth_count: oldBag.verified_cloth_count ?? null,
            weight_kg: oldBag.weight_kg ?? null,
            order_total_pieces: oldBag.order_total_pieces ?? null,
            order_total_kg: oldBag.order_total_kg ?? null,
            service_breakdown: oldBag.service_breakdown || null,
            bag_notes: Array.isArray(oldBag.bag_notes) ? oldBag.bag_notes : [],
            latest_bag_note: oldBag.latest_bag_note || null,
            latest_bag_note_at: oldBag.latest_bag_note_at || null,
            latest_bag_note_by: oldBag.latest_bag_note_by || null,
            order_items_summary: oldBag.order_items_summary || '',
            area_zone: oldBag.area_zone || null,
            priority_pinned: Boolean(oldBag.priority_pinned),
            priority_pin_note: oldBag.priority_pin_note || '',
            assigned_worker_id: oldBag.assigned_worker_id || null,
            assigned_worker_name: oldBag.assigned_worker_name || null,
            assigned_worker_role: oldBag.assigned_worker_role || null,
            assigned_worker_at: oldBag.assigned_worker_at || null,
            short_code: newCode,
            pending_short_code: null,
            replaced_bag_id: oldBag.id,
            legacy_ids: mergedLegacy,
            pasted_confirmed_at: serverTimestamp(),
            pasted_confirmed_by: actorEmail,
            qr_version: 2,
            updated_at: serverTimestamp(),
          },
          { merge: true },
        );
        batch.set(
          doc(db, 'jute_bags', oldBag.id),
          {
            retired_legacy_bag: true,
            replaced_by_bag_id: targetId,
            migrated_to_code: targetId,
            status: 'unassigned',
            bag_stage: null,
            slot_id: null,
            slot_placed_at: null,
            current_order_id: null,
            current_collection: null,
            current_customer_name: null,
            current_service: null,
            priority_pinned: false,
            priority_pin_note: '',
            assigned_worker_id: null,
            assigned_worker_name: null,
            assigned_worker_role: null,
            assigned_worker_at: null,
            updated_at: serverTimestamp(),
          },
          { merge: true },
        );
        if (targetBag.slot_id && targetBag.slot_id !== oldBag.slot_id) {
          const prevSlot = String(targetBag.slot_id).trim().toUpperCase();
          const pSl = slots.find((s) => String(s.slotId || '').toUpperCase() === prevSlot);
          const prevIds = (pSl?.bagIds || []).filter(
            (id) => id !== targetId && id !== oldBag.id && !(targetBag.legacy_ids || []).includes(id),
          );
          batch.set(
            doc(db, 'dark_store_slots', prevSlot),
            {
              slotId: prevSlot,
              bagIds: prevIds,
              usedUnits: prevIds.length,
              ...(prevSlot === 'CR1' || prevSlot === 'CR2' ? { isCrate: true, capacity: 25 } : {}),
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
        }
        if (oldBag.slot_id) {
          const oldSlot = String(oldBag.slot_id).trim().toUpperCase();
          const sl = slots.find((s) => String(s.slotId || '').toUpperCase() === oldSlot);
          const nextIds = Array.from(
            new Set([...(sl?.bagIds || []).filter((id) => id !== oldBag.id), targetId]),
          );
          batch.set(
            doc(db, 'dark_store_slots', oldSlot),
            {
              slotId: oldSlot,
              bagIds: nextIds,
              usedUnits: nextIds.length,
              ...(oldSlot === 'CR1' || oldSlot === 'CR2' ? { isCrate: true, capacity: 25 } : {}),
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
        }
        if (oldBag.current_order_id) {
          const oid = String(oldBag.current_order_id).trim();
          const cols = Array.from(new Set([oldBag.current_collection || 'cartdetails', 'cartdetails', 'hostels_orders']));
          for (const colName of cols) {
            const oSnap = await getDoc(doc(db, colName, oid));
            if (oSnap.exists()) {
              const od = oSnap.data() || {};
              const repArr = (arr) =>
                Array.isArray(arr) ? Array.from(new Set(arr.map((x) => (x === oldBag.id ? targetId : x)))) : undefined;
              const prevBags = Array.isArray(od.bags) ? od.bags : [];
              let foundInBags = false;
              const nextBags = prevBags.map((entry) => {
                if (entry && (entry.bagId === oldBag.id || entry.bag_id === oldBag.id)) {
                  foundInBags = true;
                  return { ...entry, bagId: targetId };
                }
                return entry;
              });
              if (!foundInBags) {
                nextBags.push({ bagId: targetId, service: oldBag.current_service || 'Wash & Fold' });
              }
              const orderPatch = {
                bags: nextBags,
                bagFlow: 'per-order-v2',
                juteBagIds: repArr(od.juteBagIds) || nextBags.map((x) => x.bagId),
                updatedAt: serverTimestamp(),
              };
              if (Array.isArray(od.readyBagIds)) orderPatch.readyBagIds = repArr(od.readyBagIds);
              if (Array.isArray(od.deliveryJuteBagIds)) orderPatch.deliveryJuteBagIds = repArr(od.deliveryJuteBagIds);
              batch.set(doc(db, colName, oid), orderPatch, { merge: true });
              break;
            }
          }
        }
      } else {
        const legacyIds = Array.from(new Set([...(oldBag.legacy_ids || []), oldBag.id]));
        batch.set(
          doc(db, 'jute_bags', oldBag.id),
          {
            short_code: newCode,
            pending_short_code: null,
            legacy_ids: legacyIds,
            pasted_confirmed_at: serverTimestamp(),
            pasted_confirmed_by: actorEmail,
            qr_version: 2,
            updated_at: serverTimestamp(),
          },
          { merge: true },
        );
      }
      await batch.commit();
      const canonicalId = targetBag ? targetBag.id : oldBag.id;
      await addDoc(collection(db, 'bag_assignment_history'), {
        event: 'bag_code_replaced',
        action: 'bag_code_replaced',
        old_bag_id: oldBag.id,
        replaced_bag_id: oldBag.id,
        bag_id: canonicalId,
        bag_code: newCode,
        order_id: oldBag.current_order_id || null,
        slot_id: oldBag.slot_id || null,
        by: actorEmail,
        actor_id: actorEmail,
        actor_app: 'manager_dashboard',
        timestamp: serverTimestamp(),
      }).catch(() => {});
      setRecentBagTimes((prev) => ({ ...prev, [canonicalId]: Date.now() }));
      setScannedBagRowId(canonicalId);
      setScanNotice({ type: 'blue', text: `Linked ${oldBag.id} -> ${newCode}` });
      notify(`Linked old ${oldBag.id} -> new ${newCode}`);
      return canonicalId;
    } catch (err) {
      notify(err?.message || 'Failed to replace old bag code');
      return null;
    }
  };

  const handleScanBagSubmit = async (e) => {
    e?.preventDefault?.();
    const raw = parseBagCode(bagSearch).toUpperCase();
    if (!raw) return;
    const found = bags.find((b) =>
      [b.id, b.short_code, b.pending_short_code, ...(Array.isArray(b.legacy_ids) ? b.legacy_ids : [])]
        .filter(Boolean)
        .map((x) => String(x).toUpperCase())
        .includes(raw),
    );
    window.setTimeout(() => bagSearchInputRef.current?.select(), 20);
    if (!found) {
      setScanNotice({ type: 'rose', text: `No bag found matching "${raw}". Scan again to replace.` });
      return;
    }
    setScannedBagRowId(found.id);
    setRecentBagTimes((prev) => ({ ...prev, [found.id]: Date.now() }));
    const code = bagDisplayCode(found);
    if (scanAutoPaste && canManageBagQrs && found.pending_short_code && !found.pasted_confirmed_at) {
      setScanNotice({ type: 'blue', text: `Scanned ${code} -> auto-confirmed QR pasted.` });
      await confirmPasted(found, { skipConfirm: true });
    } else {
      setScanNotice({ type: 'blue', text: `Found ${code} (${found.slot_id || (bagIsInCirculation(found) ? 'In Circulation' : 'Free')}).` });
    }
  };

  const saveQueuePolicy = async (patch) => {
    if (!canManageQueuePolicy) return;
    setSavingQueuePolicy(true);
    try {
      const next = { ...queuePolicy, ...patch };
      await setDoc(doc(db, 'dark_store_config', 'queue_policy'), {
        ...next,
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'manager',
      }, { merge: true });
      notify('Updated Queue Cutoff & Transition Quiet Mode');
    } catch (err) {
      notify(err?.message || 'Could not update queue policy');
    } finally {
      setSavingQueuePolicy(false);
    }
  };

  const deleteBag = (bag) => {
    setConfirmStoreAction({ kind: 'delete_bag', target: bag });
  };

  const executeDeleteBag = async (bag, reason) => {
    if (!canDeleteBags || !bag?.id) return;
    await deleteDoc(doc(db, 'jute_bags', bag.id));
    const aliasSet = expandBagAliasSet([bag.id, bag.short_code, bag.pending_short_code]);
    const slotCandidates = Array.from(new Set([bag.slot_id, bag.conflict_slot_id].filter(Boolean)));
    for (const sid of slotCandidates) {
      await runTransaction(db, async (tx) => {
        const sRef = doc(db, 'dark_store_slots', sid);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists()) return;
        const nextIds = (sSnap.data()?.bagIds || []).filter((x) => !aliasSet.has(String(x || '').trim()));
        tx.set(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      }).catch(() => {});
    }
    await detachBagsFromLinkedOrders([bag]).catch(() => {});
    await recordManagerDeletionReport(db, auth, {
      category: 'jute_bag_delete',
      actionLabel: `Deleted jute bag ${bagDisplayCode(bag)} (${bag.id})`,
      reason,
      records: [{ ...bag, restorePayload: { ...bag } }],
    });
    logBagStaffActivity('dark_store_bag_deleted', `Deleted jute bag ${bag.id}${reason ? ` · ${reason}` : ''}`);
    if (scannedBagRowId === bag.id) setScannedBagRowId('');
    if (lookedUpBag?.id === bag.id) setLookedUpBagId('');
    setSelectedBagIds((prev) => {
      if (!prev.has(bag.id)) return prev;
      const next = new Set(prev);
      next.delete(bag.id);
      return next;
    });
    notify(`Deleted bag ${bag.id}`);
  };

  const resetWorkerPin = (w) => {
    setPinResetModal({
      worker: w,
      pin: w.pin_code || String(Math.floor(1000 + Math.random() * 9000)),
    });
  };

  const executeResetWorkerPin = async () => {
    if (!pinResetModal?.worker || pinResetSaving) return;
    const w = pinResetModal.worker;
    const clean = String(pinResetModal.pin || '').trim();
    if (!/^\d{4}$/.test(clean)) {
      consoleNotify.warn('Passcode must be 4 digits.');
      return;
    }
    setPinResetSaving(true);
    try {
      await updateDoc(doc(db, 'salary_workers', w.id), {
        pin_code: clean,
        pin_updated_at: new Date().toISOString(),
        session_revoked_at: Date.now(),
        session_revoke_reason: 'pin_reset',
        updatedAt: serverTimestamp(),
      });
      setPinResetModal(null);
      notify(`Reset 4-digit PIN for ${w.name} — active Store App session signed out cleanly`);
    } catch (err) {
      notify(err?.message || `Failed to reset PIN for ${w.name}`);
    } finally {
      setPinResetSaving(false);
    }
  };

  const reopenWorkerShift = (w) => {
    setConfirmStoreAction({ kind: 'reopen_shift', target: w });
  };

  const executeReopenWorkerShift = async (w) => {
    const actor = auth.currentUser?.email || 'manager';
    const sid = `${w.id}_${todayIst()}`;
    try {
      await setDoc(
        doc(db, 'worker_shifts', sid),
        {
          workerId: w.id,
          workerName: w.name,
          storeRole: w.store_role || w.role || '',
          internalEmail: w.internal_email || '',
          date: todayIst(),
          check_out_at: null,
          status: 'reopened',
          reopened_by: actor,
          reopened_at: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
      await addDoc(collection(db, 'worker_activity_logs'), {
        workerId: w.id,
        workerName: w.name,
        storeRole: w.store_role || w.role || '',
        date: todayIst(),
        action: 'shift_reopened',
        timestamp: serverTimestamp(),
        timestampMs: Date.now(),
        actor,
        note: `Re-check-in enabled by ${actor}`,
      });
      notify(`Allowed re-check-in for ${w.name}`);
    } catch (err) {
      notify(err?.message || `Failed to reopen shift for ${w.name}`);
    }
  };

  const dismissSignOutWarning = async (w) => {
    const sid = `${w.id}_${todayIst()}`;
    try {
      await setDoc(
        doc(db, 'worker_shifts', sid),
        {
          signed_out_warning: false,
          signed_out_warning_dismissed_by: auth.currentUser?.email || 'manager',
          signed_out_warning_dismissed_at: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
      notify(`Dismissed sign-out alert for ${w.name}`);
    } catch (err) {
      notify(err?.message || `Failed to dismiss alert for ${w.name}`);
    }
  };

  const saveWorkerBreakPolicy = async (w, cleanPolicy) => {
    const { _policyOnly, ...policyFields } = cleanPolicy || {};
    try {
      await updateDoc(doc(db, 'salary_workers', w.id), {
        ...policyFields,
        updatedAt: serverTimestamp(),
      });
      notify(`Updated break policy for ${w.name}`);
    } catch (err) {
      const msg = err?.message || `Failed to update break policy for ${w.name}`;
      notify(msg);
      throw new Error(msg);
    }
  };

  const activeRackObj = racks.find((r) => r.code === selectedRack) || racks[0] || null;
  const selectedSlotObj = slots.find((s) => s.slotId === selectedSlotId) || null;
  const selectedSlotBags = selectedSlotObj ? (bagsBySlot.get(selectedSlotObj.slotId) || []) : [];

  const bagCounts = useMemo(() => {
    let all = 0;
    let circulation = 0;
    let free = 0;
    let migrated = 0;
    let pending = 0;
    let legacy = 0;
    for (const b of bags) {
      if (b.retired_legacy_bag) continue;
      all += 1;
      const inCirc = bagIsInCirculation(b);
      const isConflict = Boolean(b.conflict_flag);
      if (inCirc) circulation += 1;
      else if (isConflict) {
        // counted separately in conflicts so circulation + free + conflicts === all
      } else free += 1;
      const activeShort = isShortCode(b.id) || Boolean(b.short_code && b.pasted_confirmed_at);
      const isPendingPaste = Boolean(b.pending_short_code && !b.pasted_confirmed_at);
      if (isPendingPaste) pending += 1;
      else if (activeShort) migrated += 1;
      else legacy += 1;
    }
    const conflicts = Math.max(0, all - circulation - free);
    return { all, circulation, free, conflicts, migrated, pending, legacy };
  }, [bags]);

  const { filteredBags, staleBagsCount } = useMemo(() => {
    if (section !== 'bags') return { filteredBags: [], staleBagsCount: 0 };
    const q = deferredBagSearch.trim().toLowerCase();
    const qCompact = parseBagCode(deferredBagSearch).replace(/\s+/g, '').toLowerCase();
    const now = Date.now();
    let staleCount = 0;
    const out = bags.filter((b) => {
      const inCirc = bagIsInCirculation(b);
      const isConflict = Boolean(b.conflict_flag);
      const activeShort = isShortCode(b.id) || Boolean(b.short_code && b.pasted_confirmed_at);
      const isPendingPaste = Boolean(b.pending_short_code && !b.pasted_confirmed_at);
      if (bagFilter === 'all' && b.retired_legacy_bag && !q) return false;
      if (bagFilter === 'circulation' && (b.retired_legacy_bag || !inCirc)) return false;
      if (bagFilter === 'free' && (b.retired_legacy_bag || inCirc || isConflict)) return false;
      if (bagFilter === 'migrated' && (b.retired_legacy_bag || isPendingPaste || !activeShort)) return false;
      if (bagFilter === 'legacy' && (b.retired_legacy_bag || activeShort || isPendingPaste)) return false;
      if (bagFilter === 'pending' && (b.retired_legacy_bag || !isPendingPaste)) return false;
      if (inCirc && maxStaleHours > 0) {
        const ms = tsToMs(b.assigned_at || b.updated_at);
        const ageH = ms ? (now - ms) / 3600e3 : 0;
        const stale = ageH > maxStaleHours;
        if (stale) staleCount += 1;
        if (showStaleOnly ? !stale : stale) return false;
      } else if (showStaleOnly) {
        return false;
      }
      if (!q) return true;
      return [
        b.id,
        b.short_code,
        b.pending_short_code,
        b.current_order_id,
        b.current_customer_name,
        b.slot_id,
        b.replaced_bag_id,
        b.replaced_by_bag_id,
        ...(Array.isArray(b.legacy_ids) ? b.legacy_ids : []),
      ]
        .some((v) => {
          const s = String(v || '').toLowerCase();
          if (s.includes(q)) return true;
          if (!qCompact) return false;
          return s.replace(/\s+/g, '').includes(qCompact);
        });
    });
    const mult = bagSortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => {
      const aPin = recentBagTimes[a.id] || 0;
      const bPin = recentBagTimes[b.id] || 0;
      if (aPin !== bPin) return bPin - aPin;
      let cmp = 0;
      if (bagSortBy === 'slot') {
        cmp = String(a.slot_id || 'ZZZ').localeCompare(String(b.slot_id || 'ZZZ'), undefined, { numeric: true });
      } else if (bagSortBy === 'customer') {
        cmp = String(a.current_customer_name || 'zzz').localeCompare(String(b.current_customer_name || 'zzz'));
      } else if (bagSortBy === 'age') {
        const aMs = tsToMs(a.assigned_at || a.updated_at) ?? now;
        const bMs = tsToMs(b.assigned_at || b.updated_at) ?? now;
        cmp = (now - aMs) - (now - bMs);
      }
      if (cmp === 0) cmp = String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
      return cmp * mult;
    });
    return { filteredBags: out, staleBagsCount: staleCount };
  }, [section, bags, bagFilter, deferredBagSearch, maxStaleHours, showStaleOnly, bagSortBy, bagSortDir, recentBagTimes]);

  const { visiblePriorityQueue, stalePriorityBags } = useMemo(() => {
    if (section !== 'priority') return { visiblePriorityQueue: [], stalePriorityBags: [] };
    const now = Date.now();
    const ordersById = new Map();
    for (const o of orders || []) {
      if (o?.id) ordersById.set(o.id, o);
    }
    const bagsByOrderId = new Map();
    for (const b of bags || []) {
      if (!bagIsInCirculation(b)) continue;
      const oid = String(b?.current_order_id || '').trim();
      if (!oid) continue;
      if (!bagsByOrderId.has(oid)) bagsByOrderId.set(oid, []);
      bagsByOrderId.get(oid).push(b);
    }

    const all = bags
      .filter(bagIsInCirculation)
      .map((b) => {
        const oid = String(b.current_order_id || '').trim();
        const linkedOrder = oid ? ordersByIdMap.get(oid) || ordersById.get(oid) || null : null;
        const siblings = oid ? bagsByOrderId.get(oid) || [b] : [b];
        const orderDelay = linkedOrder ? classifyOrderDelay(linkedOrder, { nowMs: now }) : null;
        const meta = computeBagPriorityMeta(b, linkedOrder, siblings, now, { orderDelay });
        const isStale = maxStaleHours > 0 && meta.ageHours > maxStaleHours;
        const rawSt = String(linkedOrder?.status || linkedOrder?.zoneStatus || '');
        const isCancelledBag =
          b?.order_cancelled === true ||
          linkedOrder?.deleted === true ||
          linkedOrder?.isDeleted === true ||
          Boolean(linkedOrder && isCancelledOrder(linkedOrder)) ||
          /cancel/i.test(rawSt);
        const isDeliveredOrderBag = Boolean(
          linkedOrder && !isCancelledBag && (isOrderDelivered(linkedOrder.status) || isOrderDelivered(linkedOrder.zoneStatus)),
        );
        const isOrphanDeletedBag = Boolean(oid && !linkedOrder && missingLinkedOrderIds.has(oid));
        return { ...b, ...meta, isStale, isCancelledBag, isDeliveredOrderBag, isOrphanDeletedBag, _order: linkedOrder };
      })
      .filter((b) => !b.isDeliveredOrderBag && !b.isOrphanDeletedBag && !(b.isCancelledBag && (b._order?.deleted === true || b._order?.isDeleted === true)));

    const stale = all.filter((b) => b.isStale);
    const base = showStaleOnly ? stale : maxStaleHours === 0 ? all : all.filter((b) => !b.isStale);
    const q = deferredPqSearch.trim().toLowerCase();
    const filtered = base.filter((b) => {
      if (pqStatusFilter === 'pinned' && !b.priority_pinned) return false;
      if (pqStatusFilter === 'auto_sla' && !b.isAutoSla) return false;
      if (pqStatusFilter === 'overdue_start' && !b.isOverdueStart) return false;
      if (pqStatusFilter === 'start_today' && !b.isStartToday) return false;
      if (pqStatusFilter === 'delayed' && !b.isDelayed) return false;
      if (pqStatusFilter === 'on_time' && (b.priority_pinned || b.isDelayed || b.isAutoSla || b.isOverdueStart)) return false;
      if (pqLaneFilter !== 'all' && (b.service_lane || 'wash_fold') !== pqLaneFilter) return false;
      if (!q) return true;
      return [bagDisplayCode(b), b.id, b.slot_id, b.current_order_id, b.current_customer_name, laneMeta(b.service_lane).label]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });

    const mult = pqSortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      let cmp = 0;
      if (pqSortBy === 'age') cmp = a.ageHours - b.ageHours;
      else if (pqSortBy === 'code') cmp = String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
      else if (pqSortBy === 'slot') cmp = String(a.slot_id || 'ZZZ').localeCompare(String(b.slot_id || 'ZZZ'), undefined, { numeric: true });
      else if (pqSortBy === 'customer') cmp = String(a.current_customer_name || 'zzz').localeCompare(String(b.current_customer_name || 'zzz'));
      else if (pqSortBy === 'lane') cmp = laneMeta(a.service_lane).label.localeCompare(laneMeta(b.service_lane).label);
      else if (pqSortBy === 'stage') cmp = stageMeta(a.bag_stage).label.localeCompare(stageMeta(b.bag_stage).label);
      else cmp = a.score - b.score;
      if (cmp !== 0) return cmp * mult;
      return String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
    });

    return { visiblePriorityQueue: filtered, stalePriorityBags: stale };
  }, [section, bags, orders, ordersByIdMap, missingLinkedOrderIds, maxStaleHours, showStaleOnly, deferredPqSearch, pqStatusFilter, pqLaneFilter, pqSortBy, pqSortDir]);

  const executeBulkFreeStale = async () => {
    if (!canEditOrdersBags || !stalePriorityBags.length) return;
    const count = stalePriorityBags.length;
    const removedBySlot = new Map();
    for (const b of stalePriorityBags) {
      if (b.slot_id) {
        if (!removedBySlot.has(b.slot_id)) removedBySlot.set(b.slot_id, new Set());
        removedBySlot.get(b.slot_id).add(b.id);
      }
    }
    const baseClearPatch = { ...FREE_BAG_CLEAR_PATCH };
    for (let i = 0; i < stalePriorityBags.length; i += 200) {
      const batch = writeBatch(db);
      for (const b of stalePriorityBags.slice(i, i + 200)) {
        batch.set(doc(db, 'jute_bags', b.id), { ...baseClearPatch, updated_at: serverTimestamp() }, { merge: true });
      }
      await batch.commit();
    }
    for (const [sid, removedIds] of removedBySlot.entries()) {
      await runTransaction(db, async (tx) => {
        const sRef = doc(db, 'dark_store_slots', sid);
        const sSnap = await tx.get(sRef);
        if (!sSnap.exists()) return;
        const nextIds = (sSnap.data()?.bagIds || []).filter((x) => !removedIds.has(x));
        tx.set(sRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      }).catch(() => {});
    }
    await detachBagsFromLinkedOrders(stalePriorityBags);
    patchLocalBags(stalePriorityBags.map((b) => ({ id: b.id, patch: { ...baseClearPatch, updated_at: new Date().toISOString() } })));
    logBagStaffActivity('dark_store_bulk_free_stale', `Bulk-freed ${count} stale bags (> ${maxStaleHours}h)`);
    setShowStaleOnly(false);
    notify(`Freed ${count} stale bag${count === 1 ? '' : 's'} back to Free`);
  };

  const { displayedOrders, staleOrdersCount } = useMemo(() => {
    if (section !== 'orders') return { displayedOrders: [], staleOrdersCount: 0 };
    const list = orderView === 'unprocessed' ? unprocessedOrders : readyOrders;
    const q = deferredOrderSearch.trim().toLowerCase();
    const now = Date.now();
    let staleCount = 0;
    const out = list.filter((o) => {
      if (maxStaleHours > 0) {
        const ms = tsToMs(o.createdAt || o.updatedAt);
        const ageH = ms ? (now - ms) / 3600e3 : 0;
        const stale = ageH > maxStaleHours;
        if (stale) staleCount += 1;
        if (showStaleOnly ? !stale : stale) return false;
      } else if (showStaleOnly) {
        return false;
      }
      if (!q) return true;
      return [o.id, o.globalOrderNumber, o.userName, o.phone, o.status, o.address].some((v) => String(v || '').toLowerCase().includes(q));
    });
    const mult = orderSortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => {
      let cmp = 0;
      if (orderSortBy === 'orderNumber') {
        cmp = String(a.globalOrderNumber || a.id).localeCompare(String(b.globalOrderNumber || b.id), undefined, { numeric: true });
      } else if (orderSortBy === 'customer') {
        cmp = String(a.userName || 'zzz').localeCompare(String(b.userName || 'zzz'));
      } else if (orderSortBy === 'status') {
        cmp = String(a.status || '').localeCompare(String(b.status || ''));
      } else {
        cmp = (tsToMs(a.createdAt || a.updatedAt) || 0) - (tsToMs(b.createdAt || b.updatedAt) || 0);
      }
      return cmp * mult;
    });
    return { displayedOrders: out, staleOrdersCount: staleCount };
  }, [section, orderView, unprocessedOrders, readyOrders, deferredOrderSearch, maxStaleHours, showStaleOnly, orderSortBy, orderSortDir]);

  const shiftByWorker = useMemo(() => {
    const m = new Map();
    for (const s of todayShifts) if (s.workerId) m.set(s.workerId, s);
    return m;
  }, [todayShifts]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {cancelledBagsInStore.length > 0 && (
        <div
          role="alert"
          style={{
            background: 'var(--ck-danger-solid)',
            color: '#fafafa',
            border: '1.5px solid var(--ck-danger-border)',
            borderRadius: 14,
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            boxShadow: 'var(--ck-shadow-md)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <AlertTriangle size={22} />
            <div style={{ fontSize: 15, fontWeight: 900, letterSpacing: '0.02em' }}>
              STOP · {cancelledBagsInStore.length} Cancelled Order Bag{cancelledBagsInStore.length === 1 ? '' : 's'} Still in Store
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {cancelledBagsInStore.map((cb) => (
              <button
                key={cb.id}
                type="button"
                onClick={() => setOverrideTarget({ bag: cb })}
                style={{
                  background: 'rgba(255, 255, 255, 0.92)',
                  color: '#9f1239',
                  border: '1px solid var(--ck-danger-border)',
                  borderRadius: 8,
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 900,
                  fontFamily: 'monospace',
                  cursor: 'pointer',
                }}
              >
                {bagDisplayCode(cb)}{cb.slot_id ? ` · ${cb.slot_id}` : ''} · RELEASE
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Persistent Top Hardware QR Scanner Bar (Floor / Priority / Bags / Scan / Footwear) */}
      {(section === 'floor' || section === 'priority' || section === 'bags' || section === 'scan' || section === 'footwear') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            triggerGlobalQrLookup(globalScanText);
          }}
          className="ck-surface"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 12px',
            borderColor: scanFlash?.tone === 'ok'
              ? 'var(--ck-ok-border)'
              : scanFlash?.tone === 'warn'
                ? 'var(--ck-warn-border)'
                : scanFlash?.tone === 'error'
                  ? 'var(--ck-danger-border)'
                  : 'var(--ck-border-strong)',
            background: scanFlash?.tone === 'ok'
              ? 'var(--ck-ok-soft)'
              : scanFlash?.tone === 'warn'
                ? 'var(--ck-warn-soft)'
                : scanFlash?.tone === 'error'
                  ? 'var(--ck-danger-soft)'
                  : 'var(--ck-surface)',
            transition: 'background 180ms var(--ck-ease), border-color 180ms var(--ck-ease)',
          }}
        >
          <QrCode size={16} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
          <input
            ref={globalScanRef}
            type="text"
            className="ck-input"
            value={globalScanText}
            onChange={(e) => setGlobalScanText(e.target.value)}
            placeholder="Scan QR / barcode gun (HID ready) or press / to jump to bag code…"
            style={{
              flex: 1,
              minWidth: 0,
              padding: '6px 10px',
              background: 'var(--ck-surface-2)',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 12.5,
            }}
          />
          {onOpenCameraScanner && (
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ padding: '6px 12px', fontSize: 12, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
              onClick={() => onOpenCameraScanner()}
              title="Open phone/device camera QR scanner"
            >
              <Camera size={14} /> Camera
            </button>
          )}
          <button type="submit" className="ck-btn-primary" style={{ padding: '6px 12px', fontSize: 12 }}>
            Lookup
          </button>
          {scanFlash && (
            <StatusPill
              tone={scanFlash.tone === 'ok' ? 'ok' : scanFlash.tone === 'warn' ? 'warn' : 'danger'}
              size="xs"
              label={scanFlash.text}
            />
          )}
        </form>
      )}

      {/* Flat Hairline 6-Cell Telemetry Strip */}
      <div
        className="ck-bento"
        style={{
          padding: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
          gap: 1,
          background: 'var(--ck-border)',
        }}
      >
        {[
          { label: 'Unprocessed B2C', val: unprocessedOrders.length, loaded: coreLoaded.orders, dot: 'ck-dot-blue', color: 'var(--ck-text)', onClick: () => { setSection('orders'); setOrderView('unprocessed'); } },
          { label: 'Ready for Delivery', val: readyOrders.length, loaded: coreLoaded.orders, dot: 'ck-dot-ok', color: 'var(--ck-ok)', onClick: () => { setSection('orders'); setOrderView('ready'); } },
          { label: 'Bags In Circulation', val: floorSummary.inCircBags, loaded: coreLoaded.bags, dot: 'ck-dot-amber', color: 'var(--ck-text)', onClick: () => { setSection('bags'); setBagFilter('circulation'); } },
          { label: 'Footwear / 2-Day', val: footwearOrders.length, loaded: coreLoaded.orders, dot: 'ck-dot-violet', color: 'var(--ck-text)', onClick: () => setSection('footwear') },
          { label: 'Workers On Floor', val: todayShifts.filter((s) => s.check_in_at && !s.check_out_at && s.status !== 'reopened' && s.status !== 'between_blocks').length, loaded: coreLoaded.shifts, dot: 'ck-dot-blue', color: 'var(--ck-text)', onClick: () => setSection('ops') },
          { label: 'Open Complaints', val: complaintsLoaded ? complaints.filter((c) => !['resolved', 'closed'].includes(String(c.status || c.resolveStatus || '').toLowerCase())).length : 0, loaded: complaintsLoaded, dot: complaints.some((c) => !['resolved', 'closed'].includes(String(c.status || c.resolveStatus || '').toLowerCase())) ? 'ck-dot-rose' : 'ck-dot-neutral', color: complaints.some((c) => !['resolved', 'closed'].includes(String(c.status || c.resolveStatus || '').toLowerCase())) ? 'var(--ck-danger)' : 'var(--ck-text-dim)', onClick: () => setSection('ops') },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={k.onClick}
            style={{
              textAlign: 'left',
              padding: '12px 14px',
              border: 'none',
              background: 'var(--ck-surface)',
              cursor: 'pointer',
              transition: 'background 130ms var(--ck-ease)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span className={`ck-dot ${k.dot}`} />
              {k.label}
            </div>
            {k.loaded ? (
              <div className="tabular" style={{ fontSize: 21, fontWeight: 700, color: k.color, lineHeight: 1.2, marginTop: 4 }}>
                <RollingNumber value={k.val} />
              </div>
            ) : (
              <div className="ck-skeleton" style={{ height: 22, width: 48, marginTop: 5 }} aria-label="Loading" />
            )}
          </button>
        ))}
      </div>

      {/* Store View Sub-Navigation (shown on mobile fallback if needed, hidden on desktop where sidebar holds sections) */}
      <div className="sv-desktop-subnav-hide" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%', boxSizing: 'border-box' }}>
        {STORE_SECTIONS.map((s) => {
          const Icon = s.icon;
          const active = section === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              className={active ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ padding: '7px 12px', fontSize: 12 }}
            >
              <Icon size={14} /> {s.label}
            </button>
          );
        })}
      </div>

      {/* 1. FLOOR MAP & RACKS */}
      {section === 'floor' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Rack Capacity & 5-Lane Bag Mix Visual Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 10 }}>
            <CockpitChart
              title="Rack Capacity by Zone (A–J & Crates)"
              subtitle="Used vs open capacity per rack"
              explainer={{
                title: '5-Lane Routing & Delivery Racks',
                formula: 'Floor Racks A–F (intake/finish) · G–J (area delivery, max 3/slot) · CR1/CR2 (unassigned)',
                algorithm: 'Maps every item to Wash & Fold, Wash & Iron, Iron Only, Dry Clean, or Shoes & Bags (48h SLA). Rack C handles intake overflow.',
                source: 'darkStore.js · recommendBagPlacement()',
              }}
              height={165}
              empty={floorRackChartData.rackEmpty}
              option={floorRackChartData.rackOption}
            />
            <div
              className="ck-bento"
              style={{
                padding: '14px 16px',
                borderRadius: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)' }}>
                    <span>5-Lane Active Bag Mix</span>
                    <MetricFormulaEye
                      title="Active Bag Distribution by Service Lane"
                      formula="Count of active non-retired bags grouped by service_lane / total active bags"
                      algorithm="Shows how active bags currently on floor racks are distributed across Wash & Fold, Wash & Iron, Iron Only, Dry Clean, Shoes & Bags, and any legacy lane (Other). Click a lane row to filter Priority Queue."
                      source="StoreViewHub · floorRackChartData"
                    />
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                    Bags currently in circulation by lane
                  </div>
                </div>
                <span className="tabular" style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text-dim)', flexShrink: 0 }}>
                  {floorRackChartData.laneTotal} active
                </span>
              </div>

              {floorRackChartData.laneEmpty ? (
                <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', padding: '24px 0', textAlign: 'center' }}>
                  No active bags in circulation.
                </div>
              ) : (
                <>
                  {/* Proportional segmented bar */}
                  <div
                    role="img"
                    aria-label="Proportional bar of active bags across service lanes"
                    style={{
                      display: 'flex',
                      gap: 2,
                      height: 12,
                      width: '100%',
                      borderRadius: 999,
                      overflow: 'hidden',
                      background: 'var(--ck-surface-2)',
                    }}
                  >
                    {floorRackChartData.laneData.map((lane) => {
                      const pct = floorRackChartData.laneTotal > 0 ? (lane.value / floorRackChartData.laneTotal) * 100 : 0;
                      return (
                        <div
                          key={lane.id}
                          title={`${lane.name}: ${lane.value} bags (${Math.round(pct)}%)`}
                          style={{
                            width: `${pct}%`,
                            minWidth: 4,
                            height: '100%',
                            background: lane.color,
                          }}
                        />
                      );
                    })}
                  </div>

                  {/* Crisp tabular lane breakdown */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {floorRackChartData.laneData.map((lane, idx) => {
                      const pct = floorRackChartData.laneTotal > 0 ? Math.round((lane.value / floorRackChartData.laneTotal) * 100) : 0;
                      const isLast = idx === floorRackChartData.laneData.length - 1;
                      return (
                        <button
                          key={lane.id}
                          type="button"
                          onClick={() => {
                            if (lane.id !== 'other') {
                              setPqLaneFilter(lane.id);
                              setSection('priority');
                            }
                          }}
                          style={{
                            width: '100%',
                            background: 'transparent',
                            border: 'none',
                            textAlign: 'left',
                            cursor: lane.id !== 'other' ? 'pointer' : 'default',
                            display: 'grid',
                            gridTemplateColumns: 'auto minmax(0, 1fr) auto auto',
                            alignItems: 'center',
                            gap: 10,
                            padding: '5px 4px',
                            borderRadius: 6,
                            borderBottom: isLast ? 'none' : '1px solid var(--ck-border)',
                            fontSize: 12,
                          }}
                        >
                          <span style={{ width: 8, height: 8, borderRadius: 999, background: lane.color }} />
                          <span style={{ color: 'var(--ck-text)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {lane.name}
                          </span>
                          <span className="tabular" style={{ color: 'var(--ck-text)', fontWeight: 700 }}>
                            {lane.value} bag{lane.value === 1 ? '' : 's'}
                          </span>
                          <span className="tabular" style={{ color: 'var(--ck-text-muted)', minWidth: 34, textAlign: 'right' }}>
                            {pct}%
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
          {orphanBagsInStore.length > 0 && (
            <div style={{ border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', borderRadius: 12, padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-warn)' }}>
                  <AlertTriangle size={14} />
                  <span>{orphanBagsInStore.length} Bag{orphanBagsInStore.length === 1 ? '' : 's'} Linked to Missing / Deleted Orders</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 500 }}>Safe to release back to crate</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {orphanBagsInStore.map((ob) => (
                  <div key={ob.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--ck-surface)', border: '1px solid var(--ck-warn-border)', borderRadius: 10, padding: '5px 10px', fontSize: 11 }}>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>{bagDisplayCode(ob)}</strong>
                    {ob.slot_id && <span className="ck-pill ck-pill-xs ck-pill-neutral">{ob.slot_id}</span>}
                    <span style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>{bagOrderTag(ob) || String(ob.current_order_id || '').slice(-6).toUpperCase()}</span>
                    {canEditOrdersBags && (
                      <button
                        type="button"
                        onClick={() => setConfirmStoreAction({ kind: 'free_bag', target: ob })}
                        className="ck-btn-secondary"
                        style={{ borderColor: 'var(--ck-warn-border)', color: 'var(--ck-warn)', borderRadius: 6, padding: '3px 8px', fontSize: 10, fontWeight: 700 }}
                      >
                        Force Free Bag
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {conflictBags.length > 0 && (
            <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 12, padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-violet)' }}>
                  <AlertTriangle size={14} />
                  <span>{conflictBags.length} Conflicted Bag{conflictBags.length === 1 ? '' : 's'} Need Resolution</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 500 }}>Missing physically on rack or mismatched with an order</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {conflictBags.map((cb) => (
                  <div key={cb.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--ck-surface)', border: '1px solid var(--ck-violet-border)', borderRadius: 10, padding: '5px 10px', fontSize: 11 }}>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--ck-violet)' }}>{bagDisplayCode(cb)}</strong>
                    {(cb.conflict_slot_id || cb.slot_id) && (
                      <span style={{ background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', padding: '1px 6px', borderRadius: 6, fontWeight: 700, fontSize: 10, fontFamily: 'monospace' }}>
                        {cb.conflict_slot_id || cb.slot_id}
                      </span>
                    )}
                    {(cb.conflict_order_number || cb.conflict_order_id || cb.current_order_id) && (
                      <span style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                        #{cb.conflict_order_number || cb.conflict_order_id || cb.current_order_id}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setOverrideTarget({ bag: cb })}
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', borderRadius: 6, padding: '3px 8px', fontSize: 10, fontWeight: 700 }}
                    >
                      Inspect
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {archivedBagsToRelocate.length > 0 ? (
            <div style={{ border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', borderRadius: 12, padding: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: 'var(--ck-warn)' }}>
                  <AlertTriangle size={14} />
                  <span>{archivedBagsToRelocate.length} bag{archivedBagsToRelocate.length === 1 ? '' : 's'} linked to archived old racks</span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--ck-warn)', fontWeight: 600 }}>Move to active Racks A–J</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {archivedBagsToRelocate.map((item) => (
                  <div key={`${item.slotId}-${item.bagId}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: 'var(--ck-surface)', border: '1px solid var(--ck-warn-border)', borderRadius: 10, padding: '5px 10px', fontSize: 11 }}>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>{bagDisplayCode(item.bag)}</strong>
                    <span className="ck-pill ck-pill-xs ck-pill-warn">Old {item.slotId}</span>
                    <button
                      type="button"
                      onClick={() => setOverrideTarget({ bag: item.bag })}
                      className="ck-btn-primary"
                      style={{ padding: '3px 8px', fontSize: 10, borderRadius: 6 }}
                    >
                      Move to New Rack
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : archivedCount > 0 ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 10, padding: '7px 12px', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
              <span>{archivedCount} legacy AB slots archived · empty (0 live orders)</span>
              <span className="ck-pill ck-pill-xs ck-pill-neutral">Archive intact</span>
            </div>
          ) : null}

          <div className="sv-floor-grid">
          <div className="ck-bento" style={{ padding: 14, minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--ck-text)' }}>{layout?.floorLabel || 'Ground Floor · B2C Section'}</div>
                <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>Click any rack to view shelves (1–4 + Top U) and bags</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className="ck-pill ck-pill-xs ck-pill-blue tabular">
                  {floorSummary.occupiedSlots}/{floorSummary.activeSlots} slots · Racks: {floorSummary.totalRackBags ?? floorSummary.rackBags} · Crates: {floorSummary.crateBags ?? 0}
                </span>
                {!canEditFloorLayout && <span className="ck-pill ck-pill-xs ck-pill-neutral">Layout managed by Admin</span>}
              </div>
            </div>
            <div style={{ position: 'relative', width: '100%', maxWidth: 410, margin: '0 auto', aspectRatio: '4 / 4.6', maxHeight: 470, border: '1px solid var(--ck-border-strong)', borderRadius: 12, background: 'var(--ck-canvas)', backgroundImage: 'radial-gradient(var(--ck-border) 1px, transparent 1px)', backgroundSize: '18px 18px', overflow: 'hidden' }}>
              {landmarks.map((lm) => {
                const isDoor = lm.kind === 'door';
                const isL = lm.shape === 'l_top_right';
                return (
                  <div
                    key={lm.id}
                    style={{
                      position: 'absolute', left: `${lm.x}%`, top: `${lm.y}%`, width: `${lm.w}%`, height: `${lm.h}%`,
                      display: 'flex', alignItems: isL ? 'flex-start' : 'center', justifyContent: isL ? 'flex-end' : 'center',
                      textAlign: isL ? 'right' : 'center', padding: isL ? '6px 8px' : 4,
                      borderRadius: 10, fontSize: 10, fontWeight: 800,
                      background: lm.kind === 'entrance' ? 'var(--ck-accent)' : isDoor ? 'var(--ck-warn-soft)' : lm.kind === 'machine' ? 'var(--ck-accent-soft)' : lm.kind === 'desk' ? 'var(--ck-surface-2)' : 'var(--ck-violet-soft)',
                      color: lm.kind === 'entrance' ? '#fafafa' : isDoor ? 'var(--ck-warn)' : 'var(--ck-text-dim)',
                      border: isDoor ? '1.5px dashed var(--ck-warn)' : '1px solid var(--ck-border-strong)',
                      clipPath: isL ? 'polygon(0 0, 100% 0, 100% 100%, 56% 100%, 56% 42%, 0 42%)' : undefined,
                    }}
                  >
                    {lm.label}
                  </div>
                );
              })}
              {racks.map((r) => {
                const pm = purposeMeta(r.purpose);
                const isCrate = isCrateRack(r);
                const crateSlot = isCrate ? slots.find((s) => s.slotId === r.code) : null;
                const rSlots = slotsByRack.get(r.code) || [];
                const used = isCrate
                  ? (bagsBySlot.get(r.code) || []).length
                  : rSlots.reduce((sum, s) => sum + (bagsBySlot.get(s.slotId) || []).length, 0);
                const conflictCount = isCrate
                  ? (bagsBySlot.get(r.code) || []).filter((b) => Boolean(b?.conflict_flag)).length
                  : rSlots.reduce((sum, s) => sum + (bagsBySlot.get(s.slotId) || []).filter((b) => Boolean(b?.conflict_flag)).length, 0);
                const cap = isCrate
                  ? (crateSlot?.excluded ? 0 : Number(crateSlot?.capacity ?? r.defaultCapacity ?? 25))
                  : rSlots.reduce((sum, s) => sum + (s.excluded ? 0 : Number(s.capacity ?? 1)), 0);
                const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
                const active = activeRackObj?.code === r.code;
                const hasOverdue = (isCrate
                  ? (bagsBySlot.get(r.code) || [])
                  : rSlots.flatMap((s) => bagsBySlot.get(s.slotId) || [])
                ).some((b) => {
                  const oid = String(b?.current_order_id || '').trim();
                  const linked = oid ? ordersByIdMap.get(oid) || null : null;
                  return Boolean(b?.priority_pinned || evaluateStaleRackBag(b, linked)?.isStale);
                });
                const tileBorder = active
                  ? 'var(--ck-accent-2)'
                  : r.excluded
                    ? 'var(--ck-danger-border)'
                    : conflictCount > 0
                      ? 'rgba(217, 70, 239, 0.5)'
                      : hasOverdue
                        ? 'var(--ck-warn-border)'
                        : used > 0
                          ? 'var(--ck-accent-border)'
                          : 'var(--ck-border-strong)';
                const tileBg = r.excluded
                  ? 'var(--ck-danger-soft)'
                  : conflictCount > 0
                    ? 'rgba(192, 38, 211, 0.11)'
                    : hasOverdue
                      ? 'var(--ck-warn-soft)'
                      : used > 0
                        ? 'var(--ck-accent-soft)'
                        : 'var(--ck-surface-2)';
                return (
                  <button
                    key={r.code}
                    type="button"
                    title={`${r.name || r.label || `Rack ${r.code}`} · ${pm.label}`}
                    onClick={() => { setSelectedRack(r.code); setSelectedSlotId(isCrate ? r.code : null); }}
                    style={{
                      position: 'absolute', left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`,
                      borderRadius: 10, border: `1.5px ${isCrate ? 'dashed' : 'solid'} ${tileBorder}`,
                      background: tileBg,
                      boxShadow: active ? '0 0 0 2px var(--ck-accent-soft)' : 'none',
                      cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 3,
                    }}
                  >
                    <strong className="tabular" style={{ fontSize: isCrate ? 10 : 13, color: r.excluded ? 'var(--ck-danger)' : conflictCount > 0 ? 'var(--ck-violet)' : hasOverdue ? 'var(--ck-warn)' : used > 0 ? 'var(--ck-accent-2)' : 'var(--ck-text)', lineHeight: 1.1, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      {isCrate ? (r.code === 'CR2' ? 'Crate 2' : r.code === 'CR1' ? 'Crate 1' : r.code) : r.code}
                      {r.excluded ? ' · OFF' : ''}
                      {!r.excluded && conflictCount > 0 && (
                        <span style={{ background: 'var(--ck-violet)', color: 'var(--ck-on-violet)', fontSize: 8, fontWeight: 800, lineHeight: 1.2, padding: '1px 4px', borderRadius: 4 }}>
                          {conflictCount}
                        </span>
                      )}
                    </strong>
                    <span className="tabular" style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                      {isCrate ? `${r.code} · ${used}/${cap}` : `${used}/${cap} bags`}
                    </span>
                    {!r.excluded && cap > 0 && (
                      <div className="sv-cap-bar" style={{ maxWidth: '88%', background: 'var(--ck-border-strong)' }}>
                        <div className="sv-cap-fill" style={{ width: `${pct}%`, background: conflictCount > 0 ? 'var(--ck-violet)' : hasOverdue ? 'var(--ck-warn)' : 'var(--ck-accent)' }} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 10, fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 700 }}>
              <span className="ck-pill ck-pill-xs ck-pill-blue">Racks A–J · Blueprint Load</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 99, background: 'var(--ck-accent)' }} /> Entrance / Flow
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 99, background: 'var(--ck-danger-solid)' }} /> Priority / Offline
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
              {racks.map((r) => {
                const pm = purposeMeta(r.purpose);
                const active = activeRackObj?.code === r.code;
                return (
                  <button
                    key={r.code}
                    type="button"
                    title={`${r.name || r.label || `Rack ${r.code}`} · ${pm.label}`}
                    onClick={() => { setSelectedRack(r.code); setSelectedSlotId(isCrateRack(r) ? r.code : null); }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 5,
                      borderRadius: 8, padding: '4px 8px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                      background: active ? 'var(--ck-accent)' : 'var(--ck-surface-2)',
                      color: active ? '#fafafa' : 'var(--ck-text-dim)',
                    }}
                  >
                    <span style={{ width: 8, height: 8, borderRadius: 99, background: r.excluded ? 'var(--ck-danger-solid)' : pm.color }} />
                    {r.code}: {pm.label.split(' (')[0]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="ck-bento" style={{ padding: 16 }}>
            {activeRackObj ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>{activeRackObj.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                      {purposeMeta(activeRackObj.purpose).label} · Top (U): {purposeMeta(activeRackObj.upperPurpose || activeRackObj.purpose).label}
                    </div>
                    {Array.isArray(activeRackObj.areas) && activeRackObj.areas.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
                        {activeRackObj.areas.map((a) => (
                          <span key={a} className="ck-pill ck-pill-xs ck-pill-blue">
                            {a}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {canEditFloorLayout && !isCrateRack(activeRackObj) && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                      onClick={() =>
                        setAreaPickerState({
                          mode: 'rack',
                          rackCode: activeRackObj.code,
                          title: `Assign Areas · Rack ${activeRackObj.code}`,
                          subtitle: 'Applies to shelves 1–4 of this rack (unless a shelf has its own override).',
                          initialAreas: Array.isArray(activeRackObj.areas) ? activeRackObj.areas : [],
                        })
                      }
                    >
                      <MapPin size={11} /> Rack Areas ({Array.isArray(activeRackObj.areas) ? activeRackObj.areas.length : 0})
                    </button>
                  )}
                </div>
                {isCrateRack(activeRackObj) ? (
                  (() => {
                    const crateSlot = slots.find((s) => s.slotId === activeRackObj.code) || {
                      slotId: activeRackObj.code,
                      capacity: activeRackObj.defaultCapacity || 25,
                    };
                    const crateBags = bagsBySlot.get(activeRackObj.code) || [];
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 10, padding: '8px 12px', fontSize: 12, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                          Free / Unassigned bags go in <strong>Crate 1 (CR1)</strong> or <strong>Crate 2 (CR2)</strong> — not Racks A–J.
                        </div>
                        <div style={{ border: '1.5px dashed var(--ck-accent-border)', background: 'var(--ck-surface-2)', borderRadius: 12, padding: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <strong style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--ck-text)' }}>{activeRackObj.name}</strong>
                            <span className="ck-pill ck-pill-xs ck-pill-blue">
                              {crateBags.length}/{crateSlot.capacity ?? 25} empty bags
                            </span>
                          </div>
                          {crateBags.length === 0 ? (
                            <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', padding: '10px 0' }}>
                              No unassigned bags in {activeRackObj.code} yet.
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {crateBags.map((b) => (
                                <button
                                  key={b.id}
                                  type="button"
                                  onClick={() => setOverrideTarget({ bag: b })}
                                  {...bindBagHover(b)}
                                  className="ck-btn-secondary"
                                  style={{ fontFamily: 'monospace', fontWeight: 800, padding: '5px 9px', fontSize: 11.5 }}
                                >
                                  {bagDisplayCode(b)}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {SHELF_ORDER.map((shelf) => {
                    const row = [1, 2, 3].map((sec) => {
                      const sid = `${activeRackObj.code}${shelf}${sec}`;
                      return (slotsByRack.get(activeRackObj.code) || []).find((s) => s.slotId === sid) || { slotId: sid, shelf, section: sec, capacity: 1 };
                    });
                    const shelfAreas = row[0]?.areas || [];
                    return (
                      <div key={shelf} style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                          <span className="ck-pill ck-pill-xs ck-pill-neutral" style={{ color: 'var(--ck-text)', fontWeight: 800 }}>
                            {shelf === 'U' ? 'TOP (U)' : `Shelf ${shelf}`}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {shelfAreas.length > 0 && (
                              <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-accent-2)' }}>{shelfAreas.join(', ')}</span>
                            )}
                            {canEditFloorLayout && (
                              <button
                                type="button"
                                className="ck-btn-secondary"
                                style={{ padding: '2px 7px', fontSize: 10, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                                onClick={() =>
                                  setAreaPickerState({
                                    mode: 'shelf',
                                    rackCode: activeRackObj.code,
                                    shelf,
                                    title: `Assign Areas · Rack ${activeRackObj.code} ${shelf === 'U' ? 'Top (U)' : `Shelf ${shelf}`}`,
                                    subtitle: `Sets areas for racks ${activeRackObj.code}${shelf}1–${activeRackObj.code}${shelf}3.`,
                                    initialAreas: shelfAreas.length > 0 ? shelfAreas : (Array.isArray(activeRackObj.areas) ? activeRackObj.areas : []),
                                  })
                                }
                              >
                                <MapPin size={10} /> Shelf Areas ({shelfAreas.length || activeRackObj.areas?.length || 0})
                              </button>
                            )}
                          </div>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                          {row.map((sl) => {
                            const sBags = bagsBySlot.get(sl.slotId) || [];
                            const cap = Number(sl.capacity ?? 1);
                            const sel = selectedSlotId === sl.slotId;
                            const blocked = activeRackObj.excluded || sl.excluded;
                            const isMaxed = !blocked && sBags.length >= 3;
                            const isShared = !blocked && sBags.length > cap && !isMaxed;
                            const isOccupied = !blocked && sBags.length > 0 && !isShared && !isMaxed;
                            const hasConflict = sBags.some((b) => Boolean(b?.conflict_flag));
                            return (
                              <button
                                key={sl.slotId}
                                type="button"
                                onClick={() => setSelectedSlotId(sl.slotId)}
                                style={{
                                  border: sel
                                    ? '2px solid var(--ck-accent)'
                                    : hasConflict
                                      ? '1px solid rgba(217, 70, 239, 0.45)'
                                      : blocked
                                        ? '1px solid var(--ck-danger-border)'
                                        : isMaxed
                                          ? '1px solid var(--ck-danger-border)'
                                          : isShared
                                            ? '1.5px solid var(--ck-warn-border)'
                                            : isOccupied
                                              ? '1px solid var(--ck-accent-border)'
                                              : '1px solid var(--ck-border-strong)',
                                  background: sel
                                    ? 'var(--ck-accent)'
                                    : hasConflict
                                      ? 'var(--ck-violet-soft)'
                                      : blocked
                                        ? 'var(--ck-danger-soft)'
                                        : isMaxed
                                          ? 'var(--ck-danger-soft)'
                                          : isShared
                                            ? 'var(--ck-warn-soft)'
                                            : isOccupied
                                              ? 'var(--ck-accent-soft)'
                                              : 'var(--ck-surface)',
                                  color: sel ? '#f5f7fa' : hasConflict ? 'var(--ck-violet)' : blocked ? 'var(--ck-danger)' : 'var(--ck-text)',
                                  borderRadius: 10, padding: 8, textAlign: 'left', cursor: 'pointer',
                                }}
                              >
                                <div className="tabular" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, fontFamily: 'monospace' }}>
                                  <span>{sl.slotId}</span>
                                  <span style={{ color: sel ? '#f5f7fa' : hasConflict ? 'var(--ck-violet)' : blocked || isMaxed ? 'var(--ck-danger)' : isShared ? 'var(--ck-warn)' : isOccupied ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }}>
                                    {hasConflict ? `CF · ${sBags.length}/${cap}` : blocked ? 'OFF' : isMaxed ? `${sBags.length}/3 · Full` : isShared ? `${sBags.length}/${cap} · Shared` : `${sBags.length}/${cap}`}
                                  </span>
                                </div>
                                <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                                  {sBags.length === 0 ? (
                                    <span style={{ fontSize: 10, opacity: 0.55 }}>{blocked ? 'Excluded' : 'Empty'}</span>
                                  ) : sBags.map((b) => {
                                    const oid = String(b?.current_order_id || '').trim();
                                    const linkedOrd = oid ? ordersByIdMap.get(oid) || null : null;
                                    const staleInfo = evaluateStaleRackBag(b, linkedOrd);
                                    const isCancelledBag =
                                      b?.order_cancelled === true ||
                                      linkedOrd?.deleted === true ||
                                      /cancel/i.test(String(linkedOrd?.status || linkedOrd?.zoneStatus || ''));
                                    return (
                                      <span
                                        key={b.id}
                                        {...bindBagHover(b)}
                                        style={{
                                          fontSize: 10,
                                          fontFamily: 'monospace',
                                          fontWeight: 700,
                                          background: isCancelledBag ? 'var(--ck-danger-solid)' : b.conflict_flag ? 'var(--ck-violet-soft)' : staleInfo.isStale ? 'var(--ck-warn-soft)' : b.priority_pinned ? 'var(--ck-danger-soft)' : sel ? 'rgba(255,255,255,0.2)' : 'var(--ck-surface-hover)',
                                          color: isCancelledBag || sel ? '#f5f7fa' : b.conflict_flag ? 'var(--ck-violet)' : staleInfo.isStale ? 'var(--ck-warn)' : b.priority_pinned ? 'var(--ck-danger)' : 'var(--ck-text)',
                                          border: b.conflict_flag ? '1px solid var(--ck-violet-border)' : staleInfo.isStale ? '1px solid var(--ck-warn-border)' : b.priority_pinned ? '1px solid var(--ck-danger-border)' : (!sel && !isCancelledBag ? '1px solid var(--ck-border-strong)' : 'none'),
                                          padding: '1px 5px',
                                          borderRadius: 4,
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 3,
                                        }}
                                      >
                                        {isCancelledBag ? 'STOP · ' : b.conflict_flag ? '! ' : ''}{bagDisplayCode(b)}
                                        {isCancelledBag && <span style={{ fontSize: 8.5, background: 'rgba(0,0,0,0.3)', color: '#f5f7fa', padding: '0 3px', borderRadius: 3 }}>CANCELLED</span>}
                                        {!isCancelledBag && staleInfo.isStale && <span style={{ fontSize: 8.5, opacity: 0.85, padding: '0 2px' }}>24h+</span>}
                                      </span>
                                    );
                                  })}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}

                {selectedSlotObj && (
                  <div style={{ marginTop: 14, borderTop: '1px solid var(--ck-border)', paddingTop: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--ck-text)' }}>Rack {selectedSlotObj.slotId} ({selectedSlotBags.length} bags)</div>
                        {selectedSlotObj.areas?.length > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--ck-accent-2)', fontWeight: 700 }}>
                            Areas: {selectedSlotObj.areas.join(', ')}
                          </div>
                        )}
                      </div>
                      {canEditFloorLayout && (
                        <button
                          type="button"
                          className="ck-btn-secondary"
                          style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                          onClick={() =>
                            setAreaPickerState({
                              mode: 'slot',
                              rackCode: selectedSlotObj.rackCode,
                              shelf: selectedSlotObj.shelf,
                              slotId: selectedSlotObj.slotId,
                              title: `Assign Areas · Rack ${selectedSlotObj.slotId}`,
                              subtitle: 'Pins specific areas to this exact rack section.',
                              initialAreas: Array.isArray(selectedSlotObj.areas) ? selectedSlotObj.areas : [],
                            })
                          }
                        >
                          <MapPin size={11} /> Rack Areas ({selectedSlotObj.areas?.length || 0})
                        </button>
                      )}
                    </div>
                    {selectedSlotBags.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>No bags on this shelf section.</div>
                    ) : selectedSlotBags.map((b) => {
                      const oid = String(b?.current_order_id || '').trim();
                      const linkedOrd = oid ? ordersByIdMap.get(oid) || null : null;
                      const staleInfo = evaluateStaleRackBag(b, linkedOrd);
                      return (
                      <div
                        key={b.id}
                        onClick={() => setOverrideTarget({ bag: b })}
                        {...bindBagHover(b)}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: 10, borderRadius: 10, border: b.conflict_flag ? '1px solid var(--ck-violet-border)' : staleInfo.isStale ? '1px solid var(--ck-warn-border)' : '1px solid var(--ck-border)', background: b.conflict_flag ? 'var(--ck-violet-soft)' : staleInfo.isStale ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)', marginBottom: 6, cursor: 'pointer' }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--ck-text)' }}>{bagDisplayCode(b)}</strong>{' '}
                          {staleInfo.isStale && (
                            <span className="ck-pill ck-pill-xs ck-pill-warn" style={{ marginRight: 4 }}>
                              <Clock size={10} /> 24h+ ({staleInfo.dwellLabel})
                            </span>
                          )}
                          {b.conflict_flag && (
                            <span style={{ fontSize: 10, fontWeight: 700, background: 'var(--ck-violet-soft)', border: '1px solid var(--ck-violet-border)', color: 'var(--ck-violet)', padding: '2px 6px', borderRadius: 5, marginRight: 4, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              <AlertTriangle size={10} /> Conflict
                            </span>
                          )}
                          <span style={{ fontSize: 10, fontWeight: 600, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', color: 'var(--ck-text-dim)', padding: '2px 6px', borderRadius: 5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ width: 6, height: 6, borderRadius: 99, background: laneMeta(b.service_lane).color }} />
                            {laneMeta(b.service_lane).label}
                          </span>{' '}
                          <span style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>{stageMeta(b.bag_stage).label}</span>
                          {(b.assigned_worker_name || b.assigned_worker_id) && (
                            <span className="ck-pill ck-pill-xs ck-pill-blue" style={{ marginLeft: 6 }}>
                              <User size={10} /> {b.assigned_worker_name || b.assigned_worker_id}
                            </span>
                          )}
                          <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openCustomer({
                                  userId: linkedOrd?.userId || linkedOrd?.uid || b.user_id || '',
                                  name: b.current_customer_name || linkedOrd?.userName || linkedOrd?.customerName || 'Customer',
                                  phone: linkedOrd?.userMobile || linkedOrd?.phoneNumber || b.current_customer_phone || '',
                                  address: linkedOrd?.address || b.area_zone || '',
                                  orderId: oid,
                                  order: linkedOrd,
                                });
                              }}
                            >
                              {b.current_customer_name || 'Customer'}
                            </button>
                            {b.current_order_id && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); openOrderEditor(b.current_order_id); }}
                                className="ck-pill ck-pill-xs ck-pill-blue"
                                title="Open Order Workbench"
                                style={{ fontFamily: 'monospace', cursor: 'pointer' }}
                              >
                                {bagOrderTag(b) || 'Order'}
                                {(orderBagCounts.get(String(b.current_order_id).trim()) || 0) > 1 && (
                                  <span style={{ background: 'var(--ck-violet)', color: 'var(--ck-on-violet)', borderRadius: 4, padding: '0 4px', fontSize: 9.5 }}>
                                    {orderBagCounts.get(String(b.current_order_id).trim())} bags
                                  </span>
                                )}
                              </button>
                            )}
                          </div>
                          {b.conflict_flag && b.conflict_reason && (
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--ck-violet)', marginTop: 2 }}>
                              Conflict: {b.conflict_reason}
                            </div>
                          )}
                        </div>
                        <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                          <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => setOverrideTarget({ bag: b })}>
                            <Edit3 size={12} /> {canEditOrdersBags ? 'Edit' : 'Inspect'}
                          </button>
                          {canEditOrdersBags && (
                            <>
                              {(b.current_order_id || b.conflict_order_id) && (
                                <button type="button" className="ck-btn-primary" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => handleMarkOrderDelivered(b)}>
                                  <CheckCircle2 size={12} /> Mark Delivered
                                </button>
                              )}
                              {b.conflict_flag ? (
                                <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' }} onClick={() => handleClearBagConflict(b)}>
                                  Clear Conflict
                                </button>
                              ) : (
                                <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' }} onClick={() => handleMarkBagConflict(b)}>
                                  <AlertTriangle size={12} /> Conflict
                                </button>
                              )}
                              <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => setMoveBagModal({ bag: b, slot: selectedSlotObj.slotId })}><MoveRight size={12} /> Move</button>
                              <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => togglePinBag(b, !b.priority_pinned)}>
                                <Star size={12} /> {b.priority_pinned ? 'Unpin' : 'Pin'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: 'var(--ck-text-muted)', fontSize: 13 }}>Loading store layout…</div>
            )}
          </div>
        </div>
        </div>
      )}

      {/* 1B. LIVE PRIORITY QUEUE (Sort Asc/Desc + Filters + Pinning) */}
      {section === 'priority' && (
        <div className="ck-bento" style={{ padding: 16 }}>
          {/* Queue Cutoff & Transition Quiet Mode status / controls */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              padding: '10px 12px',
              marginBottom: 12,
              borderRadius: 12,
              border: `1px solid ${queuePolicy.transitionQuietMode ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}`,
              background: queuePolicy.transitionQuietMode ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: queuePolicy.transitionQuietMode ? 'var(--ck-warn)' : 'var(--ck-accent-2)' }}>
                <span>Worker Queue Cutoff &amp; Customer Transition Mode</span>
                <MetricFormulaEye
                  title="Clarity Q Priority Scoring"
                  formula="Pinned(+10000) + AutoSLA(+10000) + OverdueStart(+6000) + Delayed(+5000) + Express(+3000) + StartToday(+2500) + ageHours"
                  algorithm="Strictly checks ALL active sibling bags on the same order for full delivery readiness (1/2 vs 2/2). Shoes & Bags are included in Start Today so 48h SLA items start on Day 1."
                  source="darkStore.js · computeBagPriorityMeta()"
                />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                Worker App: <strong style={{ color: 'var(--ck-text)' }}>{queuePolicy.workerNewOrdersOnly ? `New / <= ${queuePolicy.workerMaxOrderAgeHours}h only` : 'All active bags'}</strong>
                {' · '}
                Customer Ready/WhatsApp Alerts: <strong style={{ color: 'var(--ck-text)' }}>{queuePolicy.transitionQuietMode ? 'All Suppressed (Quiet Mode ON)' : queuePolicy.suppressLegacyCustomerAlerts ? `Suppressed for > ${queuePolicy.legacyAlertMaxAgeHours}h orders` : 'Normal'}</strong>
              </div>
            </div>
            {canManageQueuePolicy && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  disabled={savingQueuePolicy}
                  onClick={() => saveQueuePolicy({ workerNewOrdersOnly: !queuePolicy.workerNewOrdersOnly })}
                  className={queuePolicy.workerNewOrdersOnly ? 'ck-btn-primary' : 'ck-btn-secondary'}
                  style={{ padding: '5px 10px', fontSize: 11 }}
                >
                  {queuePolicy.workerNewOrdersOnly ? 'Cutoff ON (72h)' : 'Cutoff OFF'}
                </button>
                <button
                  type="button"
                  disabled={savingQueuePolicy}
                  onClick={() => saveQueuePolicy({ transitionQuietMode: !queuePolicy.transitionQuietMode })}
                  className="ck-btn-secondary"
                  style={{
                    padding: '5px 10px',
                    fontSize: 11,
                    ...(queuePolicy.transitionQuietMode
                      ? { borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn)', color: 'var(--ck-on-warn)' }
                      : {}),
                  }}
                >
                  {queuePolicy.transitionQuietMode ? 'Quiet Mode ON' : 'Quiet Mode OFF'}
                </button>
                <button
                  type="button"
                  disabled={savingQueuePolicy}
                  onClick={() => saveQueuePolicy({ workerNewOrdersOnly: true, workerQueueCutoffAt: Date.now() })}
                  className="ck-btn-secondary"
                  style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' }}
                >
                  Reset Cutoff to Now
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>
                {showStaleOnly ? `Stale Bags (> ${maxStaleHours}h) · ${visiblePriorityQueue.length}` : `Live Priority Queue (${visiblePriorityQueue.length})`}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                Sort Ascending/Descending by priority, age, bag code, rack slot, customer, lane, or stage.
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {[
                ['all', 'All'],
                ['auto_sla', 'Auto-SLA'],
                ['overdue_start', 'Overdue Start'],
                ['start_today', 'Start Today'],
                ['pinned', 'Pinned'],
                ['delayed', 'Delayed'],
                ['on_time', 'On Time'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPqStatusFilter(id)}
                  style={{
                    padding: '5px 10px', borderRadius: 8, border: `1px solid ${pqStatusFilter === id ? 'var(--ck-border-strong)' : 'transparent'}`, cursor: 'pointer', fontSize: 11.5, fontWeight: pqStatusFilter === id ? 700 : 500,
                    background: pqStatusFilter === id ? 'var(--ck-surface-2)' : 'transparent', color: pqStatusFilter === id ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14 }}>
            <input
              className="ck-input"
              style={{ width: 220, flex: '1 1 180px' }}
              placeholder="Search bag code, rack, order, customer..."
              value={pqSearch}
              onChange={(e) => setPqSearch(e.target.value)}
            />
            <select
              className="ck-input"
              style={{ width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={pqSortBy}
              onChange={(e) => setPqSortBy(e.target.value)}
            >
              <option value="score">Sort: Priority Score</option>
              <option value="age">Sort: Age / Delay (hrs)</option>
              <option value="code">Sort: Bag Code</option>
              <option value="slot">Sort: Rack</option>
              <option value="customer">Sort: Customer Name</option>
              <option value="lane">Sort: Lane</option>
              <option value="stage">Sort: Stage</option>
            </select>
            <button
              type="button"
              onClick={() => setPqSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              className="ck-btn-secondary"
              style={{ borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
            >
              {pqSortDir === 'desc' ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
              {pqSortDir === 'desc' ? 'Desc' : 'Asc'}
            </button>
            <select
              className="ck-input"
              style={{ width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={pqLaneFilter}
              onChange={(e) => setPqLaneFilter(e.target.value)}
            >
              <option value="all">All Lanes</option>
              {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            <select
              className="ck-input"
              style={{ width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={maxStaleHours}
              onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
            >
              <option value={100}>Hide stale &gt; 100h</option>
              <option value={200}>Hide stale &gt; 200h (Default)</option>
              <option value={168}>Hide stale &gt; 7d</option>
              <option value={720}>Hide stale &gt; 30d</option>
              <option value={0}>Show all ages</option>
            </select>
            {stalePriorityBags.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setShowStaleOnly((v) => !v)}
                  className={showStaleOnly ? 'ck-btn-primary' : 'ck-btn-secondary'}
                  style={{ fontSize: 11, ...(!showStaleOnly ? { borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' } : {}) }}
                >
                  {showStaleOnly ? 'Back to Active' : `${stalePriorityBags.length} Stale Hidden`}
                </button>
                {showStaleOnly && canEditOrdersBags && (
                  <button
                    type="button"
                    onClick={() => setConfirmStoreAction({ kind: 'bulk_free_stale', target: { count: stalePriorityBags.length } })}
                    className="ck-btn-danger"
                    style={{ fontSize: 11 }}
                  >
                    Free All {stalePriorityBags.length} Stale Bags
                  </button>
                )}
              </>
            )}
          </div>

          {visiblePriorityQueue.length === 0 ? (
            <div style={{ color: 'var(--ck-text-muted)', fontSize: 12, padding: 20, textAlign: 'center' }}>No bags match these filters.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {visiblePriorityQueue.map((b, idx) => {
                const lm = laneMeta(b.service_lane);
                const sm = stageMeta(b.bag_stage);
                return (
                  <div
                    key={b.id}
                    onClick={() => setOverrideTarget({ bag: b })}
                    style={{
                      border: b.isCancelledBag ? '1.5px solid var(--ck-danger-solid)' : b.priority_pinned ? '1.5px solid var(--ck-danger-border)' : b.isDelayed ? '1.5px solid var(--ck-warn-border)' : '1px solid var(--ck-border)',
                      background: b.isCancelledBag ? 'var(--ck-danger-soft)' : b.priority_pinned ? 'var(--ck-danger-soft)' : b.isDelayed ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)',
                      borderRadius: 12, padding: 12, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, cursor: 'pointer',
                    }}
                  >
                    {b.isCancelledBag && (
                      <div style={{ width: '100%', background: 'var(--ck-danger-solid)', color: '#fafafa', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontWeight: 900, letterSpacing: '0.02em', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={14} /> CANCELLED · DO NOT PROCESS
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 260px' }}>
                      <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, borderRadius: 8, background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 800, flexShrink: 0 }}>
                        #{idx + 1}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <strong className="tabular" style={{ fontFamily: 'monospace', fontSize: 14, color: 'var(--ck-text)' }}>{bagDisplayCode(b)}</strong>
                          <StatusPill
                            tone="blue"
                            size="xs"
                            label={b.slot_id ? `${b.slot_id} · ${lm.label}` : lm.label}
                          />
                          {b.priority_pinned && (
                            <StatusPill tone="warn" size="xs" label="Pinned" />
                          )}
                          {b.isDelayed ? (
                            <StatusPill tone="danger" size="xs" label={`Delayed +${Math.round(b.ageHours)}h`} />
                          ) : b.isAutoSla ? (
                            <StatusPill tone="danger" size="xs" label="SLA Alert" />
                          ) : b.isOverdueStart ? (
                            <StatusPill tone="warn" size="xs" label="Overdue Start" />
                          ) : b.allReady && b.totalCount > 0 ? (
                            <StatusPill tone="ok" size="xs" label={`${b.readyCount}/${b.totalCount} Ready`} />
                          ) : !b.priority_pinned ? (
                            <StatusPill tone="neutral" size="xs" label={sm.label} />
                          ) : null}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 3, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openCustomer({
                                userId: b._order?.userId || b._order?.uid || b.user_id || '',
                                name: b.current_customer_name || b._order?.userName || 'Customer',
                                phone: b._order?.userMobile || b._order?.phoneNumber || b.current_customer_phone || '',
                                address: b._order?.address || b.area_zone || '',
                                orderId: b.current_order_id || '',
                                order: b._order || null,
                              });
                            }}
                          >
                            {b.current_customer_name || 'Customer'}
                          </button>
                          {b.current_order_id ? (
                            <>
                              <span>·</span>
                              <button
                                type="button"
                                className="ck-link-btn tabular"
                                style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--ck-accent-2)' }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openOrderEditor(b.current_order_id);
                                }}
                              >
                                Order {bagOrderTag(b) || `#${String(b.current_order_id).slice(-6).toUpperCase()}`}
                              </button>
                            </>
                          ) : null}
                          <span>· Age {Math.round(b.ageHours)}h</span>
                        </div>
                      </div>
                    </div>
                    <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }} onClick={() => setOverrideTarget({ bag: b })}>
                        <Edit3 size={12} /> {canEditOrdersBags ? 'Edit Order / Bag' : 'Inspect'}
                      </button>
                      {canEditOrdersBags && (
                        <>
                          <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11 }} onClick={() => setMoveBagModal({ bag: b, slot: b.slot_id || '' })}>
                            <MoveRight size={12} /> Move
                          </button>
                          <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11 }} onClick={() => togglePinBag(b, !b.priority_pinned)}>
                            <Star size={12} /> {b.priority_pinned ? 'Unpin' : 'Pin Top'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. STORE ORDERS (Unprocessed & Ready for Delivery from andes_now_store) */}
      {section === 'orders' && (
        <div className="ck-bento" style={{ padding: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => setOrderView('unprocessed')} className={orderView === 'unprocessed' ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ fontSize: 12 }}>
                Unprocessed ({unprocessedOrders.length})
              </button>
              <button type="button" onClick={() => setOrderView('ready')} className={orderView === 'ready' ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ fontSize: 12 }}>
                Ready for Delivery ({readyOrders.length})
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="ck-input"
                style={{ width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={orderSortBy}
                onChange={(e) => setOrderSortBy(e.target.value)}
              >
                <option value="created">Sort: Created Time</option>
                <option value="orderNumber">Sort: Order #</option>
                <option value="customer">Sort: Customer</option>
                <option value="status">Sort: Status</option>
              </select>
              <button
                type="button"
                onClick={() => setOrderSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                className="ck-btn-secondary"
                style={{ padding: '7px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
              >
                {orderSortDir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                {orderSortDir === 'desc' ? 'Desc' : 'Asc'}
              </button>
              <select
                className="ck-input"
                style={{ width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={maxStaleHours}
                onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
              >
                <option value={100}>Hide stale &gt; 100h</option>
                <option value={168}>Hide stale &gt; 7d (168h)</option>
                <option value={200}>Hide stale &gt; 200h (Default)</option>
                <option value={720}>Hide stale &gt; 30d (720h)</option>
                <option value={0}>Show all ages</option>
              </select>
              {(staleOrdersCount > 0 || showStaleOnly) && (
                <button
                  type="button"
                  onClick={() => setShowStaleOnly((v) => !v)}
                  className={showStaleOnly ? 'ck-btn-primary' : 'ck-btn-secondary'}
                  style={{ fontSize: 11, ...(!showStaleOnly ? { borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' } : {}) }}
                >
                  {showStaleOnly ? 'Back to Active' : `${staleOrdersCount} Stale Hidden · Inspect`}
                </button>
              )}
              <input
                className="ck-input"
                style={{ maxWidth: 240 }}
                placeholder="Search order #, customer, phone..."
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {displayedOrders.length === 0 && <div style={{ color: 'var(--ck-text-muted)', fontSize: 12, padding: 12 }}>No orders in this list.</div>}
            {displayedOrders.map((o) => {
              const orderBags = bags.filter((b) => b.current_order_id === o.id);
              return (
                <div
                  key={o.id}
                  onClick={() => setOverrideTarget({ order: o, bag: orderBags[0] || null })}
                  className="ck-bento-interactive"
                  style={{ border: '1px solid var(--ck-border)', borderRadius: 12, padding: 12, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, alignItems: 'center', cursor: 'pointer', background: 'var(--ck-surface-2)' }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="ck-link-btn tabular"
                        style={{ fontSize: 14, fontWeight: 800, color: 'var(--ck-accent-2)' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openOrderEditor(o.id);
                        }}
                      >
                        #{o.globalOrderNumber || o.id.slice(0, 8)}
                      </button>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontWeight: 700, fontSize: 13, color: 'var(--ck-text)' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openCustomer({
                            userId: o.userId || o.uid || '',
                            name: o.userName || o.customerName || 'Customer',
                            phone: o.userMobile || o.phone || o.phoneNumber || '',
                            address: o.address || '',
                            orderId: o.id,
                            order: o,
                          });
                        }}
                      >
                        {o.userName || 'Customer'}
                      </button>
                      <StatusPill status={o.status} size="xs" />
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 3 }}>
                      {maskPhone(o.phone, showRawPhone) || '—'} · {o.address || 'Pune'} · Created {fmtDate(o.createdAt)}
                    </div>
                    {orderBags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        {orderBags.map((b) => (
                          <span key={b.id} className="ck-pill ck-pill-xs ck-pill-blue" style={{ fontFamily: 'monospace' }}>
                            {bagDisplayCode(b)}{b.slot_id ? ` @ ${b.slot_id}` : ''} · {laneMeta(b.service_lane).label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }} onClick={() => setOverrideTarget({ order: o, bag: orderBags[0] || null })}>
                      <Edit3 size={12} /> {canEditOrdersBags ? 'Edit Order / Bag' : 'Inspect'}
                    </button>
                    {canEditOrdersBags && orderBags.map((b) => (
                      <button key={b.id} type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11 }} onClick={() => togglePinBag(b, !b.priority_pinned)}>
                        <Star size={12} /> {b.priority_pinned ? 'Unpin' : `Pin ${bagDisplayCode(b)}`}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. SCAN / LOOKUP BAG & MANAGER OVERRIDE */}
      {section === 'scan' && (
        <div className="ck-bento" style={{ padding: 16 }}>
          <div
            style={{
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border-strong)',
              color: 'var(--ck-text)',
              borderRadius: 14,
              padding: 20,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ck-text)' }}>Universal Bag Lookup &amp; Dossier</div>
                <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 3 }}>
                  Use your phone camera, scan with a USB/Bluetooth barcode gun, or enter a 4-char code (e.g. 3DXY) / legacy ID.
                </div>
              </div>
              <StatusPill tone="blue" size="xs" label="HID + Camera Ready" />
            </div>
            <form
              onSubmit={(e) => { e.preventDefault(); submitScanLookup(scanInput); }}
              style={{ display: 'flex', gap: 8, maxWidth: 640, marginTop: 14, flexWrap: 'wrap' }}
            >
              <input
                ref={scanInputRef}
                className="ck-input"
                style={{ flex: '1 1 240px', fontFamily: 'ui-monospace, monospace', fontWeight: 700, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface)' }}
                placeholder="Scan QR/barcode or enter Bag ID..."
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                autoFocus
              />
              {onOpenCameraScanner && (
                <button
                  type="button"
                  className="ck-btn-primary"
                  onClick={() => onOpenCameraScanner()}
                >
                  <Camera size={15} /> Open Camera Scanner
                </button>
              )}
              <button type="submit" className="ck-btn-secondary">
                <Search size={14} /> Lookup Bag
              </button>
              {lookedUpBagId && (
                <button
                  type="button"
                  className="ck-btn-ghost"
                  onClick={() => { setLookedUpBagId(''); setScanInput(''); setShowCustomerHover(false); scanInputRef.current?.focus(); }}
                >
                  Clear
                </button>
              )}
            </form>
          </div>

          {lookedUpBagId && !lookedUpBag && (
            <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 700 }}>
              No bag found matching &ldquo;{lookedUpBagId}&rdquo;. Scanner input is cleared and ready for your next scan.
            </div>
          )}

          {lookedUpBag && (
            <div style={{ marginTop: 16, border: '1px solid var(--ck-accent-border)', borderRadius: 16, padding: 16, background: 'var(--ck-surface-2)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 22, fontFamily: 'monospace', fontWeight: 900, color: 'var(--ck-text)' }}>{bagDisplayCode(lookedUpBag)}</span>
                    <span style={{ fontSize: 11, fontWeight: 800, background: laneMeta(lookedUpBag.service_lane).color, color: '#fafafa', padding: '3px 8px', borderRadius: 6 }}>
                      {laneMeta(lookedUpBag.service_lane).label}
                    </span>
                    <span className="ck-pill ck-pill-xs ck-pill-blue">{stageMeta(lookedUpBag.bag_stage).label}</span>
                    {lookedUpBag.slot_id && (
                      <span className="ck-pill ck-pill-xs ck-pill-sky" style={{ fontFamily: 'monospace' }}>
                        Rack {lookedUpBag.slot_id}
                      </span>
                    )}
                    {lookedUpBag.priority_pinned && (
                      <span className="ck-pill ck-pill-xs ck-pill-danger">
                        PINNED PRIORITY
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                    <div
                      className="sv-popover-wrap"
                      onMouseEnter={handleHoverCustomer}
                      onMouseLeave={() => setShowCustomerHover(false)}
                    >
                      <button
                        type="button"
                        onClick={openBagCustomerDrawer}
                        className="ck-btn-secondary"
                        style={{ borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', padding: '5px 10px', fontSize: 13 }}
                      >
                        <User size={14} />
                        {lookedUpOrder?.userName || lookedUpOrder?.customerName || lookedUpBag.current_customer_name || 'Unassigned / Free Bag (Keep in Crate 1 or 2)'}
                        <ExternalLink size={12} />
                      </button>
                      {showCustomerHover && (lookedUpOrder || lookedUpBag.current_customer_name) && (
                        <div
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 'calc(100% + 6px)',
                            zIndex: 9680,
                            width: 280,
                            background: 'var(--ck-surface)',
                            color: 'var(--ck-text)',
                            border: '1px solid var(--ck-border-strong)',
                            borderRadius: 12,
                            padding: 12,
                            boxShadow: 'var(--ck-shadow-lg)',
                            fontSize: 12,
                            lineHeight: 1.45,
                            pointerEvents: 'none',
                          }}
                        >
                          <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--ck-accent-2)', marginBottom: 4 }}>
                            {lookedUpOrder?.userName || lookedUpOrder?.customerName || lookedUpBag.current_customer_name}
                          </div>
                          {hoverPreview?.loading ? (
                            <div style={{ color: 'var(--ck-text-dim)', fontSize: 11 }}>Loading customer snapshot…</div>
                          ) : (
                            <>
                              {(hoverPreview?.profile?.phone || lookedUpOrder?.phone) && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, color: 'var(--ck-text-dim)' }}>
                                  <Phone size={11} style={{ color: 'var(--ck-accent-2)' }} /> {maskPhone(hoverPreview?.profile?.phone || lookedUpOrder?.phone, showRawPhone)}
                                </div>
                              )}
                              {hoverPreview?.wallet && (
                                <div style={{ marginTop: 4 }}>
                                  Wallet: <strong>₹{Number(hoverPreview.wallet.balance ?? hoverPreview.wallet.totalBalance ?? 0).toLocaleString('en-IN')}</strong>
                                </div>
                              )}
                              {hoverPreview?.profile?.subscriptionStatus && (
                                <div style={{ marginTop: 4, color: 'var(--ck-accent-2)' }}>
                                  Plan: <strong>{hoverPreview.profile.subscriptionPlanName || hoverPreview.profile.subscriptionStatus}</strong>
                                </div>
                              )}
                              {(lookedUpOrder?.address || hoverPreview?.profile?.defaultAddress) && (
                                <div style={{ marginTop: 4, color: 'var(--ck-text-dim)', fontSize: 11 }}>
                                  {lookedUpOrder?.address || hoverPreview?.profile?.defaultAddress}
                                </div>
                              )}
                              <div style={{ marginTop: 6, fontSize: 10, color: 'var(--ck-accent-2)' }}>Click name to open full Customer Drawer</div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    {lookedUpBag.current_order_id && (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <button
                          type="button"
                          onClick={() => openOrderEditor(lookedUpOrder?.id || lookedUpBag.current_order_id)}
                          className="ck-btn-secondary"
                          style={{ borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', padding: '5px 10px', fontSize: 12, fontFamily: 'monospace' }}
                          title="Open Order Workbench"
                        >
                          <ExternalLink size={12} />
                          Order {lookedUpOrder?.globalOrderNumber || lookedUpBag.order_number ? `#${lookedUpOrder?.globalOrderNumber || lookedUpBag.order_number}` : 'Details'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setScanOrderExpanded((v) => !v)}
                          className="ck-btn-secondary"
                          style={{ padding: '5px 9px', fontSize: 11.5 }}
                          title="Click to toggle Order Contents & All Linked Bags"
                        >
                          <Layers size={12} />
                          {lookedUpLinkedBags.length > 0 ? `${lookedUpLinkedBags.length} bag${lookedUpLinkedBags.length === 1 ? '' : 's'}` : 'Contents'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="jb-actions">
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ padding: '5px 10px', fontSize: 11.5, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                    onClick={() => setOverrideTarget({ bag: lookedUpBag, order: lookedUpOrder })}
                  >
                    <Edit3 size={13} /> {canEditOrdersBags ? 'Full Override' : 'Inspect'}
                  </button>
                  {canEditOrdersBags && !bagIsInCirculation(lookedUpBag) && !lookedUpBag.retired_legacy_bag && (
                    <>
                      <button
                        type="button"
                        className="ck-btn-secondary"
                        style={{ padding: '5px 10px', fontSize: 11.5, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
                        onClick={() => setOverrideTarget({ bag: lookedUpBag, initialBagOpMode: 'move_order' })}
                      >
                        <Layers size={13} /> Assign Order
                      </button>
                      {onOpenCreateOrder && (
                        <button
                          type="button"
                          className="ck-btn-primary"
                          style={{ padding: '5px 10px', fontSize: 11.5 }}
                          onClick={() => onOpenCreateOrder({ initialBag: lookedUpBag, bags, slots })}
                        >
                          <Plus size={13} /> Create Order
                        </button>
                      )}
                    </>
                  )}
                  {(lookedUpBag.pending_short_code || lookedUpBag.short_code || isShortCode(lookedUpBag.id)) && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5 }}
                      onClick={() => setStickerModal([lookedUpBag])}
                    >
                      <Printer size={13} /> Print QR
                    </button>
                  )}
                  {canEditOrdersBags && bagIsInCirculation(lookedUpBag) && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5, borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' }}
                      onClick={() => setConfirmStoreAction({ kind: 'free_bag', target: lookedUpBag })}
                    >
                      <Unlink size={13} /> Force Free
                    </button>
                  )}
                  {canDeleteBags && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11.5, borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)' }}
                      disabled={bagIsInCirculation(lookedUpBag)}
                      title={bagIsInCirculation(lookedUpBag) ? 'Force Free this bag before deleting' : 'Delete Bag'}
                      onClick={() => deleteBag(lookedUpBag)}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  )}
                  {canEditOrdersBags && (
                    <>
                      <select
                        value={lookedUpBag.bag_stage || 'at_store_intake'}
                        onChange={(e) => overrideBagStage(lookedUpBag, e.target.value)}
                        className="ck-input"
                        style={{ width: 'auto', fontWeight: 700, padding: '5px 10px', fontSize: 11.5 }}
                      >
                        {BAG_STAGES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                      </select>
                      <select
                        value={lookedUpBag.service_lane || 'wash_fold'}
                        onChange={(e) => overrideBagLane(lookedUpBag, e.target.value)}
                        className="ck-input"
                        style={{ width: 'auto', fontWeight: 700, padding: '5px 10px', fontSize: 11.5 }}
                      >
                        {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                      </select>
                      <button
                        type="button"
                        className="ck-btn-secondary"
                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                        onClick={() => setMoveBagModal({ bag: lookedUpBag, slot: lookedUpBag.slot_id || '' })}
                      >
                        <MoveRight size={13} /> Move Rack
                      </button>
                      <button type="button" className="ck-btn-secondary" style={{ padding: '5px 10px', fontSize: 11.5 }} onClick={() => togglePinBag(lookedUpBag, !lookedUpBag.priority_pinned)}>
                        <Star size={13} /> {lookedUpBag.priority_pinned ? 'Unpin' : 'Pin Priority'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="sv-dossier-grid">
                <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: '12px 14px' }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>Order &amp; Schedule</div>
                  {lookedUpOrder ? (() => {
                    const pm = getOrderPartialMeta(lookedUpOrder);
                    return (
                      <div style={{ fontSize: 12, color: 'var(--ck-text)', marginTop: 6, lineHeight: 1.55 }}>
                        <div>Status: <strong>{pm.partReadyLabel || lookedUpOrder.status || '—'}</strong></div>
                        {lookedUpOrder.zoneStatus && <div>Zone: <strong>{lookedUpOrder.zoneStatus}</strong></div>}
                        <div>Pickup / Date: <strong>{fmtDate(lookedUpOrder.pickupDate || lookedUpOrder.createdAt)}</strong></div>
                        <div>Amount: <strong>₹{Number(lookedUpOrder.totalCost || lookedUpOrder.totalAmount || 0).toLocaleString('en-IN')}</strong> · {pm.moneySplitLabel || lookedUpOrder.paymentStatus || lookedUpOrder.paymentMethod || '—'}</div>
                      </div>
                    );
                  })() : (
                    <div style={{ fontSize: 12, color: lookedUpBag.awaiting_crate_return ? 'var(--ck-warn)' : 'var(--ck-text-muted)', fontWeight: lookedUpBag.awaiting_crate_return ? 700 : 400, marginTop: 6 }}>
                      {lookedUpBag.awaiting_crate_return
                        ? `Delivered on #${lookedUpBag.last_delivered_order_number || lookedUpBag.last_delivered_order_id || 'order'} · put in a crate (CR1 / CR2).`
                        : 'No active order linked — keep empty bag in Crate 1 (CR1) or Crate 2 (CR2).'}
                    </div>
                  )}
                </div>

                <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: '12px 14px' }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>Customer &amp; Address</div>
                  <div style={{ fontSize: 12, color: 'var(--ck-text)', marginTop: 6, lineHeight: 1.55 }}>
                    <div>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                        onClick={openBagCustomerDrawer}
                      >
                        {lookedUpOrder?.userName || lookedUpOrder?.customerName || lookedUpBag.current_customer_name || '—'}
                      </button>
                    </div>
                    {(lookedUpOrder?.phone || lookedUpOrder?.customerPhone) && <div>Phone: {maskPhone(lookedUpOrder.phone || lookedUpOrder.customerPhone, showRawPhone)}</div>}
                    <div style={{ color: 'var(--ck-text-dim)' }}>{lookedUpOrder?.address || lookedUpOrder?.customerAddress || lookedUpBag.area_zone || 'No address on file'}</div>
                  </div>
                </div>

                <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: '12px 14px' }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>Riders &amp; Bag State</div>
                  <div style={{ fontSize: 12, color: 'var(--ck-text)', marginTop: 6, lineHeight: 1.55 }}>
                    <div>
                      Pickup Rider:{' '}
                      {lookedUpOrder?.riderId ? (
                        <button type="button" className="ck-link-btn" style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }} onClick={() => openRider(lookedUpOrder.riderId)}>
                          {lookedUpOrder.riderName || lookedUpOrder.riderId}
                        </button>
                      ) : <strong>—</strong>}
                    </div>
                    <div>
                      Delivery Rider:{' '}
                      {lookedUpOrder?.deliveryRiderId ? (
                        <button type="button" className="ck-link-btn" style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }} onClick={() => openRider(lookedUpOrder.deliveryRiderId)}>
                          {lookedUpOrder.deliveryRiderName || lookedUpOrder.deliveryRiderId}
                        </button>
                      ) : <strong>—</strong>}
                    </div>
                    <div>Assigned Worker: <strong>{lookedUpBag.assigned_worker_name || lookedUpBag.assigned_worker_id || 'Unassigned'}</strong></div>
                    <div>
                      Bag Pieces / Status:{' '}
                      <strong>
                        {lookedUpBag.cloth_count ?? lookedUpBag.cloth_count_verified ?? lookedUpBag.verified_cloth_count ?? '—'} pcs · {lookedUpBag.status || '—'}
                      </strong>
                    </div>
                    {lookedUpBag.latest_bag_note && (
                      <div style={{ marginTop: 4, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 6, padding: '3px 7px', fontSize: 11, color: 'var(--ck-accent-2)', fontWeight: 600 }}>
                        Note ({lookedUpBag.latest_bag_note_role || 'staff'}): {lookedUpBag.latest_bag_note}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {lookedUpOrder && (
                <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {scanOrderExpanded && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, padding: 12, borderRadius: 12, border: '1px solid var(--ck-border)', background: 'var(--ck-surface)' }}>
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>
                            Order Contents ({lookedUpOrderContents.totalPieces || 0} pcs{lookedUpOrderContents.weightKg > 0 ? ` · ${lookedUpOrderContents.weightKg} kg` : ''})
                          </span>
                          <button
                            type="button"
                            className="ck-btn-secondary"
                            style={{ padding: '2px 8px', fontSize: 10.5, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
                            onClick={() => setOverrideTarget({ bag: lookedUpBag, order: lookedUpOrder })}
                          >
                            Full Order Sheet
                          </button>
                        </div>
                        {lookedUpOrderContents.lines.length === 0 ? (
                          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>No itemized lines stored on this order.</div>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 150, overflowY: 'auto' }}>
                            {lookedUpOrderContents.lines.map((line, i) => (
                              <div key={`${line.label}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 8, padding: '4px 8px', fontSize: 11.5 }}>
                                <span style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                                  {line.label}{line.note ? ` (${line.note})` : ''}
                                </span>
                                <span className="tabular" style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                                  {line.kg > 0 ? `${line.kg} kg` : ''}{line.kg > 0 && line.qty > 0 ? ' · ' : ''}{line.qty > 0 ? `×${line.qty}` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {lookedUpOrderContents.notes && (
                          <div style={{ marginTop: 6, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 7, padding: '4px 8px', fontSize: 11, color: 'var(--ck-warn)', fontWeight: 600 }}>
                            Note: {lookedUpOrderContents.notes}
                          </div>
                        )}
                      </div>

                      <div>
                        <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-violet)', textTransform: 'uppercase', marginBottom: 6 }}>
                          All Bags Linked to This Order ({lookedUpLinkedBags.length})
                        </div>
                        {lookedUpLinkedBags.length === 0 ? (
                          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>Only this bag is currently linked.</div>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {lookedUpLinkedBags.map((lb) => {
                              const isCur = lb.id === lookedUpBag.id;
                              return (
                                <button
                                  key={lb.id}
                                  type="button"
                                  disabled={isCur}
                                  onClick={() => { setLookedUpBagId(lb.displayCode); setScanInput(lb.displayCode); }}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 9px', borderRadius: 8,
                                    border: `1px solid ${isCur ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                    background: isCur ? 'var(--ck-accent)' : 'var(--ck-surface-2)',
                                    color: isCur ? '#fafafa' : 'var(--ck-text)',
                                    fontSize: 11, fontWeight: 700, cursor: isCur ? 'default' : 'pointer',
                                  }}
                                >
                                  <span style={{ fontFamily: 'monospace', fontWeight: 800 }}>{lb.displayCode}</span>
                                  {lb.service && <span style={{ opacity: 0.85 }}>· {lb.service}</span>}
                                  {lb.clothCount != null && (
                                    <span style={{ fontSize: 10, fontWeight: 700, background: isCur ? 'rgba(255,255,255,0.2)' : 'var(--ck-accent-soft)', color: isCur ? '#fafafa' : 'var(--ck-accent-2)', padding: '1px 5px', borderRadius: 4 }}>
                                      {lb.clothCount} pcs
                                    </span>
                                  )}
                                  {lb.slot_id && (
                                    <span style={{ fontFamily: 'monospace', fontSize: 10, background: isCur ? 'rgba(255,255,255,0.18)' : 'var(--ck-accent-soft)', color: isCur ? '#fafafa' : 'var(--ck-accent-2)', padding: '1px 5px', borderRadius: 4 }}>
                                      {lb.slot_id}
                                    </span>
                                  )}
                                  {lb.stageLabel && <span style={{ fontSize: 10, opacity: 0.85 }}>{lb.stageLabel}</span>}
                                  {isCur && <span style={{ fontSize: 9.5, fontWeight: 900, background: 'rgba(0,0,0,0.28)', color: '#fafafa', padding: '1px 5px', borderRadius: 4 }}>THIS</span>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. JUTE BAGS & EDITABLE QR STICKERS */}
      {section === 'bags' && (
        <div className="ck-bento" style={{ padding: 0, overflow: 'hidden' }}>
          {/* Single Clickable 6-Cell Hairline KPI Filter Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(132px, 1fr))',
              gap: 1,
              background: 'var(--ck-border)',
              borderBottom: '1px solid var(--ck-border)',
            }}
          >
            {[
              ['all', 'All Active Bags', bagCounts.all, 'ck-dot-blue'],
              ['circulation', 'In Circulation', bagCounts.circulation, 'ck-dot-amber'],
              ['free', 'Free / Empty', bagCounts.free, 'ck-dot-ok'],
              ['migrated', '4-Char Active', bagCounts.migrated, 'ck-dot-blue'],
              ['pending', 'Pending Paste', bagCounts.pending, 'ck-dot-violet'],
              ['legacy', 'Legacy Bags', bagCounts.legacy, 'ck-dot-neutral'],
            ].map(([id, label, count, dot]) => {
              const active = bagFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setBagFilter(id)}
                  style={{
                    textAlign: 'left',
                    padding: '11px 14px',
                    cursor: 'pointer',
                    border: 'none',
                    borderBottom: `2px solid ${active ? 'var(--ck-accent)' : 'transparent'}`,
                    background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                    color: 'var(--ck-text)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 600, color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }}>
                    <span className={`ck-dot ${dot}`} />
                    {label}
                  </div>
                  <div className="tabular" style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.2, marginTop: 3, color: active ? 'var(--ck-accent-2)' : 'var(--ck-text)' }}>{count}</div>
                </button>
              );
            })}
          </div>

          <div style={{ padding: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, marginBottom: 12, alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <form onSubmit={handleScanBagSubmit} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  ref={bagSearchInputRef}
                  className="ck-input"
                  style={{ width: 220, height: 34, fontFamily: 'ui-monospace, monospace', fontWeight: 600, padding: '0 10px' }}
                  placeholder="Scan or search bag code..."
                  value={bagSearch}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setBagSearch(e.target.value)}
                />
              </form>
              {onOpenCameraScanner && (
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ height: 34, padding: '0 10px', fontSize: 11.5, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                  onClick={() => onOpenCameraScanner()}
                >
                  <Camera size={13} /> Camera
                </button>
              )}
              <select
                className="ck-input"
                style={{ width: 'auto', height: 34, fontSize: 12, fontWeight: 600, padding: '0 9px' }}
                value={bagSortBy}
                onChange={(e) => setBagSortBy(e.target.value)}
              >
                <option value="code">Sort: Bag Code</option>
                <option value="slot">Sort: Rack</option>
                <option value="age">Sort: Age (hrs)</option>
                <option value="customer">Sort: Customer</option>
              </select>
              <button
                type="button"
                onClick={() => setBagSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="ck-btn-secondary"
                style={{ height: 34, padding: '0 9px', fontSize: 11.5 }}
              >
                {bagSortDir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                {bagSortDir === 'desc' ? 'Desc' : 'Asc'}
              </button>
              <select
                className="ck-input"
                style={{ width: 'auto', height: 34, fontSize: 12, fontWeight: 600, padding: '0 9px' }}
                value={maxStaleHours}
                onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
              >
                <option value={100}>Hide stale &gt; 100h</option>
                <option value={168}>Hide stale &gt; 7d (168h)</option>
                <option value={200}>Hide stale &gt; 200h (Default)</option>
                <option value={720}>Hide stale &gt; 30d (720h)</option>
                <option value={0}>Show all ages</option>
              </select>
              {(staleBagsCount > 0 || showStaleOnly) && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowStaleOnly((v) => !v)}
                    className={showStaleOnly ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ height: 34, padding: '0 10px', fontSize: 11, ...(!showStaleOnly ? { borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' } : {}) }}
                  >
                    {showStaleOnly ? 'Back to Active' : `${staleBagsCount} Stale Hidden`}
                  </button>
                  {showStaleOnly && canEditOrdersBags && stalePriorityBags.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setConfirmStoreAction({ kind: 'bulk_free_stale', target: { count: stalePriorityBags.length } })}
                      className="ck-btn-danger"
                      style={{ height: 34, padding: '0 11px', fontSize: 11 }}
                    >
                      Free All {stalePriorityBags.length} Stale
                    </button>
                  )}
                </>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {canManageBagQrs && (
                <>
                  <button
                    type="button"
                    onClick={() => setScanAutoPaste((v) => !v)}
                    className={scanAutoPaste ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ height: 34, padding: '0 10px', fontSize: 11 }}
                    title="When ON, scanning a Pending Paste QR immediately activates it with a 3.5s Undo toast"
                  >
                    Auto-Paste: {scanAutoPaste ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    className="ck-btn-primary"
                    style={{ height: 34, padding: '0 11px', fontSize: 11.5 }}
                    onClick={quickCreateAndPrintOne}
                  >
                    <Printer size={13} /> + Create &amp; Print 1 QR
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setDimsSavedMsg('');
                  setDimsErr('');
                  setShowDimSettings((v) => !v);
                }}
                className={showDimSettings ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{ height: 34, padding: '0 11px', fontSize: 11 }}
              >
                <SlidersHorizontal size={12} /> {printDims.widthMm}×{printDims.heightMm} mm
              </button>
              {selectedBagIds.size > 0 && (
                <button
                  type="button"
                  className="ck-btn-primary"
                  style={{ height: 34, padding: '0 11px', fontSize: 11.5 }}
                  onClick={() => {
                    const list = bags.filter((b) => selectedBagIds.has(b.id) && (b.pending_short_code || b.short_code || isShortCode(b.id)));
                    if (!list.length) { consoleNotify.warn('Generate a 4-char QR on at least one selected bag first.'); return; }
                    setStickerModal(list);
                  }}
                >
                  <Printer size={13} /> Print ({selectedBagIds.size})
                </button>
              )}
              {canManageBagQrs && (
                <button type="button" className="ck-btn-secondary" style={{ height: 34, padding: '0 10px', fontSize: 11.5 }} onClick={addNewBag}>
                  <Plus size={13} /> Batch
                </button>
              )}
            </div>
          </div>

          {(undoToast || scanNotice) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {undoToast && (
                <div style={{ flex: 1, minWidth: 260, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-text)', fontSize: 12, fontWeight: 700 }}>
                  <span>Activated QR <strong style={{ color: 'var(--ck-accent-2)' }}>{undoToast.prevCode}</strong> as Pasted!</span>
                  <button
                    type="button"
                    onClick={() => undoConfirmPasted(undoToast.bag, undoToast.prevCode)}
                    className="ck-btn-secondary"
                    style={{ borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', borderRadius: 7, padding: '3px 10px', fontSize: 11 }}
                  >
                    Undo (3.5s)
                  </button>
                </div>
              )}
              {scanNotice && (
                <div
                  style={{
                    flex: 1,
                    minWidth: 240,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 700,
                    border: `1px solid ${scanNotice.type === 'rose' ? 'var(--ck-danger-border)' : scanNotice.type === 'amber' ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}`,
                    background: scanNotice.type === 'rose' ? 'var(--ck-danger-soft)' : scanNotice.type === 'amber' ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)',
                    color: scanNotice.type === 'rose' ? 'var(--ck-danger)' : scanNotice.type === 'amber' ? 'var(--ck-warn)' : 'var(--ck-accent-2)',
                  }}
                >
                  <span>{scanNotice.text}</span>
                  <button type="button" onClick={() => setScanNotice(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', fontWeight: 900, color: 'inherit' }}>×</button>
                </div>
              )}
            </div>
          )}

          {replacingOldBag && canManageBagQrs && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!replaceNewCode.trim()) return;
                const canonicalId = await replaceOldBagWithNewCode(replacingOldBag, replaceNewCode);
                if (canonicalId) {
                  setReplacingOldBag(null);
                  setReplaceNewCode('');
                }
              }}
              style={{
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
                padding: '10px 12px', marginBottom: 12, borderRadius: 12,
                border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', fontSize: 12,
              }}
            >
              <strong style={{ color: 'var(--ck-warn)' }}>
                Replacing Old <span style={{ fontFamily: 'monospace', textDecoration: 'underline' }}>{replacingOldBag.id}</span> &rarr; New 4-Char QR:
              </strong>
              <input
                autoFocus
                className="ck-input"
                style={{ flex: '1 1 180px', fontFamily: 'monospace', fontWeight: 800, textTransform: 'uppercase' }}
                placeholder="Scan or type new code (e.g. K7M2)..."
                value={replaceNewCode}
                onChange={(e) => setReplaceNewCode(e.target.value.toUpperCase())}
              />
              <button type="submit" className="ck-btn-primary" disabled={!replaceNewCode.trim()}>
                Link &amp; Replace
              </button>
              <button
                type="button"
                className="ck-btn-secondary"
                onClick={() => { setReplacingOldBag(null); setReplaceNewCode(''); }}
              >
                Cancel
              </button>
            </form>
          )}

          {(() => {
            const scannedBag = scannedBagRowId ? bags.find((b) => b.id === scannedBagRowId) : null;
            if (!scannedBag) return null;
            const scInCirc = bagIsInCirculation(scannedBag);
            const scPending = !scannedBag.pasted_confirmed_at ? scannedBag.pending_short_code : null;
            const scPrintable = scPending || (isShortCode(scannedBag.id) ? scannedBag.id : scannedBag.short_code);
            return (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  borderRadius: 14,
                  border: '1.5px solid var(--ck-accent)',
                  background: 'var(--ck-surface-2)',
                  padding: '12px 14px',
                  marginBottom: 12,
                  color: 'var(--ck-text)',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                  <span style={{ borderRadius: 8, background: 'var(--ck-accent)', color: '#fafafa', padding: '5px 10px', fontFamily: 'monospace', fontSize: 14, fontWeight: 800 }}>
                    {bagDisplayCode(scannedBag)}
                  </span>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--ck-text)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                      {scInCirc ? (() => {
                        const scOrdId = String(scannedBag.current_order_id || '').trim();
                        const scOrd = scOrdId ? ordersByIdMap.get(scOrdId) || null : null;
                        return (
                          <>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 800, color: 'var(--ck-text)' }}
                              onClick={() => openCustomer({
                                userId: scOrd?.userId || scOrd?.uid || scannedBag.user_id || '',
                                name: scannedBag.current_customer_name || scOrd?.userName || 'Customer',
                                phone: scOrd?.userMobile || scannedBag.current_customer_phone || '',
                                address: scOrd?.address || scannedBag.area_zone || '',
                                orderId: scOrdId,
                                order: scOrd,
                              })}
                            >
                              {scannedBag.current_customer_name || 'Customer'}
                            </button>
                            <span>·</span>
                            {scOrdId ? (
                              <button
                                type="button"
                                className="ck-link-btn tabular"
                                style={{ fontWeight: 800, color: 'var(--ck-accent-2)', fontFamily: 'monospace' }}
                                onClick={() => openOrderEditor(scOrdId)}
                              >
                                Order {bagOrderTag(scannedBag) || `#${scOrdId.slice(-6).toUpperCase()}`}
                              </button>
                            ) : <span>Unlinked Order</span>}
                          </>
                        );
                      })() : (scannedBag.awaiting_crate_return
                        ? `Delivered on #${scannedBag.last_delivered_order_number || scannedBag.last_delivered_order_id || 'order'} · put in a crate (CR1 / CR2)`
                        : 'Free / Unassigned Bag — Keep in Crate 1 (CR1) or Crate 2 (CR2)')}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ck-accent-2)', marginTop: 2 }}>
                      {scannedBag.slot_id
                        ? `Rack ${scannedBag.slot_id}`
                        : scInCirc
                          ? 'No rack'
                          : 'Crate 1 (CR1) / Crate 2 (CR2)'}
                      {' · '}
                      {scannedBag.pasted_confirmed_at
                        ? 'Pasted & Active'
                        : scPending
                          ? `Pending Paste (${scPending})`
                          : 'Legacy QR'}
                      {scannedBag.bag_stage ? ` · ${stageMeta(scannedBag.bag_stage).label}` : ''}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="ck-btn-primary"
                    style={{ padding: '5px 10px', fontSize: 11 }}
                    onClick={() => setOverrideTarget({ bag: scannedBag })}
                  >
                    <Edit3 size={12} /> {canEditOrdersBags ? 'Inspect / Edit' : 'Inspect'}
                  </button>
                  {canEditOrdersBags && !scInCirc && !scannedBag.retired_legacy_bag && (
                    <>
                      <button
                        type="button"
                        className="ck-btn-secondary"
                        style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)' }}
                        onClick={() => setOverrideTarget({ bag: scannedBag, initialBagOpMode: 'move_order' })}
                      >
                        <Layers size={12} /> Assign Order
                      </button>
                      {onOpenCreateOrder && (
                        <button
                          type="button"
                          className="ck-btn-secondary"
                          style={{ padding: '5px 10px', fontSize: 11 }}
                          onClick={() => onOpenCreateOrder({ initialBag: scannedBag, bags, slots })}
                        >
                          <Plus size={12} /> Create Order
                        </button>
                      )}
                    </>
                  )}
                  {scPrintable && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11 }}
                      onClick={() => setStickerModal([scannedBag])}
                    >
                      <Printer size={12} /> Print QR
                    </button>
                  )}
                  {canManageBagQrs && scPending && (
                    <button
                      type="button"
                      className="ck-btn-primary"
                      style={{ padding: '5px 10px', fontSize: 11 }}
                      onClick={() => confirmPasted(scannedBag)}
                    >
                      <CheckCircle2 size={12} /> Mark Pasted
                    </button>
                  )}
                  {canEditOrdersBags && scInCirc && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' }}
                      onClick={() => setConfirmStoreAction({ kind: 'free_bag', target: scannedBag })}
                    >
                      <Unlink size={12} /> Force Free
                    </button>
                  )}
                  {canDeleteBags && !scInCirc && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: 11, borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)' }}
                      onClick={() => deleteBag(scannedBag)}
                    >
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setScannedBagRowId('')}
                    aria-label="Close scanned bag strip"
                    className="ck-btn-ghost"
                    style={{ borderRadius: 7, padding: '4px 7px' }}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            );
          })()}

          {showDimSettings && (
            <div style={{ marginBottom: 14, padding: 14, borderRadius: 12, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, paddingBottom: 10, borderBottom: '1px solid var(--ck-border)' }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--ck-text)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Default Print Dimensions (Saved to Your Profile)
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                    Starts at 60 × 60 mm (1 mm margin). Saved changes stay active for {auth.currentUser?.email || 'your account'} whenever you log back in.
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {QR_PRINT_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setDraftW(p.widthMm);
                        setDraftH(p.heightMm);
                        setDraftM(p.marginMm);
                        setDimsSavedMsg('');
                      }}
                      className="ck-btn-secondary"
                      style={{ padding: '4px 9px', borderRadius: 7, fontSize: 11 }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10, marginTop: 10 }}>
                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase', width: 96 }}>
                  Width (mm)
                  <input
                    className="ck-input tabular"
                    type="number"
                    step="0.5"
                    min={QR_PRINT_MIN_MM}
                    max={QR_PRINT_MAX_MM}
                    value={draftW}
                    onChange={(e) => { setDraftW(e.target.value); setDimsSavedMsg(''); }}
                    style={{ marginTop: 4, fontWeight: 700 }}
                  />
                </label>
                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase', width: 96 }}>
                  Height (mm)
                  <input
                    className="ck-input tabular"
                    type="number"
                    step="0.5"
                    min={QR_PRINT_MIN_MM}
                    max={QR_PRINT_MAX_MM}
                    value={draftH}
                    onChange={(e) => { setDraftH(e.target.value); setDimsSavedMsg(''); }}
                    style={{ marginTop: 4, fontWeight: 700 }}
                  />
                </label>
                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase', width: 96 }}>
                  Margin (mm)
                  <input
                    className="ck-input tabular"
                    type="number"
                    step="0.5"
                    min={0}
                    max={10}
                    value={draftM}
                    onChange={(e) => { setDraftM(e.target.value); setDimsSavedMsg(''); }}
                    style={{ marginTop: 4, fontWeight: 700 }}
                  />
                </label>
                <button
                  type="button"
                  disabled={savingDims}
                  onClick={() => handleSaveDefaultDims(DEFAULT_QR_PRINT_DIMS)}
                  className="ck-btn-secondary"
                >
                  <RotateCcw size={12} /> Reset 60×60 mm
                </button>
                <button
                  type="button"
                  disabled={savingDims}
                  className="ck-btn-primary"
                  onClick={() => handleSaveDefaultDims()}
                >
                  {savingDims ? 'Saving...' : 'Save as My Default'}
                </button>
              </div>
              {dimsSavedMsg && (
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                  <CheckCircle2 size={14} /> {dimsSavedMsg}
                </div>
              )}
              {dimsErr && (
                <div style={{ marginTop: 8, fontSize: 12, fontWeight: 700, color: 'var(--ck-danger)' }}>{dimsErr}</div>
              )}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '6px 10px', marginBottom: 8, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={filteredBags.length > 0 && filteredBags.every((b) => selectedBagIds.has(b.id))}
                onChange={() => {
                  const allSelected = filteredBags.length > 0 && filteredBags.every((b) => selectedBagIds.has(b.id));
                  setSelectedBagIds((prev) => {
                    const next = new Set(prev);
                    if (allSelected) {
                      filteredBags.forEach((b) => next.delete(b.id));
                    } else {
                      filteredBags.forEach((b) => next.add(b.id));
                    }
                    return next;
                  });
                }}
              />
              <span>
                Select all shown ({filteredBags.length} bag{filteredBags.length === 1 ? '' : 's'})
              </span>
            </label>
            {selectedBagIds.size > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--ck-accent-2)', fontWeight: 800 }}>{selectedBagIds.size} selected</span>
                <button
                  type="button"
                  onClick={() => setSelectedBagIds(new Set())}
                  style={{ border: 'none', background: 'none', color: 'var(--ck-text-muted)', fontWeight: 700, fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          <div className="ck-table-wrap" style={{ maxHeight: 540, overflowY: 'auto', paddingBottom: 110 }}>
            <table className="ck-table" style={{ minWidth: 820 }}>
              <thead>
                <tr>
                  <th style={{ width: 32 }}></th>
                  <th>Bag Code &amp; Status</th>
                  <th>Rack</th>
                  <th>Customer / Order</th>
                  <th>QR Label</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredBags.map((b) => {
                  const inCirc = bagIsInCirculation(b);
                  const activeShort = isShortCode(b.id) ? b.id : (b.pasted_confirmed_at ? b.short_code : null);
                  const pendingShort = !b.pasted_confirmed_at ? b.pending_short_code : null;
                  const printable = pendingShort || activeShort;
                  const isScannedRow = scannedBagRowId === b.id;
                  const bOrdId = String(b.current_order_id || '').trim();
                  const bOrd = bOrdId ? ordersByIdMap.get(bOrdId) || null : null;
                  const isConflictBag = Boolean(b.conflict_flag);
                  const isCancelledRowBag = Boolean(
                    inCirc && bOrdId && (
                      b.order_cancelled === true ||
                      bOrd?.deleted === true ||
                      (bOrd && /cancel/i.test(effectiveOrderStatus(bOrd)))
                    ),
                  );
                  const isOrphanRowBag = Boolean(inCirc && bOrdId && !bOrd && !isCancelledRowBag && missingLinkedOrderIds.has(bOrdId));
                  return (
                    <tr
                      key={b.id}
                      onClick={() => setOverrideTarget({ bag: b })}
                      style={{
                        cursor: 'pointer',
                        background: isScannedRow ? 'var(--ck-accent-soft)' : undefined,
                      }}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedBagIds.has(b.id)}
                          onChange={() => setSelectedBagIds((prev) => {
                            const n = new Set(prev);
                            if (n.has(b.id)) n.delete(b.id); else n.add(b.id);
                            return n;
                          })}
                        />
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13, color: 'var(--ck-text)' }}>{activeShort || b.id}</strong>
                          {isConflictBag ? (
                            <StatusPill tone="danger" size="xs" label="Conflict" />
                          ) : (
                            <StatusPill tone={inCirc ? 'warn' : 'ok'} size="xs" label={inCirc ? 'In Circulation' : 'Free'} />
                          )}
                          {isCancelledRowBag && (
                            <StatusPill tone="danger" size="xs" label="Cancelled · Release" />
                          )}
                          {isOrphanRowBag && (
                            <StatusPill tone="warn" size="xs" label="Order missing · Check" />
                          )}
                          {activeShort && activeShort !== b.id && (
                            <span style={{ fontSize: 10.5, fontFamily: 'ui-monospace, monospace', color: 'var(--ck-text-muted)' }}>Old: {b.id}</span>
                          )}
                          {b.replaced_bag_id && (
                            <StatusPill tone="violet" size="xs" label={`Old: ${b.replaced_bag_id}`} />
                          )}
                          {b.retired_legacy_bag && b.replaced_by_bag_id && (
                            <StatusPill tone="neutral" size="xs" label={`→ ${b.replaced_by_bag_id}`} />
                          )}
                        </div>
                        {inCirc && (b.assigned_worker_name || b.assigned_worker_id) && (
                          <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <User size={10} /> {b.assigned_worker_name || b.assigned_worker_id}
                          </div>
                        )}
                      </td>
                      <td className="tabular" style={{ whiteSpace: 'nowrap', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                        {b.slot_id ? <StatusPill tone="blue" size="xs" label={b.slot_id} /> : <span style={{ color: 'var(--ck-text-muted)' }}>—</span>}
                      </td>
                      <td>
                        {inCirc ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openCustomer({
                                  userId: bOrd?.userId || bOrd?.uid || b.user_id || '',
                                  name: b.current_customer_name || bOrd?.userName || 'Customer',
                                  phone: bOrd?.userMobile || b.current_customer_phone || '',
                                  address: bOrd?.address || b.area_zone || '',
                                  orderId: bOrdId,
                                  order: bOrd,
                                });
                              }}
                            >
                              {b.current_customer_name || 'Customer'}
                            </button>
                            {b.current_order_id && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); openOrderEditor(b.current_order_id); }}
                                className="ck-pill ck-pill-xs ck-pill-blue"
                                title="Open Order Workbench"
                                style={{ fontFamily: 'ui-monospace, monospace', cursor: 'pointer' }}
                              >
                                {bagOrderTag(b) || 'Order'}
                                {(orderBagCounts.get(bOrdId) || 0) > 1 && (
                                  <span style={{ background: 'var(--ck-violet)', color: 'var(--ck-on-violet)', borderRadius: 4, padding: '0 4px', fontSize: 9.5 }}>
                                    {orderBagCounts.get(bOrdId)} bags
                                  </span>
                                )}
                              </button>
                            )}
                          </div>
                        ) : isConflictBag ? (
                          <StatusPill tone="violet" size="xs" label="Conflict" />
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>Ready for pickup</span>
                        )}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {pendingShort ? (
                          <StatusPill tone="warn" size="xs" label={`Pending: ${pendingShort}`} />
                        ) : activeShort ? (
                          <StatusPill tone="blue" size="xs" label="4-Char Active" />
                        ) : (
                          <StatusPill tone="neutral" size="xs" label="Legacy" />
                        )}
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap', position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                        <span className="jb-actions" style={{ justifyContent: 'flex-end', position: 'relative' }}>
                          <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setOverrideTarget({ bag: b })}>
                            <Edit3 size={11} /> {canEditOrdersBags ? 'Inspect' : 'View'}
                          </button>
                          {canEditOrdersBags && !inCirc && !b.retired_legacy_bag && (
                            <button
                              type="button"
                              className="ck-btn-primary"
                              style={{ padding: '4px 8px', fontSize: 11 }}
                              onClick={() => setOverrideTarget({ bag: b, initialBagOpMode: 'move_order' })}
                            >
                              <Layers size={11} /> Assign
                            </button>
                          )}
                          {canManageBagQrs && !activeShort && !pendingShort && (
                            <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => generateBagQr(b)}>
                              <RefreshCw size={11} /> 4-Char QR
                            </button>
                          )}
                          {printable && (
                            <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setStickerModal([b])}>
                              <Printer size={11} /> Print
                            </button>
                          )}
                          {canManageBagQrs && pendingShort && (
                            <button type="button" className="ck-btn-primary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => confirmPasted(b)}>
                              <CheckCircle2 size={11} /> Pasted?
                            </button>
                          )}
                          {(canManageBagQrs || canEditOrdersBags || canDeleteBags) && (
                            <>
                              <button
                                type="button"
                                className="ck-btn-secondary"
                                style={{ padding: '4px 6px' }}
                                title="More bag actions"
                                aria-label={`More actions for bag ${bagDisplayCode(b)}`}
                                aria-haspopup="menu"
                                aria-expanded={openBagMenuId === b.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openBagMenuAnchorRef.current = e.currentTarget;
                                  setOpenBagMenuId((cur) => (cur === b.id ? '' : b.id));
                                }}
                              >
                                <MoreVertical size={12} />
                              </button>
                              <ActionMenu
                                open={openBagMenuId === b.id}
                                onClose={() => setOpenBagMenuId('')}
                                anchorRef={openBagMenuAnchorRef}
                                minWidth={192}
                                ariaLabel={`Actions for bag ${bagDisplayCode(b)}`}
                              >
                                  {canEditOrdersBags && !inCirc && !b.retired_legacy_bag && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenBagMenuId('');
                                          setOverrideTarget({ bag: b, initialBagOpMode: 'move_order' });
                                        }}
                                        className="ck-store-opt"
                                        style={{ color: 'var(--ck-accent-2)' }}
                                      >
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Layers size={11} /> Assign to Order</span>
                                      </button>
                                      {onOpenCreateOrder && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenBagMenuId('');
                                            onOpenCreateOrder({ initialBag: b, bags, slots });
                                          }}
                                          className="ck-store-opt"
                                          style={{ color: 'var(--ck-accent-2)' }}
                                        >
                                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={11} /> Create &amp; Link Order</span>
                                        </button>
                                      )}
                                    </>
                                  )}
                                  {canManageBagQrs && b.pasted_confirmed_at && !pendingShort && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenBagMenuId('');
                                        setConfirmStoreAction({ kind: 'undo_paste', target: b });
                                      }}
                                      className="ck-store-opt"
                                      style={{ color: 'var(--ck-warn)' }}
                                    >
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><RotateCcw size={11} /> Undo Paste</span>
                                    </button>
                                  )}
                                  {canManageBagQrs && !b.retired_legacy_bag && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenBagMenuId('');
                                          setReplacingOldBag(b);
                                          setReplaceNewCode('');
                                        }}
                                        className="ck-store-opt"
                                        style={{ color: 'var(--ck-accent-2)' }}
                                      >
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><RefreshCw size={11} /> Replace Old Bag</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenBagMenuId('');
                                          setReassignQrModal({
                                            bag: b,
                                            code: pendingShort || activeShort || generateShortCode(existingCodes),
                                          });
                                        }}
                                        className="ck-store-opt"
                                      >
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Edit3 size={11} /> Reassign 4-Char ID</span>
                                      </button>
                                    </>
                                  )}
                                  {canEditOrdersBags && inCirc && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenBagMenuId('');
                                        setConfirmStoreAction({ kind: 'free_bag', target: b });
                                      }}
                                      className="ck-store-opt"
                                      style={{ color: 'var(--ck-warn)' }}
                                    >
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Unlink size={11} /> Force Free Bag</span>
                                    </button>
                                  )}
                                  {canDeleteBags && (
                                    <button
                                      type="button"
                                      disabled={inCirc}
                                      title={inCirc ? 'Force Free this bag before deleting' : 'Delete Bag'}
                                      onClick={() => {
                                        setOpenBagMenuId('');
                                        deleteBag(b);
                                      }}
                                      className="ck-store-opt"
                                      style={{ color: inCirc ? 'var(--ck-text-muted)' : 'var(--ck-danger)', cursor: inCirc ? 'not-allowed' : 'pointer' }}
                                    >
                                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Trash2 size={11} /> Delete Bag</span>
                                    </button>
                                  )}
                              </ActionMenu>
                            </>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* 5. FOOTWEAR & BAGS (2-DAY SUN-DRY SLA) */}
      {section === 'footwear' && (
        <div className="ck-bento" style={{ padding: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)', marginBottom: 4 }}>Footwear &amp; Bags Tracking (2-Day Sun-Dry SLA)</div>
          <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginBottom: 12 }}>
            Shoes, sneakers, backpacks, handbags and trolleys dry in the sun for 2 days. Full delivery only — mixed orders are dispatched together once footwear and all garments are ready.
          </div>
          {footwearOrders.length === 0 ? (
            <div style={{ color: 'var(--ck-text-muted)', fontSize: 12, padding: 14 }}>No active footwear/bag orders right now.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {footwearOrders.map((o) => {
                const createdMs = tsToMs(o.createdAt);
                const ageHrs = createdMs ? Math.max(0, Math.round((nowMs - createdMs) / 3600e3)) : 0;
                const overdue = ageHrs > 48;
                const linkedBag =
                  bags.find((b) => {
                    if (b.current_order_id !== o.id || !bagIsInCirculation(b)) return false;
                    const lane = String(b.service_lane || '').toLowerCase().trim();
                    const slot = String(b.slot_id || b.rack_slot || '').trim().toUpperCase();
                    return lane === 'shoes' || /^[A-Z]U\d+$/.test(slot);
                  }) ||
                  bags.find((b) => b.current_order_id === o.id) ||
                  null;
                return (
                  <div
                    key={o.id}
                    onClick={() => setOverrideTarget({ order: o, bag: linkedBag })}
                    className="ck-bento-interactive"
                    style={{ border: `1px solid ${overdue ? 'var(--ck-danger-border)' : 'var(--ck-border)'}`, background: overdue ? 'var(--ck-danger-soft)' : 'var(--ck-surface-2)', borderRadius: 12, padding: 12, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, cursor: 'pointer', alignItems: 'center' }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="ck-link-btn tabular"
                          style={{ fontWeight: 800, color: 'var(--ck-accent-2)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openOrderEditor(o.id);
                          }}
                        >
                          #{o.globalOrderNumber || o.id.slice(0, 8)}
                        </button>
                        <span>·</span>
                        <button
                          type="button"
                          className="ck-link-btn"
                          style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openCustomer({
                              userId: o.userId || o.uid || '',
                              name: o.userName || o.customerName || 'Customer',
                              phone: o.userMobile || o.phone || o.phoneNumber || '',
                              address: o.address || '',
                              orderId: o.id,
                              order: o,
                            });
                          }}
                        >
                          {o.userName || 'Customer'}
                        </button>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                        {(() => {
                          const dInfo = classifyOrderDelay(o, { nowMs });
                          const stageLabel = o.shoeStage
                            ? humanizeOrderStatus(o.shoeStage, { isCustomerHold: dInfo.isCustomerHold })
                            : humanizeOrderStatus(o.status, { isCustomerHold: dInfo.isCustomerHold });
                          return (
                            <>
                              Stage: <strong style={{ color: 'var(--ck-text)' }}>{stageLabel}</strong> · Age: {ageHrs}h {overdue ? '(OVERDUE > 48h)' : '(2-day SLA)'}
                            </>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                      <span className={`ck-pill ck-pill-xs ${overdue ? 'ck-pill-danger' : 'ck-pill-warn'}`}>
                        {o.shoePairs ? `${o.shoePairs} pair(s)` : 'Shoes / Bag'}
                      </span>
                      <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11, borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }} onClick={() => setOverrideTarget({ order: o, bag: linkedBag })}>
                        <Edit3 size={11} /> {canEditOrdersBags ? 'Edit' : 'Inspect'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 5B. TRELLO LIVE ACTIVITY BOARD + EOD REPORT */}
      {section === 'live_board' && (
        !(coreLoaded.orders && coreLoaded.bags && coreLoaded.shifts) ? (
          <div className="ck-bento" style={{ padding: 28, textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 13 }}>
            Loading live team activity, orders, and bag audit feed…
          </div>
        ) : (
        <Suspense fallback={<div className="ck-bento" style={{ padding: 28, textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 13 }}>Loading live team activity…</div>}>
          <LiveActivityBoard
            workers={workers}
            shifts={boardDate === todayIst() ? todayShifts : boardShifts}
            activityLogs={boardDate === todayIst() ? workerActivityLogs : boardLogs}
            bagHistory={boardBagHistory}
            riders={boardRiders}
            riderLiveLocations={boardRiderLocations}
            riderShifts={boardRiderShifts}
            riderDailyOrderCap={riderDailyOrderCap}
            orders={orders}
            bags={bags}
            selectedDate={boardDate}
            onDateChange={setBoardDate}
            isToday={boardDate === todayIst()}
            loadingHistory={boardLoading}
            canEdit={canEditEmployeeLogs}
            isAdmin={isAdmin}
            isDeveloper={isDeveloper}
            onEditWorkerBreak={(w) => setBreakModalWorker(w)}
            onReopenShift={reopenWorkerShift}
            onDismissSignOutWarning={dismissSignOutWarning}
            onInspectBag={(b) => setOverrideTarget({ bag: b })}
          />
        </Suspense>
        )
      )}

      {/* 5C. LIVE TEAM MAP (RIDERS & WORKERS) */}
      {section === 'live_map' && (
        <Suspense fallback={<div className="ck-bento" style={{ padding: 28, textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 13 }}>Loading live team map…</div>}>
          <LiveTeamMapTab />
        </Suspense>
      )}

      {/* 6. COMPLAINTS, MACHINES & WORKER SHIFTS */}
      {section === 'ops' && (() => {
        const shiftStats = workers.reduce((acc, w) => {
          const sh = shiftByWorker.get(w.id);
          const checkedOut = sh?.status === 'checked_out' || Boolean(sh?.check_out_at && sh?.status !== 'between_blocks' && sh?.status !== 'reopened');
          const betweenBlocks = sh?.status === 'between_blocks';
          const reopened = sh?.status === 'reopened' && !checkedOut;
          const onBreak = Boolean(sh?.break_start_at && !sh?.break_end_at && !checkedOut && !reopened);
          const working = Boolean(sh?.check_in_at && !checkedOut && !reopened && !betweenBlocks);
          if (checkedOut) acc.checkedOut += 1;
          else if (onBreak) acc.onBreak += 1;
          else if (working) acc.working += 1;
          else acc.off += 1;
          return acc;
        }, { working: 0, onBreak: 0, checkedOut: 0, off: 0 });
        return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 4-Cell Hairline Shift KPI Strip */}
          <div
            className="ck-bento"
            style={{
              padding: 0,
              overflow: 'hidden',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: 1,
              background: 'var(--ck-border)',
            }}
          >
            {[
              { label: 'On Floor', val: shiftStats.working, dot: 'ck-dot-ok', color: 'var(--ck-ok)' },
              { label: 'On Break', val: shiftStats.onBreak, dot: 'ck-dot-amber', color: shiftStats.onBreak > 0 ? 'var(--ck-warn)' : 'var(--ck-text-dim)' },
              { label: 'Checked Out', val: shiftStats.checkedOut, dot: 'ck-dot-rose', color: 'var(--ck-text)' },
              { label: 'Off Floor / Idle', val: shiftStats.off, dot: 'ck-dot-neutral', color: 'var(--ck-text-dim)' },
            ].map((k) => (
              <div key={k.label} style={{ background: 'var(--ck-surface)', padding: '12px 15px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
                  <span className={`ck-dot ${k.dot}`} /> {k.label}
                </div>
                <div className="tabular" style={{ fontSize: 21, fontWeight: 700, color: k.color, marginTop: 3 }}>
                  <RollingNumber value={k.val} />
                </div>
              </div>
            ))}
          </div>

          {/* Slim Live Activity Board Link Bar */}
          <div
            className="ck-surface"
            style={{
              padding: '10px 14px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              borderColor: 'var(--ck-accent-border)',
              background: 'var(--ck-accent-soft)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <Activity size={15} style={{ color: 'var(--ck-accent-2)' }} />
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}>
                Live Activity Board: <strong className="tabular">{workerActivityLogs.length}</strong> events today
              </span>
            </div>
            <button type="button" className="ck-btn-primary" style={{ padding: '5px 11px', fontSize: 12 }} onClick={() => setSection('live_board')}>
              <Columns3 size={13} /> Open Live Board
            </button>
          </div>

          {/* Worker Shifts Table */}
          <div className="ck-bento" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--ck-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 7 }}>
                <UserCheck size={15} style={{ color: 'var(--ck-accent-2)' }} /> Store Workers &amp; Today&apos;s Shifts ({workers.length})
              </div>
              {!canEditEmployeeLogs && <StatusPill tone="neutral" size="xs" label="View-Only" />}
            </div>
            <div className="ck-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
              <table className="ck-table" style={{ minWidth: 820 }}>
                <thead>
                  <tr>
                    <th>Worker &amp; Role</th>
                    <th>Status</th>
                    <th>In / Out &amp; Worked</th>
                    <th>Schedule &amp; Break</th>
                    <th>PIN</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {workers.map((w) => {
                    const sh = shiftByWorker.get(w.id);
                    const checkedOut = sh?.status === 'checked_out' || Boolean(sh?.check_out_at && sh?.status !== 'between_blocks' && sh?.status !== 'reopened');
                    const betweenBlocks = sh?.status === 'between_blocks';
                    const reopened = sh?.status === 'reopened' && !checkedOut;
                    const onBreak = Boolean(sh?.break_start_at && !sh?.break_end_at && !checkedOut && !reopened);
                    const working = Boolean(sh?.check_in_at && !checkedOut && !reopened && !betweenBlocks);
                    const signOutWarn = Boolean(sh?.signed_out_warning);
                    const schedule = resolveWorkerSchedule(w);
                    const breakText = formatBreakPolicySummary(w);
                    const isNoBreak = breakText === 'No breaks' || sh?.break_policy_mode === 'no_break';
                    const roleId = inferWorkerRoleId(w.store_role || w.role);
                    const roleNice = WORKER_ROLE_LABELS[roleId] || w.role || roleId;
                    const shown = revealedPins.has(w.id);
                    const inLoc = sh?.check_in_location;
                    const outLoc = sh?.check_out_location || sh?.last_location;
                    const mapsLink = (loc) =>
                      loc && loc.lat != null && loc.lng != null
                        ? (loc.mapsUrl || `https://www.google.com/maps?q=${loc.lat},${loc.lng}`)
                        : null;
                    const inMapUrl = mapsLink(inLoc);
                    const outMapUrl = mapsLink(outLoc);
                    const badgeTone = reopened ? 'blue' : betweenBlocks ? 'violet' : checkedOut ? 'danger' : onBreak ? 'warn' : working ? 'ok' : 'neutral';
                    const badgeText = reopened ? 'Re-Check-In' : betweenBlocks ? 'Between Shifts' : checkedOut ? 'Checked Out' : onBreak ? 'On Break' : working ? 'Working' : 'Off Floor';
                    return (
                      <React.Fragment key={w.id}>
                        <tr>
                          <td>
                            <div style={{ fontWeight: 600, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>{w.name}</span>
                              {String(w.status || 'active').toLowerCase() === 'inactive' && <StatusPill tone="danger" size="xs" label="Inactive" />}
                              {(w.linked_staff_email || w.linked_staff_uid) && <StatusPill tone="blue" size="xs" label="Linked" />}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{roleNice} · {sh?.bags_processed || 0} bags today</div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <StatusPill tone={badgeTone} size="xs" label={badgeText} />
                          </td>
                          <td className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <span>In: <strong style={{ color: 'var(--ck-text)' }}>{fmtTime(sh?.check_in_at)}</strong></span>
                              {inMapUrl && <a href={inMapUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--ck-accent-2)', textDecoration: 'none' }} title="Check-in map"><MapPin size={10} /></a>}
                              <span>· Out: <strong style={{ color: 'var(--ck-text)' }}>{fmtTime(sh?.check_out_at)}</strong></span>
                              {outMapUrl && <a href={outMapUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--ck-accent-2)', textDecoration: 'none' }} title="Check-out map"><MapPin size={10} /></a>}
                            </div>
                            {(sh?.check_in_at || sh?.worked_minutes > 0) && (
                              <div style={{ fontSize: 11, color: 'var(--ck-accent-2)', marginTop: 2 }}>
                                {working ? 'Live: ' : 'Worked: '}{fmtWorkedMins(computeElapsedWorkedMins(sh, nowMs))}
                                {working && Number(sh?.prior_worked_minutes || 0) > 0 && (
                                  <span style={{ color: 'var(--ck-text-muted)', marginLeft: 4 }}>
                                    (incl. {fmtWorkedMins(sh.prior_worked_minutes)} prior)
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td style={{ fontSize: 11.5 }}>
                            <div style={{ color: 'var(--ck-text)' }}>{schedule.overviewRangeLabel}{schedule.isMultiShift ? ` · ${schedule.shiftCount} shifts` : ''}</div>
                            {!schedule.isMultiShift ? (
                              <div style={{ color: isNoBreak ? 'var(--ck-text-muted)' : 'var(--ck-warn)', fontSize: 11 }}>{breakText}</div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
                                {schedule.shifts.map((s) => (
                                  <span key={s.id} style={{ fontSize: 10, color: 'var(--ck-violet)' }}>
                                    S{s.number}: {formatHhmm12(s.start)}–{formatHhmm12(s.end)} ({s.breakText})
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="tabular" style={{ whiteSpace: 'nowrap' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: 'ui-monospace, monospace', fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>
                              {w.pin_code ? (canViewWorkerPins && shown ? w.pin_code : '••••') : '—'}
                              {w.pin_code && canViewWorkerPins && (
                                <button
                                  type="button"
                                  aria-label={shown ? `Hide PIN for ${w.name}` : `Reveal PIN for ${w.name}`}
                                  title={shown ? 'Hide PIN' : 'Reveal PIN'}
                                  style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--ck-text-muted)', padding: 0, display: 'inline-flex' }}
                                  onClick={() => setRevealedPins((p) => { const n = new Set(p); n.has(w.id) ? n.delete(w.id) : n.add(w.id); return n; })}
                                >
                                  {shown ? <EyeOff size={12} /> : <Eye size={12} />}
                                </button>
                              )}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              <button
                                type="button"
                                className="ck-btn-secondary"
                                style={{ padding: '4px 8px', fontSize: 11 }}
                                onClick={async () => {
                                  const reqId = ++historyReqIdRef.current;
                                  setHistoryModalWorker(w);
                                  setHistoryModalLoading(true);
                                  try {
                                    const snap = await getDocs(query(collection(db, 'worker_shifts'), where('workerId', '==', w.id), limit(60)));
                                    if (reqId !== historyReqIdRef.current) return;
                                    const rows = snap.docs
                                      .map((d) => ({ id: d.id, ...(d.data() || {}) }))
                                      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
                                      .slice(0, 30);
                                    setHistoryModalRows(rows);
                                  } catch (err) {
                                    if (reqId !== historyReqIdRef.current) return;
                                    setHistoryModalRows([]);
                                    notify(formatActionableError(err, 'Load shift history'));
                                  } finally {
                                    if (reqId === historyReqIdRef.current) setHistoryModalLoading(false);
                                  }
                                }}
                              >
                                History
                              </button>
                              {canEditWorkerPolicies && (
                                <>
                                  <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setBreakModalWorker(w)}>
                                    Break
                                  </button>
                                  {checkedOut && (
                                    <button type="button" className="ck-btn-primary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => reopenWorkerShift(w)}>
                                      Re-Open
                                    </button>
                                  )}
                                </>
                              )}
                              {canResetWorkerPins && (
                                <button type="button" className="ck-btn-ghost" style={{ padding: '4px 8px', fontSize: 11, border: '1px solid var(--ck-border)' }} onClick={() => resetWorkerPin(w)}>
                                  Reset PIN
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {signOutWarn && (
                          <tr>
                            <td colSpan={6} style={{ padding: '6px 14px', background: 'var(--ck-danger-soft)', borderBottom: '1px solid var(--ck-danger-border)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--ck-danger)' }}>
                                <span><strong>Alert:</strong> {w.name} signed out while still checked in ({fmtTime(sh?.signed_out_warning_at)}). Worker stays active.</span>
                                {canEditWorkerPolicies && (
                                  <button type="button" onClick={() => dismissSignOutWarning(w)} className="ck-btn-secondary" style={{ borderColor: 'var(--ck-danger-border)', color: 'var(--ck-danger)', padding: '2px 8px', fontSize: 10.5 }}>
                                    Dismiss
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2-Column Complaints & Machine Logs Deck */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14 }}>
            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)', marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <MessageSquareWarning size={15} style={{ color: 'var(--ck-danger)' }} /> Normal Complaints ({complaints.length})
                </span>
                {complaints.length > 15 && (
                  <button
                    type="button"
                    className="ck-link-btn"
                    style={{ fontSize: 11, fontWeight: 600, color: 'var(--ck-accent-2)' }}
                    onClick={() => setShowAllComplaints((v) => !v)}
                  >
                    {showAllComplaints ? 'Show 15' : `Showing 15 of ${complaints.length} · Show all`}
                  </button>
                )}
              </div>
              <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {complaints.length === 0 && <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>No recent complaints.</div>}
                {(showAllComplaints ? complaints : complaints.slice(0, 15)).map((c) => (
                  <div key={c.id} style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 9, padding: '8px 10px', fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                        onClick={() => openCustomer({
                          userId: c.userId || c.uid || '',
                          name: c.userName || c.customerName || 'Customer',
                          phone: c.userMobile || c.phone || c.phoneNumber || '',
                          orderId: c.orderId || '',
                        })}
                      >
                        {c.userName || c.customerName || 'Customer'}
                      </button>
                      <StatusPill
                        tone={/resolved|closed/i.test(String(c.status || '')) ? 'ok' : /check/i.test(String(c.status || '')) ? 'warn' : 'danger'}
                        size="xs"
                        label={c.status || 'open'}
                      />
                    </div>
                    <div style={{ color: 'var(--ck-text-dim)', marginTop: 3 }}>{c.complaint || c.description || c.issue || '—'}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                <WashingMachine size={15} style={{ color: 'var(--ck-accent-2)' }} /> Recent Machine Logs ({machineLogs.length})
              </div>
              <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {machineLogs.length === 0 && <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>No machine logs yet.</div>}
                {machineLogs.slice(0, 15).map((m) => (
                  <div key={m.id} style={{ border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', borderRadius: 9, padding: '8px 10px', fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--ck-text-dim)' }}>
                    <span><strong style={{ color: 'var(--ck-text)' }}>{m.machineName || m.stage || 'Machine'}</strong> · {m.notes || m.hostelName || m.bagId || 'Load'}</span>
                    <span className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', whiteSpace: 'nowrap' }}>{fmtDate(m.startedAt)} · {fmtTime(m.startedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Thermal QR Print Modal — preserves white #ffffff / #000000 60x60mm thermal label */}
      {stickerModal && (() => {
        const previewCode = stickerModal[0].pending_short_code || stickerModal[0].short_code || stickerModal[0].id;
        const metrics = computeQrLabelMetrics(printDims, previewCode);
        const scale = Math.min(170 / metrics.widthMm, 170 / metrics.heightMm);
        const boxW = Math.round(metrics.widthMm * scale);
        const boxH = Math.round(metrics.heightMm * scale);
        const padPx = Math.max(1, Math.round(metrics.marginMm * scale));
        const qrPx = Math.max(24, Math.round(metrics.qrMm * scale));
        const codePx = Math.max(10, Math.round(metrics.fontPt * 0.3528 * scale));
        return createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Thermal QR Print Preview"
            onClick={() => setStickerModal(null)}
            style={{ position: 'fixed', inset: 0, zIndex: 9700, background: 'var(--ck-backdrop)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          >
            <div className="ck-bento" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 440, background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', borderRadius: 18, padding: 20, boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
                <div>
                  <strong style={{ fontSize: 15, color: 'var(--ck-text)', display: 'block' }}>
                    {printDims.widthMm} × {printDims.heightMm} mm Thermal QR Print ({stickerModal.length})
                  </strong>
                  <span style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                    Borderless {printDims.widthMm} × {printDims.heightMm} mm label ({printDims.marginMm} mm margin) · QR code and bag code only.
                  </span>
                </div>
                <button type="button" className="ck-btn-ghost" style={{ padding: 6, borderRadius: 8 }} onClick={() => setStickerModal(null)} aria-label="Close">
                  <X size={18} />
                </button>
              </div>
              <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 18, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                <div
                  data-preserve-theme="true"
                  style={{ width: boxW, height: boxH, background: '#ffffff', color: '#000000', padding: padPx, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: Math.max(1, Math.round(metrics.gapMm * scale)), boxShadow: '0 2px 12px rgba(0,0,0,0.28)', overflow: 'hidden' }}
                >
                  {previewQr && <img src={previewQr} alt="QR" style={{ width: qrPx, height: qrPx, objectFit: 'contain', display: 'block', imageRendering: 'pixelated' }} />}
                  <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: codePx, fontWeight: 900, lineHeight: 1, letterSpacing: '0.12em', color: '#000000', textTransform: 'uppercase', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {previewCode}
                  </div>
                </div>
                {stickerModal.length > 1 && (
                  <div style={{ marginTop: 10, fontSize: 11, color: 'var(--ck-text-dim)', textAlign: 'center', maxWidth: '100%', wordBreak: 'break-word' }}>
                    Labels: {stickerModal.map((b) => b.pending_short_code || b.short_code || b.id).join(', ')}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 14 }}>
                <button
                  type="button"
                  className="ck-btn-secondary"
                  onClick={() => {
                    setStickerModal(null);
                    setShowDimSettings(true);
                  }}
                >
                  <SlidersHorizontal size={13} /> Edit Default Size
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="ck-btn-secondary" onClick={() => setStickerModal(null)}>Close</button>
                  <button
                    type="button"
                    className="ck-btn-primary"
                    onClick={async () => {
                      try {
                        await printBagStickers(
                          stickerModal.map((b) => ({
                            code: b.pending_short_code || b.short_code || b.id,
                          })),
                          printDims,
                        );
                      } catch (err) {
                        notify(err?.message || 'Unable to open print sheet (check pop-up blocker)');
                      }
                    }}
                  >
                    <Printer size={14} /> Print {printDims.widthMm}×{printDims.heightMm} mm
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        );
      })()}

      {overrideTarget && (
        <Suspense fallback={null}>
          <ManagerManualBagOrderModal
            bag={liveOverrideBag}
            order={overrideTarget.order || null}
            bags={bags}
            slots={slots}
            racks={racks}
            orders={orders}
            workers={workers}
            todayShifts={todayShifts}
            user={user}
            canEdit={canEditOrdersBags}
            canDeleteBag={canDeleteBags}
            showRawPhone={showRawPhone}
            initialBagOpMode={overrideTarget.initialBagOpMode || ''}
            onBagsPatched={patchLocalBags}
            onClose={() => setOverrideTarget(null)}
            onSaved={(msg) => notify(msg)}
            onSelectBag={(nb) => setOverrideTarget({ bag: nb })}
            onCreateOrderForBag={(bObj) => {
              setOverrideTarget(null);
              onOpenCreateOrder?.({ initialBag: bObj, bags, slots });
            }}
            onOpenOrderEditor={onOpenOrderEditor ? (orderId) => {
              setOverrideTarget(null);
              onOpenOrderEditor(orderId);
            } : null}
            onRequestDeleteBag={(bObj) => {
              setOverrideTarget(null);
              deleteBag(bObj);
            }}
            onMarkOrderDelivered={handleMarkOrderDelivered}
            onMarkBagConflict={handleMarkBagConflict}
            onClearBagConflict={handleClearBagConflict}
          />
        </Suspense>
      )}

      {breakModalWorker && canEditWorkerPolicies && (
        <Suspense fallback={null}>
          <WorkerBreakPolicyModal
            worker={breakModalWorker}
            onClose={() => setBreakModalWorker(null)}
            onSave={saveWorkerBreakPolicy}
          />
        </Suspense>
      )}

      {historyModalWorker && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => setHistoryModalWorker(null)}>
          <div className="ck-overlay" />
          <div role="dialog" aria-modal="true" aria-label={`${historyModalWorker.name} Shift History`} className="ck-modal-card" style={{ maxWidth: 640, overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--ck-text)' }}>{historyModalWorker.name} · Shift History (30d)</h3>
                <div style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>
                  View-only attendance, hours, bags, and GPS ping trail
                </div>
              </div>
              <button type="button" className="modal-close" onClick={() => setHistoryModalWorker(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ maxHeight: '70vh', overflowY: 'auto' }}>
              {historyModalLoading ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--ck-text-muted)', fontSize: 12 }}>Loading shift history…</div>
              ) : historyModalRows.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--ck-text-muted)', fontSize: 12 }}>No shift history found.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {historyModalRows.map((r) => {
                    const pings = Array.isArray(r.location_pings) ? r.location_pings.filter((p) => p?.lat != null && p?.lng != null) : [];
                    return (
                      <div key={r.id} style={{ border: '1px solid var(--ck-border)', borderRadius: 10, padding: 10, background: 'var(--ck-surface-2)', fontSize: 12 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <div>
                            <strong style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>{r.date}</strong>{' '}
                            <span style={{ fontSize: 11, color: 'var(--ck-text-dim)' }}>· {WORKER_ROLE_LABELS[inferWorkerRoleId(r.storeRole)] || r.storeRole || 'floor'}</span>
                          </div>
                          <strong className="tabular" style={{ color: 'var(--ck-accent-2)' }}>{fmtWorkedMins(r.worked_minutes || 0)}</strong>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 3 }}>
                          In: {fmtTime(r.first_check_in_at || r.check_in_at)} · Out: {r.check_out_at ? fmtTime(r.check_out_at) : (r.status === 'checked_out_stale' ? 'Auto-closed' : 'Active')} · Bags: {r.bags_processed || 0} · GPS pings: {pings.length}
                        </div>
                        {pings.length > 0 && (
                          <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {pings.slice(-6).map((p, idx) => (
                              <a key={idx} href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer" className="ck-pill ck-pill-xs ck-pill-blue" style={{ textDecoration: 'none' }}>
                                {fmtTime(p.tsMs || p.capturedAtMs)}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {pinResetModal && canResetWorkerPins && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => { if (!pinResetSaving) setPinResetModal(null); }}>
          <div className="ck-overlay" />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Reset Worker PIN"
            className="ck-modal-card"
            style={{ maxWidth: 420, overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => { e.preventDefault(); executeResetWorkerPin(); }}
          >
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <h3 style={{ color: 'var(--ck-text)' }}>Reset Worker PIN</h3>
              <button type="button" className="modal-close" onClick={() => setPinResetModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 10, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', fontSize: 12, lineHeight: 1.45, marginBottom: 12 }}>
                <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  Resetting <strong>{pinResetModal.worker.name}&apos;s</strong> PIN signs their Store App session out immediately so they log back in with the new PIN. Their active shift stays intact.
                </span>
              </div>
              <label className="form-label">New 4-Digit Passcode</label>
              <input
                className="ck-input tabular"
                maxLength={4}
                autoFocus
                style={{ fontFamily: 'monospace', fontWeight: 900, fontSize: 18, letterSpacing: '0.2em', textAlign: 'center' }}
                value={pinResetModal.pin}
                onChange={(e) => setPinResetModal((p) => ({ ...p, pin: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
              />
            </div>
            <div className="modal-foot" style={{ background: 'var(--ck-surface-2)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-secondary" disabled={pinResetSaving} onClick={() => setPinResetModal(null)}>Cancel</button>
              <button type="submit" className="ck-btn-primary" disabled={pinResetSaving}>{pinResetSaving ? 'Saving…' : 'Save New PIN'}</button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {moveBagModal && canEditOrdersBags && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => setMoveBagModal(null)}>
          <div className="ck-overlay" />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Move Bag"
            className="ck-modal-card"
            style={{ maxWidth: 380, overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const target = moveBagModal.slot;
              const b = moveBagModal.bag;
              setMoveBagModal(null);
              if (target.trim()) moveBagToSlot(b, target);
            }}
          >
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <h3 style={{ color: 'var(--ck-text)' }}>Move Bag {bagDisplayCode(moveBagModal.bag)}</h3>
              <button type="button" className="modal-close" onClick={() => setMoveBagModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <label className="form-label">Target Rack (e.g. A12, D22, G11)</label>
              <input
                className="ck-input"
                autoFocus
                style={{ fontFamily: 'monospace', fontWeight: 800, textTransform: 'uppercase' }}
                value={moveBagModal.slot}
                onChange={(e) => setMoveBagModal((m) => ({ ...m, slot: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="modal-foot" style={{ background: 'var(--ck-surface-2)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-secondary" onClick={() => setMoveBagModal(null)}>Cancel</button>
              <button type="submit" className="ck-btn-primary">Move Rack</button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {pinBagModal && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => setPinBagModal(null)}>
          <div className="ck-overlay" />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Pin Priority"
            className="ck-modal-card"
            style={{ maxWidth: 400, overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const { bag, note } = pinBagModal;
              setPinBagModal(null);
              savePinnedBag(bag, true, note);
            }}
          >
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <h3 style={{ color: 'var(--ck-text)' }}>Pin Priority · {bagDisplayCode(pinBagModal.bag)}</h3>
              <button type="button" className="modal-close" onClick={() => setPinBagModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <label className="form-label">Note for Floor Workers</label>
              <input
                className="ck-input"
                autoFocus
                value={pinBagModal.note}
                onChange={(e) => setPinBagModal((p) => ({ ...p, note: e.target.value }))}
              />
            </div>
            <div className="modal-foot" style={{ background: 'var(--ck-surface-2)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-secondary" onClick={() => setPinBagModal(null)}>Cancel</button>
              <button type="submit" className="ck-btn-primary">Pin to Top</button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {createBagsModal && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => setCreateBagsModal(null)}>
          <div className="ck-overlay" />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Add New Jute Bags"
            className="ck-modal-card"
            style={{ maxWidth: 400, overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              executeCreateBags(createBagsModal.count, true, createBagsModal.customCode);
            }}
          >
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <h3 style={{ color: 'var(--ck-text)' }}>Add New Jute Bag(s)</h3>
              <button type="button" className="modal-close" onClick={() => setCreateBagsModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="form-label" style={{ margin: 0 }}>
                How many new 4-char bags (1–50)?
                <input
                  type="number"
                  min={1}
                  max={50}
                  disabled={Boolean(String(createBagsModal.customCode || '').trim())}
                  className="ck-input tabular"
                  autoFocus
                  style={{ marginTop: 4 }}
                  value={createBagsModal.count}
                  onChange={(e) => setCreateBagsModal((prev) => ({ ...(prev || {}), count: e.target.value }))}
                />
              </label>
              <label className="form-label" style={{ margin: 0 }}>
                Or enter 1 specific Bag ID (optional)
                <input
                  className="ck-input"
                  style={{ marginTop: 4, fontFamily: 'monospace', fontWeight: 800, textTransform: 'uppercase' }}
                  placeholder="e.g. 3DXY or ANDES-125"
                  value={createBagsModal.customCode || ''}
                  onChange={(e) => setCreateBagsModal((prev) => ({ ...(prev || {}), customCode: e.target.value.toUpperCase() }))}
                />
              </label>
            </div>
            <div className="modal-foot" style={{ flexWrap: 'wrap', gap: 8, background: 'var(--ck-surface-2)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-ghost" onClick={() => setCreateBagsModal(null)}>Cancel</button>
              <button
                type="button"
                className="ck-btn-secondary"
                onClick={() => executeCreateBags(createBagsModal.count, false, createBagsModal.customCode)}
              >
                Preview First
              </button>
              <button type="submit" className="ck-btn-primary">
                <Printer size={14} /> Create &amp; Print Now
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {reassignQrModal && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9800 }} onClick={() => setReassignQrModal(null)}>
          <div className="ck-overlay" />
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Reassign 4-Char QR ID"
            className="ck-modal-card"
            style={{ maxWidth: 380, overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await handleReassignShortCode(reassignQrModal.bag, reassignQrModal.code);
              if (ok) setReassignQrModal(null);
            }}
          >
            <div className="modal-head" style={{ background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)' }}>
              <h3 style={{ color: 'var(--ck-text)' }}>Reassign 4-Char ID · {reassignQrModal.bag.id}</h3>
              <button type="button" className="modal-close" onClick={() => setReassignQrModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                Assign a new 4-character QR code to bag <strong style={{ fontFamily: 'monospace', color: 'var(--ck-text)' }}>{reassignQrModal.bag.id}</strong> (resets paste confirmation until scanned/confirmed).
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="ck-input"
                  autoFocus
                  maxLength={4}
                  style={{ flex: 1, fontFamily: 'monospace', fontWeight: 900, fontSize: 16, letterSpacing: '0.15em', textTransform: 'uppercase' }}
                  value={reassignQrModal.code}
                  onChange={(e) => setReassignQrModal((prev) => ({ ...(prev || {}), code: e.target.value.toUpperCase().replace(/[^2-9A-HJ-NP-Z]/g, '').slice(0, 4) }))}
                />
                <button
                  type="button"
                  className="ck-btn-secondary"
                  onClick={() => setReassignQrModal((prev) => ({ ...(prev || {}), code: generateShortCode(existingCodes) }))}
                >
                  <RefreshCw size={12} /> Random
                </button>
              </div>
            </div>
            <div className="modal-foot" style={{ background: 'var(--ck-surface-2)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-secondary" onClick={() => setReassignQrModal(null)}>Cancel</button>
              <button type="submit" className="ck-btn-primary">Save 4-Char ID</button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {actionModal && createPortal(
        <div
          role="alertdialog"
          aria-modal="true"
          className="modal-overlay"
          style={{ zIndex: 9930, background: 'var(--ck-backdrop)' }}
          onClick={() => setActionModal(null)}
        >
          <form
            className="ck-bento"
            style={{ width: '100%', maxWidth: 440, background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)', overflow: 'hidden' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const modal = actionModal;
              setActionModal(null);
              try {
                if (modal.kind === 'prompt') {
                  await modal.onConfirm?.(modal.inputValue || '');
                } else {
                  await modal.onConfirm?.();
                }
              } catch (err) {
                notify(formatActionableError(err, modal.title || 'Action'));
              }
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    background: actionModal.tone === 'danger' ? 'var(--ck-danger-soft)' : actionModal.tone === 'warn' ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)',
                    border: `1px solid ${actionModal.tone === 'danger' ? 'var(--ck-danger-border)' : actionModal.tone === 'warn' ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}`,
                    color: actionModal.tone === 'danger' ? 'var(--ck-danger)' : actionModal.tone === 'warn' ? 'var(--ck-warn)' : 'var(--ck-accent-2)',
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <AlertTriangle size={16} />
                </span>
                <strong style={{ fontSize: 14.5, color: 'var(--ck-text)' }}>{actionModal.title}</strong>
              </div>
              <button type="button" className="ck-btn-ghost" style={{ padding: 6, borderRadius: 8 }} onClick={() => setActionModal(null)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                {actionModal.description}
              </p>
              {actionModal.kind === 'prompt' && (
                <label className="form-label" style={{ margin: 0 }}>
                  {actionModal.inputLabel || 'Reason'}
                  <input
                    className="ck-input"
                    autoFocus
                    placeholder={actionModal.placeholder || ''}
                    value={actionModal.inputValue || ''}
                    onChange={(e) => setActionModal((cur) => (cur ? { ...cur, inputValue: e.target.value } : null))}
                    style={{ marginTop: 6 }}
                  />
                </label>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 20px', borderTop: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <button type="button" className="ck-btn-secondary" onClick={() => setActionModal(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className={actionModal.tone === 'danger' ? 'ck-btn-danger' : 'ck-btn-primary'}
              >
                {actionModal.confirmLabel || 'Confirm'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}

      {drawerRow && (
        <Suspense fallback={null}>
          <CustomerDrawer
            customer={drawerRow}
            isAdmin={isAdmin}
            isDeveloper={isDeveloper}
            onClose={() => setDrawerRow(null)}
          />
        </Suspense>
      )}

      <ManualDeliveryPaymentModal
        open={Boolean(rackDeliveryPayModal)}
        orderLabel={rackDeliveryPayModal?.orderLabel || ''}
        customerName={rackDeliveryPayModal?.order?.userName || rackDeliveryPayModal?.order?.customerName || ''}
        dueState={rackDeliveryPayModal?.dueState || null}
        submitting={Boolean(rackDeliveryPayModal?.submitting)}
        title={rackDeliveryPayModal ? `Confirm payment before marking ${rackDeliveryPayModal.orderLabel} Delivered` : ''}
        description={rackDeliveryPayModal ? `Releasing bag ${bagDisplayCode(rackDeliveryPayModal.bag)} will mark ${rackDeliveryPayModal.orderLabel} as DELIVERED. Confirm how ₹${rackDeliveryPayModal.dueState.due.toLocaleString('en-IN')} was handled first.` : ''}
        confirmLabel="Confirm & Mark Delivered"
        onClose={() => setRackDeliveryPayModal(null)}
        onConfirm={async (choice) => {
          const cur = rackDeliveryPayModal;
          if (!cur) return;
          const labelInfo = DELIVERY_PAYMENT_OUTCOMES.find((o) => o.id === choice.outcome);
          await handleMarkOrderDelivered(cur.bag, { skipConfirm: true, paymentChoice: choice, prefetchedOrder: cur.order });
          logManagerActivity(db, auth, {
            action: 'rack_delivery_payment_confirmed',
            details: `Confirmed payment (${labelInfo?.label || choice.outcome}${choice.dueReason ? `: ${choice.dueReason}` : ''}) while manually marking ${cur.orderLabel} delivered`,
            metadata: { orderId: cur.orderId, paymentOutcome: choice.outcome, dueReason: choice.dueReason || '' },
          });
          setRackDeliveryPayModal(null);
        }}
      />

      <ConfirmDeleteModal
        open={Boolean(confirmStoreAction?.kind === 'delete_bag' && canDeleteBags)}
        title="Delete Jute Bag"
        itemLabel={confirmStoreAction?.target ? `${bagDisplayCode(confirmStoreAction.target)} (${confirmStoreAction.target.id})` : ''}
        description="Permanently removes this jute bag from Firestore, clears its rack slot, and archives a full restorePayload snapshot in Deletion Reports."
        onClose={() => setConfirmStoreAction(null)}
        onConfirm={async ({ reason }) => {
          if (!canDeleteBags || !confirmStoreAction?.target) return;
          await executeDeleteBag(confirmStoreAction.target, reason);
          setConfirmStoreAction(null);
        }}
      />

      {confirmStoreAction && confirmStoreAction.kind !== 'delete_bag' && (
        <ConfirmDeleteSheet
          title={
            confirmStoreAction.kind === 'delete_bag'
              ? `Delete Jute Bag ${confirmStoreAction.target.id}`
              : confirmStoreAction.kind === 'free_bag'
                ? `Force-Release Bag ${bagDisplayCode(confirmStoreAction.target)}?`
                : confirmStoreAction.kind === 'bulk_free_stale'
                  ? `Release ${confirmStoreAction.target.count} Stale Bag(s)?`
                  : confirmStoreAction.kind === 'undo_paste'
                    ? `Undo Paste on ${confirmStoreAction.target.short_code || confirmStoreAction.target.id}?`
                    : `Allow ${confirmStoreAction.target.name} to Re-Check In?`
          }
          consequences={
            confirmStoreAction.kind === 'delete_bag'
              ? [
                  `Permanently removes jute bag ${confirmStoreAction.target.id} from Firestore and clears its slot.`,
                  'Logged in Deletion Reports with your audit reason.',
                ]
              : confirmStoreAction.kind === 'free_bag'
                ? [
                    `Detaches bag ${bagDisplayCode(confirmStoreAction.target)} from order #${confirmStoreAction.target.current_order_id || ''}.`,
                    'Clears its rack slot occupancy and resets the bag to Unassigned (Crate 1 / Crate 2).',
                  ]
                : confirmStoreAction.kind === 'bulk_free_stale'
                  ? [
                      `Marks all ${confirmStoreAction.target.count} stale bags (> ${maxStaleHours}h) as Unassigned (Free).`,
                      'Clears their rack slots and removes stale bag IDs from those orders so the queue starts fresh.',
                    ]
                  : confirmStoreAction.kind === 'undo_paste'
                    ? [
                        `Reverts ${confirmStoreAction.target.id} back to Pending Paste (${confirmStoreAction.target.short_code || ''}).`,
                        'Only confirm if the new QR sticker was not physically pasted yet.',
                      ]
                    : [
                        `Unlocks today's checked-out state for ${confirmStoreAction.target.name} so they can re-check in with their PIN.`,
                        'Previously completed work minutes and bags today remain preserved.',
                      ]
          }
          requireReason={confirmStoreAction.kind === 'delete_bag'}
          defaultReason={confirmStoreAction.kind === 'delete_bag' ? 'Damaged / junk bag' : ''}
          requireKeyword={
            confirmStoreAction.kind === 'delete_bag'
              ? 'DELETE'
              : confirmStoreAction.kind === 'bulk_free_stale'
                ? 'RELEASE'
                : ''
          }
          confirmLabel={
            confirmStoreAction.kind === 'delete_bag'
              ? 'Delete bag'
              : confirmStoreAction.kind === 'free_bag'
                ? 'Force-Free Bag'
                : confirmStoreAction.kind === 'bulk_free_stale'
                  ? 'Free Stale Bags'
                  : confirmStoreAction.kind === 'undo_paste'
                    ? 'Confirm Undo Paste'
                    : 'Allow re-check-in'
          }
          onConfirm={(reason) =>
            confirmStoreAction.kind === 'delete_bag'
              ? executeDeleteBag(confirmStoreAction.target, reason)
              : confirmStoreAction.kind === 'free_bag'
                ? handleUnassignBag(confirmStoreAction.target)
                : confirmStoreAction.kind === 'bulk_free_stale'
                  ? executeBulkFreeStale()
                  : confirmStoreAction.kind === 'undo_paste'
                    ? undoConfirmPasted(confirmStoreAction.target, confirmStoreAction.target.short_code || confirmStoreAction.target.id)
                    : executeReopenWorkerShift(confirmStoreAction.target)
          }
          onClose={() => setConfirmStoreAction(null)}
        />
      )}

      <ManagerAreaPickerModal
        open={Boolean(areaPickerState)}
        title={areaPickerState?.title || 'Assign Areas'}
        subtitle={areaPickerState?.subtitle}
        initialAreas={areaPickerState?.initialAreas || []}
        claimedByOther={areaClaimMap}
        showApplyAllShelvesOption={areaPickerState?.mode === 'rack'}
        onSave={async (nextAreas, { applyAllShelves }) => {
          if (!areaPickerState) return;
          if (areaPickerState.mode === 'rack') {
            await saveRackAreas(areaPickerState.rackCode, nextAreas, { applyAllShelves });
          } else if (areaPickerState.mode === 'shelf') {
            await saveShelfAreas(areaPickerState.rackCode, areaPickerState.shelf, nextAreas);
          } else if (areaPickerState.mode === 'slot') {
            await saveSlotAreas(areaPickerState.slotId, nextAreas);
          }
        }}
        onClose={() => setAreaPickerState(null)}
      />

      <BagHoverHost ordersByIdMap={ordersByIdMap} bagsByOrderIdMap={bagsByOrderIdMap} showRawPhone={showRawPhone} />
    </div>
  );
}
