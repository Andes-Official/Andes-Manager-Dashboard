import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  arrayUnion,
  doc,
  getDoc,
  increment,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Bike,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Edit3,
  Flag,
  LayoutGrid,
  Loader2,
  MessageCircle,
  Phone,
  PhoneOff,
  RefreshCw,
  RotateCcw,
  Search,
  Slash,
  Store,
  Table2,
  UserX,
  X,
} from 'lucide-react';
import { cancelOrderAsManager, db, maskPhone } from '../../firebase';
import { subscribeSharedRiders } from '../../lib/liveCollections';
import useRenderWindow from '../../hooks/useRenderWindow';
import { bagDisplayCode, effectiveOrderStatus } from '../../lib/darkStore';
import {
  formatShortIstDate,
  formatShortIstDateTime,
} from '../../lib/delayClassification';
import { buildCanonicalRiderIndex } from '../../lib/dispatchTracker';
import { resolveOrderRiderDisplay } from '../../lib/orders';
import { canCancelOrDeleteOrder } from '../../lib/partialDelivery';
import ManualDeliveryPaymentModal from './ManualDeliveryPaymentModal';
import { computeManualDeliveryPaymentPatch, getManualDeliveryDueState } from '../../lib/manualDeliveryPayment';
import { auth } from '../../firebase';
import { isPureStoreWalkIn } from '../../lib/walkIn';
import useLiveDelayData from '../../hooks/useLiveDelayData';
import { formatActionableError } from '../../lib/errorGuidance';
import ErrorAlertCard from '../ErrorAlertCard';
import { ActionMenu, RollingNumber, StatusPill, formatStatusLabel } from '../ui';
import CockpitChart from '../ui/CockpitChart';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { AssignRiderSheet } from './OrderActionSheets';

const DELAY_CATEGORY_FILTERS = [
  { id: 'all', label: 'All Ops Delays' },
  { id: 'pickup_delay', label: 'Pickup Delay' },
  { id: 'processing_delay', label: 'Processing Delay' },
  { id: 'delivery_delay', label: 'Delivery Delay' },
];

const HOLD_FILTERS = [
  { id: 'all', label: 'All Customer Delayed' },
  { id: 'rescheduled', label: 'Rescheduled' },
  { id: 'not_at_location', label: 'Not at Location' },
  { id: 'no_contact', label: 'No Contact' },
  { id: 'customer_denied', label: 'Customer Denied' },
  { id: 'rider_denied', label: 'Rider Denied / Issue' },
  { id: 'rewash', label: 'Rewash' },
];

const WALKIN_FILTERS = [
  { id: 'all', label: 'All Walk-Ins' },
  { id: 'past_due', label: 'Past Due Date' },
  { id: 'ready', label: 'Ready at Counter' },
  { id: 'in_store', label: 'In Store' },
];

const WA_DELIVERY_TEMPLATES = [
  {
    key: 'ready_delivery',
    title: 'Ready for Delivery',
    body: (name, label) =>
      `Hi ${name}, your Andes Laundry order ${label} is ready for delivery. Please reply with a convenient time slot today or tomorrow so our rider can drop it off.`,
  },
  {
    key: 'rider_tried',
    title: 'Rider Tried Reaching You',
    body: (name, label) =>
      `Hi ${name}, our rider tried reaching you for Andes order ${label}. Please share when you are available at your address so we can reattempt delivery.`,
  },
  {
    key: 'stored_finishing_rack',
    title: 'Stored Safely on Rack',
    body: (name, label) =>
      `Hi ${name}, your Andes Laundry order ${label} is stored safely on our finishing rack. Let us know when to schedule your delivery.`,
  },
];

const WA_PICKUP_TEMPLATES = [
  {
    key: 'pickup_reschedule',
    title: 'Pickup Reschedule',
    body: (name, label) =>
      `Hi ${name}, we noticed your Andes Laundry pickup ${label} is still pending. Please share a convenient time slot today or tomorrow so our rider can collect it.`,
  },
  {
    key: 'pickup_tried',
    title: 'Rider Tried Reaching You',
    body: (name, label) =>
      `Hi ${name}, our rider tried reaching you for pickup of Andes order ${label}. Please reply when you are available so we can reattempt pickup.`,
  },
  {
    key: 'pickup_confirm',
    title: 'Confirm Pickup Address',
    body: (name, label) =>
      `Hi ${name}, could you confirm your address and availability for Andes Laundry pickup ${label}? Our rider is ready to dispatch.`,
  },
];

const toDate = (v) => {
  if (!v) return null;
  if (typeof v.toDate === 'function') return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === 'string') {
    const parsed = new Date(v);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
};

const fmtDateTime = (d) =>
  d ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';

const fmtDay = (d) => (d ? d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }) : '');

function orderLabel(raw) {
  if (raw.globalOrderNumber && Number(raw.globalOrderNumber) > 0) return `#${raw.globalOrderNumber}`;
  const id = String(raw.id || '');
  return id.length > 6 ? `#${id.slice(0, 6)}` : `#${id}`;
}

function attemptCountOf(raw) {
  const explicit = Number(raw.contactAttemptCount || 0) || 0;
  const logsLen = Array.isArray(raw.contactAttemptLogs) ? raw.contactAttemptLogs.length : 0;
  return Math.max(explicit, logsLen);
}

function waDigits(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  return d.length === 10 ? `91${d}` : d;
}

function holdActionLabel(action) {
  switch (action) {
    case 'mark_delivered': return 'Marked Delivered';
    case 'cancel_order': return 'Cancelled';
    case 'rescheduled': return 'Customer Rescheduled';
    case 'rewash': return 'Rewash Hold';
    case 'not_at_location': return 'Customer Not Available';
    case 'no_contact': return 'Customer Unreachable';
    case 'rider_denied': return 'Rider Denied / Delivery Issue';
    default: return 'Customer Denied';
  }
}

function resolveDelayRacks(order, bags = []) {
  const out = new Set();
  for (const b of bags || []) {
    for (const cand of [b?.slot_id, b?.rack_slot, b?.conflict_slot_id]) {
      const s = String(cand || '').trim();
      if (s) out.add(s);
    }
  }
  for (const b of Array.isArray(order?.bags) ? order.bags : []) {
    const s = String(b?.slot_id || b?.rackSlot || b?.slotId || '').trim();
    if (s) out.add(s);
  }
  for (const cand of [order?.conflictSlotId, order?.rackSlot, order?.slotId, order?.deliveryRackSlot]) {
    const s = String(cand || '').trim();
    if (s) out.add(s);
  }
  return [...out];
}

function formatOverdueHours(order, delayInfo) {
  const hrs = Number(delayInfo?.delayHours || 0);
  if (hrs > 0) return `+${Math.round(hrs)}h`;
  const days = Number(delayInfo?.delayDays || 0);
  return days >= 1 ? `+${days * 24}h` : '';
}

export default function DelayedOnHoldTab({
  staffUser,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
  liveDelays = null,
  initialIntent = null,
}) {
  const { openCustomer, openOrderDetails, openOrderEditor, openBag, openRider } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const internalDelays = useLiveDelayData(!liveDelays);
  const activeDelays = liveDelays || internalDelays;
  const {
    loading,
    error: feedError,
    refresh,
    bagsByOrder,
    opsDelayedList,
    stuckList: rawStuckList,
    customerDelayedList,
    walkInList,
    counts: stats,
  } = activeDelays;
  const stuckList = rawStuckList || opsDelayedList.filter((x) => x.delayInfo?.isStuck);

  const [actionError, setActionError] = useState(null);
  const error = actionError || feedError;
  const [tab, setTab] = useState('delayed'); // delayed | stuck | denied | walkins
  const [delayCatFilter, setDelayCatFilter] = useState('all');
  const [holdFilter, setHoldFilter] = useState('all');
  const [walkInFilter, setWalkInFilter] = useState('all');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [viewMode, setViewMode] = useState('cards'); // 'cards' | 'table'
  const [openDispMenuId, setOpenDispMenuId] = useState(null);
  const [deliveryPayModal, setDeliveryPayModal] = useState(null); // { order, phase, dueState }
  const dispAnchorRefs = useRef(new Map());
  const toastTimerRef = useRef(null);
  const [busyId, setBusyId] = useState('');
  const [toast, setToast] = useState('');
  const [confirmModal, setConfirmModal] = useState(null);
  const [assigningOrder, setAssigningOrder] = useState(null);
  const [ridersList, setRidersList] = useState([]);
  const [contactModal, setContactModal] = useState(null);
  const [contactTemplate, setContactTemplate] = useState('ready_delivery');
  const [contactText, setContactText] = useState('');

  useEffect(() => {
    const unsub = subscribeSharedRiders(
      (payload) => setRidersList(payload?.riders || []),
      () => {},
    );
    return () => unsub();
  }, []);

  const riderIndex = useMemo(() => buildCanonicalRiderIndex(ridersList), [ridersList]);
  const resolveDelayRider = (order) => {
    const rd = resolveOrderRiderDisplay(order, riderIndex.allByKey);
    const rawId = rd.riderId || (rd.phase === 'pickup' ? (order?.pickupRiderId || order?.riderId) : (order?.deliveryRiderId || order?.riderId)) || '';
    const canon = rawId ? (riderIndex.allByKey.get(String(rawId).trim()) || null) : null;
    const name = canon?.name || rd.name || 'Unassigned';
    return {
      id: canon?.id || rawId,
      name,
      assigned: Boolean(rd.assigned || canon?.name || (name && name !== 'Unassigned')),
    };
  };

  useOverlayEscape(Boolean(confirmModal), () => { if (!busyId) setConfirmModal(null); });
  useOverlayEscape(Boolean(contactModal), () => setContactModal(null));

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  const actorName = staffUser?.name || staffUser?.displayName || staffUser?.email?.split('@')[0] || 'Manager';

  useEffect(() => {
    if (!initialIntent?.nonce) return;
    if (initialIntent.tab === 'denied') {
      setTab('denied');
      setHoldFilter('all');
    } else if (initialIntent.tab === 'stuck') {
      setTab('stuck');
    } else if (initialIntent.tab === 'walkins') {
      setTab('walkins');
      setWalkInFilter('all');
    } else if (initialIntent.tab === 'delayed') {
      setTab('delayed');
      setDelayCatFilter(initialIntent.cat || 'all');
    }
  }, [initialIntent?.nonce, initialIntent?.tab, initialIntent?.cat]);

  const showToast = (msg) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(''), 4000);
  };

  const delayCharts = useMemo(() => {
    const catData = [
      { name: 'Pickup', value: stats.pickup, color: '#ef4444' },
      { name: 'Processing', value: stats.processing, color: '#f59e0b' },
      { name: 'Delivery', value: stats.delivery, color: '#fb923c' },
      { name: 'Customer Delayed', value: stats.customer, color: '#a78bfa' },
    ].filter((x) => x.value > 0);
    const aging = { '<24h': 0, '1–2d': 0, '2–4d': 0, '4d+': 0 };
    for (const item of opsDelayedList) {
      const hrs = Number(item.delayInfo?.delayHours ?? (item.delayInfo?.delayDays || 0) * 24);
      if (hrs < 24) aging['<24h'] += 1;
      else if (hrs < 48) aging['1–2d'] += 1;
      else if (hrs < 96) aging['2–4d'] += 1;
      else aging['4d+'] += 1;
    }
    return {
      splitOption: {
        tooltip: { trigger: 'item', formatter: (p) => `<b>${p.name}</b>: ${p.value} (${p.percent}%)` },
        legend: { bottom: 0, itemWidth: 8, itemHeight: 8, textStyle: { fontSize: 10 } },
        series: [{
          type: 'pie',
          radius: ['46%', '74%'],
          center: ['50%', '40%'],
          label: { show: false },
          data: catData.map((x) => ({ name: x.name, value: x.value, itemStyle: { color: x.color } })),
        }],
      },
      agingOption: {
        grid: { left: 10, right: 16, top: 14, bottom: 24, containLabel: true },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        xAxis: { type: 'category', data: Object.keys(aging) },
        yAxis: { type: 'value', minInterval: 1 },
        series: [{
          name: 'Orders',
          type: 'bar',
          barMaxWidth: 28,
          data: Object.entries(aging).map(([k, v]) => ({
            value: v,
            itemStyle: {
              color: k === '4d+' ? '#ef4444' : k === '2–4d' ? '#f97316' : k === '1–2d' ? '#f59e0b' : '#38bdf8',
              borderRadius: [5, 5, 0, 0],
            },
          })),
        }],
      },
    };
  }, [stats, opsDelayedList]);

  const visibleList = useMemo(() => {
    const base = tab === 'delayed' ? opsDelayedList : tab === 'stuck' ? stuckList : tab === 'denied' ? customerDelayedList : walkInList;
    const q = deferredSearch.trim().toLowerCase();
    return base.filter(({ order: o, bags, delayInfo }) => {
      if (tab === 'delayed' && delayCatFilter !== 'all' && delayInfo.category !== delayCatFilter) {
        return false;
      }
      if (tab === 'denied' && holdFilter !== 'all' && delayInfo.subReason !== holdFilter) {
        return false;
      }
      if (tab === 'walkins') {
        if (walkInFilter === 'past_due' && !(delayInfo.delayDays >= 1)) return false;
        if (walkInFilter === 'ready' && delayInfo.phase !== 'delivery') return false;
        if (walkInFilter === 'in_store' && delayInfo.phase === 'delivery') return false;
      }
      if (!q) return true;
      const bagText = bags.map((b) => `${bagDisplayCode(b)} ${b.slot_id || ''}`).join(' ');
      const hay = `${orderLabel(o)} ${o.id} ${o.userName || ''} ${o.userMobile || o.phone || ''} ${o.area || ''} ${o.deliveryRiderName || o.riderName || ''} ${delayInfo.delayText} ${bagText}`.toLowerCase();
      return hay.includes(q);
    });
  }, [tab, opsDelayedList, stuckList, customerDelayedList, walkInList, delayCatFilter, holdFilter, walkInFilter, deferredSearch]);

  const listWin = useRenderWindow(visibleList.length, {
    initialCount: 60,
    step: 60,
    resetKey: `${tab}|${delayCatFilter}|${holdFilter}|${walkInFilter}|${deferredSearch}`,
  });

  const escalatePriority = async (order, bags, delayInfo) => {
    if (isViewer) return;
    const oid = String(order.id || '').trim();
    if (!oid || busyId) return;
    setBusyId(oid);
    try {
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'cartdetails', oid),
        {
          priorityPinned: true,
          isPriority: true,
          priorityReason: delayInfo.category,
          priorityTier: delayInfo.priorityTier,
          updatedAt: now,
        },
        { merge: true },
      );
      for (const b of bags) {
        batch.set(
          doc(db, 'jute_bags', b.id),
          {
            priority_pinned: true,
            priority_pin_note: delayInfo.delayText,
            updated_at: now,
          },
          { merge: true },
        );
      }
      await batch.commit();
      showToast(`Escalated ${orderLabel(order)} (${delayInfo.priorityTier} · ${delayInfo.categoryLabel})`);
    } catch (err) {
      setActionError(err);
      showToast(formatActionableError(err, `Escalate ${orderLabel(order)}`));
    } finally {
      setBusyId('');
    }
  };

  const applyDisposition = async (order, action, phase = 'delivery', paymentChoice = null) => {
    if (isViewer) return;
    const oid = String(order.id || '').trim();
    if (!oid || busyId) return;
    if (action === 'mark_delivered' && !paymentChoice) {
      const dueState = getManualDeliveryDueState(order);
      if (dueState.requiresPaymentPrompt) {
        setConfirmModal(null);
        setDeliveryPayModal({ order, phase, dueState });
        return;
      }
    }
    const bags = bagsByOrder[oid] || [];
    const label = orderLabel(order);
    setBusyId(oid);
    setConfirmModal(null);
    try {
      const now = serverTimestamp();
      if (action === 'mark_delivered') {
        const actorEmail = auth.currentUser?.email || actorName || 'manager';
        const actorDisp = auth.currentUser?.displayName || actorName || actorEmail;
        const actorUid = auth.currentUser?.uid || '';
        const actorRole = isDeveloper ? 'developer' : isAdmin ? 'admin' : 'manager';
        const payPatch = computeManualDeliveryPaymentPatch(
          order,
          paymentChoice || {},
          { email: actorEmail, name: actorDisp, uid: actorUid, role: actorRole },
          { source: 'manager_dashboard', timestampFactory: () => now },
        );
        const batch = writeBatch(db);
        const affectedSlots = new Map();
        for (const b of bags) {
          batch.set(doc(db, 'jute_bags', b.id), {
            status: 'unassigned',
            bag_stage: '',
            service_lane: null,
            slot_id: null,
            current_order_id: null,
            current_collection: null,
            current_customer_name: null,
            current_service: null,
            order_global_number: null,
            order_number: null,
            globalOrderNumber: null,
            conflict_flag: false,
            conflict_reason: null,
            conflict_slot_id: null,
            conflict_order_id: null,
            awaiting_crate_return: true,
            updated_at: now,
          }, { merge: true });
          const sid = String(b.slot_id || '').trim().toUpperCase();
          if (sid) {
            if (!affectedSlots.has(sid)) affectedSlots.set(sid, new Set());
            affectedSlots.get(sid).add(b.id);
          }
        }
        const slotEntries = [...affectedSlots.entries()];
        const slotSnaps = await Promise.all(
          slotEntries.map(([sid]) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
        );
        slotEntries.forEach(([sid, rem], idx) => {
          const sSnap = slotSnaps[idx];
          if (sSnap?.exists()) {
            const cur = Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : [];
            const next = cur.filter((id) => !rem.has(id));
            batch.set(doc(db, 'dark_store_slots', sid), { bagIds: next, usedUnits: next.length, updatedAt: now }, { merge: true });
          }
        });
        batch.set(doc(db, 'cartdetails', oid), {
          status: 'delivered',
          zoneStatus: 'delivered',
          deliveredAt: now,
          deliveredMarkedAt: now,
          deliveryCompletedAt: now,
          deliveredReason: 'manual_delay_disposition',
          completedAt: now,
          juteBagsDelivered: true,
          juteBagIds: [],
          readyBagIds: [],
          bags: [],
          updatedAt: now,
          ...payPatch,
        }, { merge: true });
        await batch.commit();
        setDeliveryPayModal(null);
      } else if (action === 'cancel_order') {
        const guard = canCancelOrDeleteOrder(order);
        if (!guard.allowed) {
          showToast(guard.reason || 'Order cannot be cancelled.');
          return;
        }
        await cancelOrderAsManager(oid, `Cancelled from Delays & Issues by ${actorName}`);
      } else if (action === 'rescheduled') {
        const tomorrowIst = new Date(Date.now() + 5.5 * 3600e3 + 86400e3).toISOString().slice(0, 10);
        const patch = phase === 'pickup'
          ? {
              holdReason: 'rescheduled',
              pickupDate: tomorrowIst,
              updatedAt: now,
            }
          : {
              holdReason: 'rescheduled',
              deliveryDenied: true,
              zoneStatus: 'rescheduled_return',
              dropDate: tomorrowIst,
              updatedAt: now,
            };
        const batch = writeBatch(db);
        batch.set(doc(db, 'cartdetails', oid), patch, { merge: true });
        if (phase !== 'pickup') {
          for (const b of bags) {
            batch.set(doc(db, 'jute_bags', b.id), { bag_stage: 'rescheduled_return', updated_at: now }, { merge: true });
          }
        }
        await batch.commit();
      } else if (action === 'rewash') {
        const batch = writeBatch(db);
        batch.set(
          doc(db, 'cartdetails', oid),
          {
            isRewash: true,
            rewash: true,
            holdReason: 'rewash',
            zoneStatus: 'reached laundry facility',
            status: 'reached laundry facility',
            updatedAt: now,
          },
          { merge: true },
        );
        for (const b of bags) {
          batch.set(doc(db, 'jute_bags', b.id), { bag_stage: 'at_store_intake', updated_at: now }, { merge: true });
        }
        await batch.commit();
      } else if (action === 'not_at_location') {
        const nextCheck = Timestamp.fromDate(new Date(Date.now() + 7 * 86400e3));
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'not_at_location',
            deliveryDenied: true,
            nextWeeklyCheckAt: nextCheck,
            updatedAt: now,
          },
          { merge: true },
        );
      } else if (action === 'rider_denied') {
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'rider_denied',
            riderDenied: true,
            deliveryDenied: true,
            updatedAt: now,
          },
          { merge: true },
        );
      } else {
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'no_contact',
            deliveryDenied: true,
            contactAttemptCount: increment(1),
            lastContactAttemptAt: now,
            contactAttemptLogs: arrayUnion({
              channel: 'call',
              template: 'no_contact',
              note: 'Marked No Contact from Manager Dashboard',
              at: Timestamp.now(),
              by: actorName,
            }),
            updatedAt: now,
          },
          { merge: true },
        );
      }
      showToast(`Updated ${label} · ${holdActionLabel(action)}`);
    } catch (err) {
      setActionError(err);
      showToast(formatActionableError(err, `Update ${label}`));
    } finally {
      setBusyId('');
    }
  };

  const openContact = (order, phase = 'delivery') => {
    const first = String(order.userName || 'there').trim().split(' ')[0] || 'there';
    const label = orderLabel(order);
    const tpls = phase === 'pickup' ? WA_PICKUP_TEMPLATES : WA_DELIVERY_TEMPLATES;
    setContactTemplate(tpls[0].key);
    setContactText(tpls[0].body(first, label));
    setContactModal({ order, phase });
  };

  const logContactAttempt = async (order, channel, note, openWa = false) => {
    if (isViewer) return;
    const oid = String(order.id || '').trim();
    if (!oid) return;
    const label = orderLabel(order);
    const phone = order.userMobile || order.phone || order.mobile || '';
    try {
      await setDoc(
        doc(db, 'cartdetails', oid),
        {
          contactAttemptCount: increment(1),
          lastContactAttemptAt: serverTimestamp(),
          contactAttemptLogs: arrayUnion({
            channel,
            template: contactTemplate,
            note: String(note || '').trim(),
            at: Timestamp.now(),
            by: actorName,
          }),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
      showToast(`Logged ${channel} attempt for ${label}`);
      if (openWa) {
        const digits = waDigits(phone);
        if (digits) window.open(`https://wa.me/${digits}?text=${encodeURIComponent(note)}`, '_blank', 'noopener,noreferrer');
      }
      setContactModal(null);
    } catch (err) {
      setActionError(err);
      showToast(formatActionableError(err, `Log attempt for ${label}`));
    }
  };

  const kpiCards = [
    { label: 'Pickup Delayed', value: stats.pickup, color: 'var(--ck-danger)', onClick: () => { setTab('delayed'); setDelayCatFilter('pickup_delay'); } },
    { label: 'Processing Delayed', value: stats.processing, color: 'var(--ck-warn)', onClick: () => { setTab('delayed'); setDelayCatFilter('processing_delay'); } },
    { label: 'Delivery Delayed', value: stats.delivery, color: 'var(--ck-warn)', onClick: () => { setTab('delayed'); setDelayCatFilter('delivery_delay'); } },
    { label: 'Stuck (>3d)', value: stuckList.length, color: 'var(--ck-danger)', onClick: () => setTab('stuck') },
    { label: 'Customer Delayed', value: stats.customer, color: 'var(--ck-violet)', onClick: () => { setTab('denied'); setHoldFilter('all'); } },
    { label: 'Walk-In Orders', value: stats.walkIn || 0, color: 'var(--ck-accent-2)', onClick: () => { setTab('walkins'); setWalkInFilter('all'); } },
    { label: 'Ops Delayed Total', value: stats.opsTotal, color: 'var(--ck-accent-2)', onClick: () => { setTab('delayed'); setDelayCatFilter('all'); } },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {toast && (
        <div
          style={{
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-accent-border)',
            color: 'var(--ck-text)',
            padding: '10px 14px',
            borderRadius: 12,
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
        </div>
      )}

      {/* Flat Hairline 5-Cell Delay Breakdown Scoreboard */}
      <div
        className="ck-bento"
        style={{
          padding: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 1,
          background: 'var(--ck-border)',
        }}
      >
        {kpiCards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={c.onClick}
            style={{
              textAlign: 'left',
              padding: '12px 15px',
              border: 'none',
              background: 'var(--ck-surface)',
              cursor: 'pointer',
              transition: 'background 130ms var(--ck-ease)',
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>{c.label}</div>
            <div className="tabular" style={{ fontSize: 22, fontWeight: 700, color: c.value > 0 ? c.color : 'var(--ck-text-dim)', marginTop: 4 }}><RollingNumber value={c.value} loading={loading} skeletonWidth="2.8ch" /></div>
          </button>
        ))}
      </div>

      {/* Delay Category & Aging Breakdown Charts */}
      {(stats.opsTotal > 0 || stats.customer > 0) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 10 }}>
          <CockpitChart
            title="Delay & Customer Delayed Split"
            explainer={{
              title: 'Order Delay Priority Tree',
              formula: 'P0 Pickup (1) > P0/P1 Processing (2) > P1 Delivery (3) > Customer Delayed (4) > Walk-Ins (separate tab)',
              algorithm: '24h SLA for Ultra-Fast, 48h for Standard. Customer Delayed orders and Walk-Ins stay isolated from ops delays.',
              source: 'delayClassification.js · summarizeLiveDelays()',
            }}
            height={160}
            option={delayCharts.splitOption}
          />
          <CockpitChart
            title="Ops Delay Aging Buckets"
            subtitle="Overdue operational orders by delay duration"
            height={160}
            empty={stats.opsTotal === 0}
            emptyText="No operational delays"
            option={delayCharts.agingOption}
          />
        </div>
      )}

      <div
        className="ck-surface"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 12px',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            gap: 3,
            padding: 3,
            borderRadius: 10,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            onClick={() => setTab('delayed')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 11px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5,
              background: tab === 'delayed' ? 'var(--ck-surface)' : 'transparent',
              color: tab === 'delayed' ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              fontWeight: tab === 'delayed' ? 700 : 500,
              boxShadow: tab === 'delayed' ? 'var(--ck-shadow-sm)' : 'none',
            }}
          >
            <AlertTriangle size={13} style={{ color: 'var(--ck-warn)' }} /> Ops Delays ({opsDelayedList.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('stuck')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 11px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5,
              background: tab === 'stuck' ? 'var(--ck-surface)' : 'transparent',
              color: tab === 'stuck' ? 'var(--ck-danger)' : 'var(--ck-text-dim)',
              fontWeight: tab === 'stuck' ? 700 : 500,
              boxShadow: tab === 'stuck' ? 'var(--ck-shadow-sm)' : 'none',
            }}
          >
            <AlertTriangle size={13} style={{ color: 'var(--ck-danger)' }} /> Stuck &gt;3d ({stuckList.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('denied')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 11px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5,
              background: tab === 'denied' ? 'var(--ck-surface)' : 'transparent',
              color: tab === 'denied' ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              fontWeight: tab === 'denied' ? 700 : 500,
              boxShadow: tab === 'denied' ? 'var(--ck-shadow-sm)' : 'none',
            }}
          >
            <UserX size={13} style={{ color: 'var(--ck-violet)' }} /> Customer Delayed ({customerDelayedList.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('walkins')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 11px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12.5,
              background: tab === 'walkins' ? 'var(--ck-surface)' : 'transparent',
              color: tab === 'walkins' ? 'var(--ck-text)' : 'var(--ck-text-dim)',
              fontWeight: tab === 'walkins' ? 700 : 500,
              boxShadow: tab === 'walkins' ? 'var(--ck-shadow-sm)' : 'none',
            }}
          >
            <Store size={13} style={{ color: 'var(--ck-accent-2)' }} /> Walk-Ins ({walkInList.length})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', flex: '1 1 240px', justifyContent: 'flex-end' }}>
          <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 0 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ck-text-muted)' }} />
            <input
              type="text"
              className="ck-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Order #, name, phone, bag, rack..."
              style={{ paddingLeft: 30, width: '100%', minWidth: 0, height: 34 }}
            />
          </div>
          <div
            style={{
              display: 'inline-flex', padding: 2, borderRadius: 9, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)',
            }}
          >
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              title="Cards view"
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, borderRadius: 7, border: 'none', cursor: 'pointer', background: viewMode === 'cards' ? 'var(--ck-surface)' : 'transparent', color: viewMode === 'cards' ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}
            >
              <LayoutGrid size={13} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              title="Compact table view"
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, borderRadius: 7, border: 'none', cursor: 'pointer', background: viewMode === 'table' ? 'var(--ck-surface)' : 'transparent', color: viewMode === 'table' ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}
            >
              <Table2 size={13} />
            </button>
          </div>
          <button type="button" className="ck-btn-secondary" style={{ height: 34, padding: '0 11px', fontSize: 12 }} onClick={() => refresh()}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>

      {tab === 'delayed' ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {DELAY_CATEGORY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setDelayCatFilter(f.id)}
              className={delayCatFilter === f.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
            >
              {f.label}
            </button>
          ))}
        </div>
      ) : tab === 'denied' ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {HOLD_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setHoldFilter(f.id)}
              className={holdFilter === f.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
            >
              {f.label}
            </button>
          ))}
        </div>
      ) : tab === 'stuck' ? (
        <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', padding: '2px 4px' }}>
          Orders overdue for more than 3 days requiring immediate escalation or resolution.
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {WALKIN_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setWalkInFilter(f.id)}
              className={walkInFilter === f.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <ErrorAlertCard
          error={error}
          context="Delayed Orders & Customer Delayed"
          onRetry={() => { setActionError(null); refresh(); }}
          onDismiss={() => setActionError(null)}
        />
      )}

      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 32, justifyContent: 'center', color: 'var(--ck-text-dim)' }}>
          <Loader2 size={18} className="spin" /> Loading delayed, customer-delayed &amp; walk-in orders...
        </div>
      ) : visibleList.length === 0 ? (
        <div
          className="ck-card"
          style={{
            borderStyle: 'dashed',
            padding: 36,
            textAlign: 'center',
            color: 'var(--ck-text-dim)',
          }}
        >
          <CheckCircle2 size={22} style={{ margin: '0 auto 8px', color: 'var(--ck-accent-2)' }} />
          <div style={{ fontWeight: 700 }}>
            {tab === 'delayed'
              ? 'No operational delays match this filter.'
              : tab === 'stuck'
                ? 'No stuck orders older than 3 days.'
                : tab === 'denied'
                  ? 'No customer-delayed orders match this filter.'
                  : 'No walk-in orders match this filter.'}
          </div>
        </div>
      ) : viewMode === 'table' ? (
        <div className="ck-table-wrap">
          <table className="ck-table" style={{ minWidth: 880 }}>
            <thead>
              <tr>
                <th>Order #</th>
                <th>Customer &amp; Area</th>
                <th>Delay / Hold</th>
                <th>Scheduled</th>
                <th>Rider / Bags</th>
                <th style={{ textAlign: 'right' }}>Attempts</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleList.slice(0, listWin.visibleCount).map(({ order: o, bags, delayInfo }) => {
                const label = orderLabel(o);
                const rawPhone = o.userMobile || o.phone || o.mobile || '';
                const phoneDigits = String(rawPhone).replace(/\D/g, '');
                const isBadPhone = Boolean(phoneDigits && (/^(\d)\1{9}$/.test(phoneDigits.slice(-10)) || /^0{6,}/.test(phoneDigits)));
                const phone = isBadPhone ? '' : rawPhone;
                const displayPhone = isBadPhone ? 'No valid phone' : (phone ? maskPhone(phone, showRawPhone) : '');
                const bagCodes = [...new Set(bags.map((b) => bagDisplayCode(b)).filter(Boolean))];
                const attempts = attemptCountOf(o);
                const isPinned = Boolean(o.priorityPinned || o.isPriority);
                const pureWalkIn = isPureStoreWalkIn(o);
                const riderMeta = resolveDelayRider(o);
                const tblRacks = resolveDelayRacks(o, bags);
                const cancelGuard = canCancelOrDeleteOrder(o);
                const tone = pureWalkIn && !delayInfo.isCustomerHold
                  ? 'blue'
                  : delayInfo.isCustomerHold
                    ? 'violet'
                    : delayInfo.category === 'pickup_delay'
                      ? 'danger'
                      : 'warn';
                const dispOpen = openDispMenuId === `tbl_${o.id}`;
                return (
                  <tr key={o.id} onClick={() => openOrderDetails(o.id)} style={{ cursor: 'pointer' }}>
                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="ck-link-btn tabular" style={{ fontWeight: 700 }} onClick={() => openOrderEditor(o.id)}>
                        {label}
                      </button>
                      <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
                        <StatusPill tone="blue" size="xs" label={delayInfo.priorityTier} title={delayInfo.priorityLabel || delayInfo.delayText} />
                        {isPinned && <StatusPill tone="sky" size="xs" label="Pinned" />}
                      </div>
                    </td>
                    <td>
                      <button type="button" className="ck-link-btn" style={{ fontWeight: 600 }} onClick={(e) => { e.stopPropagation(); openCustomer({ userId: o.userId || o.uid || '', name: o.userName || 'Customer', phone, address: o.address || '', orderId: o.id, order: o }); }}>
                        {o.userName || 'Customer'}
                      </button>
                      <div style={{ fontSize: 11.5, color: isBadPhone ? 'var(--ck-danger)' : 'var(--ck-text-dim)' }}>{[o.area, displayPhone].filter(Boolean).join(' · ') || '—'}</div>
                    </td>
                    <td>
                      <StatusPill tone={tone} size="xs" label={delayInfo.delayText} />
                      <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                        {delayInfo.isCustomerHold ? 'Customer Delayed' : formatStatusLabel(effectiveOrderStatus(o) || 'pending')}
                      </div>
                    </td>
                    <td className="tabular" style={{ fontSize: 11.5, whiteSpace: 'nowrap', color: 'var(--ck-text-dim)' }}>
                      <div>P: {formatShortIstDate(delayInfo.pickupDay)}</div>
                      <div>{delayInfo.isCustomerHold ? 'D: On hold' : `D: ${formatShortIstDate(delayInfo.dropDay)}`}</div>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div>{pureWalkIn ? 'Store Counter' : riderMeta.name}</div>
                      {(bagCodes.length > 0 || tblRacks.length > 0) && (
                        <div style={{ fontSize: 10.5, fontFamily: 'ui-monospace, monospace', color: 'var(--ck-text-muted)' }}>
                          {[bagCodes.join(', '), tblRacks.length ? `Rack ${tblRacks.join(', ')}` : ''].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>{attempts}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap', position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                        {!isViewer && !isPinned && delayInfo.isOperationalDelay && (
                          <button type="button" className="ck-btn-primary" disabled={busyId === o.id} title="Prioritize order" aria-label="Prioritize order" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => escalatePriority(o, bags, delayInfo)}>
                            <Flag size={11} />
                          </button>
                        )}
                        {phone && (
                          <a href={`tel:${phone}`} className="ck-btn-secondary" title="Call customer" aria-label="Call customer" style={{ padding: '4px 8px', fontSize: 11, textDecoration: 'none' }}>
                            <Phone size={11} />
                          </a>
                        )}
                        {!isViewer && (
                          <button type="button" className="ck-btn-secondary" disabled={isBadPhone || !phone} title={isBadPhone || !phone ? 'No valid phone number on order' : undefined} style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => !isBadPhone && phone && openContact(o, delayInfo.phase)}>
                            <MessageCircle size={11} /> WA
                          </button>
                        )}
                        {!isViewer && (
                          <>
                            <button
                              ref={(el) => {
                                if (el) dispAnchorRefs.current.set(`tbl_${o.id}`, el);
                                else dispAnchorRefs.current.delete(`tbl_${o.id}`);
                              }}
                              type="button"
                              className="ck-btn-ghost"
                              style={{ padding: '4px 8px', fontSize: 11, border: '1px solid var(--ck-border)' }}
                              onClick={() => setOpenDispMenuId(dispOpen ? null : `tbl_${o.id}`)}
                            >
                              Disposition <ChevronDown size={11} />
                            </button>
                            {dispOpen && (
                            <ActionMenu
                              open={dispOpen}
                              onClose={() => setOpenDispMenuId(null)}
                              anchorRef={{ get current() { return dispAnchorRefs.current.get(`tbl_${o.id}`) || null; } }}
                              minWidth={205}
                              ariaLabel={`Disposition actions for ${label}`}
                            >
                              {!pureWalkIn && (
                                <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setAssigningOrder(o); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><Bike size={12} /> Assign Rider</span></button>
                              )}
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); openOrderEditor(o.id); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><Edit3 size={12} /> Open in Order Editor</span></button>
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'mark_delivered', title: `Mark ${label} Delivered?`, body: 'Marks this order delivered and releases all linked jute bags back to unassigned.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center', color: 'var(--ck-ok)' }}><CheckCircle2 size={12} /> Mark Delivered</span></button>
                              {cancelGuard.allowed && (
                                <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'cancel_order', title: `Cancel ${label}?`, body: 'Cancels this order and updates status across all dashboards.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center', color: 'var(--ck-danger)' }}><Slash size={12} /> Cancel Order</span></button>
                              )}
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rescheduled', title: `Reschedule ${label} to Tomorrow?`, body: delayInfo.phase === 'pickup' ? 'Moves pickup date to tomorrow and marks order rescheduled.' : 'Sets delivery date to tomorrow, marks order rescheduled, and moves linked bags to rescheduled_return.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><CalendarClock size={12} /> Reschedule Tomorrow</span></button>
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'not_at_location', title: `Mark ${label} Not at Location?`, body: 'Keeps bags on finishing rack and schedules a 7-day weekly check.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><UserX size={12} /> Not at Location</span></button>
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'no_contact', title: `Mark ${label} No Contact?`, body: 'Marks order unreachable and increments the contact attempt counter.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><PhoneOff size={12} /> No Contact</span></button>
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rider_denied', title: `Mark ${label} Rider Denied / Issue?`, body: 'Moves this order out of operational delays into Customer Delayed for review.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><AlertTriangle size={12} /> Rider Denied / Issue</span></button>
                              <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rewash', title: `Send ${label} for Rewash?`, body: 'Flags order as Rewash and moves linked bags back to at_store_intake.' }); }}><span style={{ display: 'inline-flex', gap: 7, alignItems: 'center' }}><RotateCcw size={12} /> Rewash</span></button>
                            </ActionMenu>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))',
            gap: 12,
          }}
        >
          {visibleList.slice(0, listWin.visibleCount).map(({ order: o, bags, delayInfo }) => {
            const label = orderLabel(o);
            const rawPhone = o.userMobile || o.phone || o.mobile || '';
            const phoneDigits = String(rawPhone).replace(/\D/g, '');
            const isBadPhone = Boolean(phoneDigits && (/^(\d)\1{9}$/.test(phoneDigits.slice(-10)) || /^0{6,}/.test(phoneDigits)));
            const phone = isBadPhone ? '' : rawPhone;
            const displayPhone = isBadPhone ? 'No valid phone' : (phone ? maskPhone(phone, showRawPhone) : '');
            const bagCodes = [...new Set(bags.map((b) => bagDisplayCode(b)).filter(Boolean))];
            const racks = resolveDelayRacks(o, bags);
            const pureWalkIn = isPureStoreWalkIn(o);
            const riderMeta = resolveDelayRider(o);
            const cancelGuard = canCancelOrDeleteOrder(o);
            const attempts = attemptCountOf(o);
            const lastContact = toDate(o.lastContactAttemptAt);
            const nextCheck = toDate(o.nextWeeklyCheckAt);
            const readyWeekly = attempts >= 3 && (delayInfo.subReason === 'no_contact' || delayInfo.subReason === 'not_at_location');
            const isPinned = Boolean(o.priorityPinned || o.isPriority);
            const overdueHrs = delayInfo.isOperationalDelay ? formatOverdueHours(o, delayInfo) : '';
            const tone = pureWalkIn && !delayInfo.isCustomerHold
              ? 'blue'
              : delayInfo.isCustomerHold
                ? 'violet'
                : delayInfo.category === 'pickup_delay'
                  ? 'danger'
                  : 'warn';

            return (
              <div
                key={o.id}
                className="ck-card"
                onClick={() => openOrderDetails(o.id)}
                style={{
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="ck-link-btn tabular"
                      style={{ fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}
                      title="Open in Order Editor"
                      onClick={() => openOrderEditor(o.id)}
                    >
                      Order {label}
                    </button>
                    <StatusPill tone="blue" size="xs" label={delayInfo.priorityTier} title={delayInfo.priorityLabel || delayInfo.delayText} />
                    {overdueHrs && <StatusPill tone="danger" size="xs" label={overdueHrs} />}
                    {isPinned && <StatusPill tone="sky" size="xs" label="Pinned" />}
                  </div>
                  <StatusPill tone={tone} size="xs" label={delayInfo.delayText} />
                </div>

                {readyWeekly && (
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-warn)', background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 8, padding: '5px 9px' }}>
                    3+ attempts · Ready for 7-day check
                  </div>
                )}

                <div className="tabular" style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', fontWeight: 500, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    className="ck-link-btn"
                    style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                    title="Open customer dossier"
                    onClick={(e) => {
                      e.stopPropagation();
                      openCustomer({
                        userId: o.userId || o.uid || '',
                        name: o.userName || 'Customer',
                        phone,
                        address: o.address || '',
                        orderId: o.id,
                        order: o,
                      });
                    }}
                  >
                    {o.userName || 'Customer'}
                  </button>
                  {displayPhone && <><span>·</span><span>{displayPhone}</span></>}
                  {o.area && <><span>·</span><span>{o.area}</span></>}
                </div>

                <div className="tabular" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', borderRadius: 8, padding: '6px 9px', fontSize: 11, color: 'var(--ck-text-dim)' }}>
                  <span>Booked: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDateTime(delayInfo.bookedMs)}</strong></span>
                  <span>·</span>
                  <span>Pickup: <strong style={{ color: 'var(--ck-text)' }}>{formatShortIstDate(delayInfo.pickupDay)}</strong></span>
                  <span>·</span>
                  <span>Drop: <strong style={{ color: 'var(--ck-text)' }}>{delayInfo.isCustomerHold && delayInfo.delayDays >= 2 ? `On hold (${delayInfo.delayDays}d)` : formatShortIstDate(delayInfo.dropDay)}</strong></span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                  <StatusPill
                    tone={delayInfo.isCustomerHold ? 'violet' : 'neutral'}
                    size="xs"
                    label={delayInfo.isCustomerHold ? 'Customer Delayed' : formatStatusLabel(effectiveOrderStatus(o) || 'pending')}
                  />
                  <span>
                    Rider:{' '}
                    {pureWalkIn ? (
                      <strong style={{ color: 'var(--ck-text)' }}>Store Counter</strong>
                    ) : riderMeta.assigned ? (
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                        title="Open rider profile"
                        onClick={(e) => { e.stopPropagation(); openRider(riderMeta.id || riderMeta.name); }}
                      >
                        {riderMeta.name}
                      </button>
                    ) : (
                      <strong style={{ color: 'var(--ck-text)' }}>Unassigned</strong>
                    )}
                  </span>
                  <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    Bags:{' '}
                    {bagCodes.length ? bagCodes.map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openBag(code); }}
                        title={`Open bag ${code} on Dark Store floor`}
                        style={{
                          border: '1px solid var(--ck-border-strong)',
                          background: 'var(--ck-surface-2)',
                          color: 'var(--ck-text)',
                          borderRadius: 5,
                          padding: '1px 5px',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {code}
                      </button>
                    )) : <strong style={{ color: 'var(--ck-text)' }}>None</strong>}
                  </span>
                  <span className="tabular">Rack: <strong style={{ color: 'var(--ck-text)' }}>{racks.length ? racks.join(', ') : '—'}</strong></span>
                  <span className="tabular">Attempts: <strong style={{ color: 'var(--ck-text)' }}>{attempts}</strong></span>
                  {lastContact && <span className="tabular">Last: {fmtDateTime(lastContact)}</span>}
                  {nextCheck && <span className="tabular">Check: {fmtDay(nextCheck)}</span>}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2, paddingTop: 10, borderTop: '1px solid var(--ck-border)', position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                  {!isViewer && !isPinned && delayInfo.isOperationalDelay && (
                    <button
                      type="button"
                      className="ck-btn-primary"
                      disabled={busyId === o.id}
                      onClick={() => escalatePriority(o, bags, delayInfo)}
                      style={{ fontSize: 11.5, padding: '6px 10px' }}
                    >
                      <Flag size={12} /> Prioritize
                    </button>
                  )}
                  {phone && (
                    <a href={`tel:${phone}`} className="ck-btn-secondary" style={{ fontSize: 11.5, padding: '6px 10px', textDecoration: 'none' }}>
                      <Phone size={12} /> Call
                    </a>
                  )}
                  {!isViewer && (
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      disabled={isBadPhone || !phone}
                      title={isBadPhone || !phone ? 'No valid phone number on order' : undefined}
                      onClick={() => !isBadPhone && phone && openContact(o, delayInfo.phase)}
                      style={{ fontSize: 11.5, padding: '6px 10px', color: 'var(--ck-accent-2)' }}
                    >
                      <MessageCircle size={12} /> WhatsApp
                    </button>
                  )}
                  {!isViewer && (
                    <div style={{ position: 'relative', marginLeft: 'auto' }}>
                      <button
                        ref={(el) => {
                          if (el) dispAnchorRefs.current.set(o.id, el);
                          else dispAnchorRefs.current.delete(o.id);
                        }}
                        type="button"
                        className="ck-btn-ghost"
                        disabled={busyId === o.id}
                        onClick={() => setOpenDispMenuId(openDispMenuId === o.id ? null : o.id)}
                        style={{ fontSize: 11.5, padding: '6px 10px', border: '1px solid var(--ck-border-strong)' }}
                      >
                        Disposition <ChevronDown size={12} />
                      </button>
                      {openDispMenuId === o.id && (
                      <ActionMenu
                        open={openDispMenuId === o.id}
                        onClose={() => setOpenDispMenuId(null)}
                        anchorRef={{ get current() { return dispAnchorRefs.current.get(o.id) || null; } }}
                        minWidth={205}
                        ariaLabel={`Disposition actions for ${label}`}
                      >
                        {!pureWalkIn && (
                          <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setAssigningOrder(o); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><Bike size={12} /> Assign Rider</span>
                          </button>
                        )}
                        <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); openOrderEditor(o.id); }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><Edit3 size={12} /> Open in Order Editor</span>
                        </button>
                        <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'mark_delivered', title: `Mark ${label} Delivered?`, body: 'Marks this order delivered and releases all linked jute bags back to unassigned.' }); }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--ck-ok)' }}><CheckCircle2 size={12} /> Mark Delivered</span>
                        </button>
                        {cancelGuard.allowed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'cancel_order', title: `Cancel ${label}?`, body: 'Cancels this order and updates status across all dashboards.' }); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--ck-danger)' }}><Slash size={12} /> Cancel Order</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="ck-store-opt"
                          onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rescheduled', title: `Reschedule ${label} to Tomorrow?`, body: delayInfo.phase === 'pickup' ? 'Moves pickup date to tomorrow and marks order rescheduled.' : 'Sets delivery date to tomorrow, marks order rescheduled, and moves linked bags to rescheduled_return.' }); }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><CalendarClock size={12} /> Reschedule Tomorrow</span>
                        </button>
                        <button
                          type="button"
                          className="ck-store-opt"
                          onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'not_at_location', title: `Mark ${label} Not at Location?`, body: 'Keeps bags on finishing rack and schedules a 7-day weekly check.' }); }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><UserX size={12} /> Not at Location</span>
                        </button>
                        <button
                          type="button"
                          className="ck-store-opt"
                          onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'no_contact', title: `Mark ${label} No Contact?`, body: 'Marks order unreachable and increments the contact attempt counter.' }); }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><PhoneOff size={12} /> No Contact</span>
                        </button>
                        <button
                          type="button"
                          className="ck-store-opt"
                          onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rider_denied', title: `Mark ${label} Rider Denied / Issue?`, body: 'Moves this order out of operational delays into Customer Delayed for review.' }); }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--ck-warn)' }}><AlertTriangle size={12} /> Rider Denied / Issue</span>
                        </button>
                        <button
                          type="button"
                          className="ck-store-opt"
                          onClick={() => { setOpenDispMenuId(null); setConfirmModal({ order: o, phase: delayInfo.phase, action: 'rewash', title: `Send ${label} for Rewash?`, body: 'Flags order as Rewash and moves linked bags back to at_store_intake.' }); }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><RotateCcw size={12} /> Rewash</span>
                        </button>
                      </ActionMenu>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmModal && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9750 }}>
          <div className="ck-overlay" onClick={() => !busyId && setConfirmModal(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ padding: 20 }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--ck-text)' }}>{confirmModal.title}</div>
            <p style={{ fontSize: 13, color: 'var(--ck-text-dim)', marginTop: 8, lineHeight: 1.5 }}>{confirmModal.body}</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="ck-btn-secondary" disabled={Boolean(busyId)} onClick={() => setConfirmModal(null)}>Cancel</button>
              <button type="button" className="ck-btn-primary" disabled={Boolean(busyId)} onClick={() => applyDisposition(confirmModal.order, confirmModal.action, confirmModal.phase)}>Confirm</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {contactModal && typeof document !== 'undefined' && createPortal(
        (() => {
          const modalOrder = contactModal.order || contactModal;
          const modalPhase = contactModal.phase || 'delivery';
          const templates = modalPhase === 'pickup' ? WA_PICKUP_TEMPLATES : WA_DELIVERY_TEMPLATES;
          const modalPhoneRaw = modalOrder.userMobile || modalOrder.phone || modalOrder.mobile || '';
          const modalDigits = String(modalPhoneRaw).replace(/\D/g, '');
          const modalBadPhone = !modalDigits || /^(\d)\1{9}$/.test(modalDigits.slice(-10)) || /^0{6,}/.test(modalDigits);
          return (
            <div className="ck-modal-wrap" style={{ zIndex: 9750 }}>
              <div className="ck-overlay" onClick={() => setContactModal(null)} />
              <div role="dialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 480, padding: 20 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div className="tabular" style={{ fontWeight: 700, fontSize: 15.5, color: 'var(--ck-text)' }}>
                    Contact {orderLabel(modalOrder)} (Attempts: {attemptCountOf(modalOrder)})
                  </div>
                  <button type="button" className="ck-icon-btn" onClick={() => setContactModal(null)} aria-label="Close">
                    <X size={16} />
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                  {templates.map((t) => {
                    const first = String(modalOrder.userName || 'there').trim().split(' ')[0] || 'there';
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => {
                          setContactTemplate(t.key);
                          setContactText(t.body(first, orderLabel(modalOrder)));
                        }}
                        className={contactTemplate === t.key ? 'ck-btn-primary' : 'ck-btn-secondary'}
                        style={{ borderRadius: 999, padding: '5px 11px', fontSize: 11.5 }}
                      >
                        {t.title}
                      </button>
                    );
                  })}
                </div>
                <textarea
                  rows={4}
                  className="ck-input"
                  value={contactText}
                  onChange={(e) => setContactText(e.target.value)}
                  style={{ marginTop: 10 }}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  {!modalBadPhone && (
                    <button
                      type="button"
                      className="ck-btn-primary"
                      onClick={() => logContactAttempt(modalOrder, 'whatsapp', contactText, true)}
                    >
                      <MessageCircle size={14} /> Send WhatsApp &amp; Log
                    </button>
                  )}
                  <button type="button" className="ck-btn-secondary" onClick={() => logContactAttempt(modalOrder, 'call', contactText, false)}>
                    <Phone size={14} /> Log Call Attempt
                  </button>
                  <button type="button" className="ck-btn-secondary" onClick={() => logContactAttempt(modalOrder, 'no_answer', contactText || 'No answer', false)}>
                    <PhoneOff size={14} /> Log No Answer
                  </button>
                </div>
              </div>
            </div>
          );
        })(),
        document.body,
      )}

      {assigningOrder && (
        <AssignRiderSheet
          row={{ id: assigningOrder.id, order: assigningOrder, orderNumber: orderLabel(assigningOrder), customerName: assigningOrder.userName || 'Customer' }}
          onClose={() => setAssigningOrder(null)}
        />
      )}

      <ManualDeliveryPaymentModal
        open={Boolean(deliveryPayModal)}
        orderLabel={deliveryPayModal ? orderLabel(deliveryPayModal.order) : ''}
        customerName={deliveryPayModal?.order?.userName || deliveryPayModal?.order?.customerName || ''}
        dueState={deliveryPayModal?.dueState || null}
        submitting={Boolean(deliveryPayModal && busyId === deliveryPayModal.order?.id)}
        onClose={() => setDeliveryPayModal(null)}
        onConfirm={(choice) => applyDisposition(deliveryPayModal.order, 'mark_delivered', deliveryPayModal.phase, choice)}
      />
    </div>
  );
}
