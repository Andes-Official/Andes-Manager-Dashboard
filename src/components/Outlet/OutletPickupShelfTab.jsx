import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Hammer,
  Loader2,
  Package,
  QrCode,
  ShieldCheck,
  Undo2,
} from 'lucide-react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  db,
  maskPhone,
  subscribeOutletShelf,
} from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { parseBagCode } from '../../lib/darkStore';
import { formatIst24h } from '../../lib/timeFormat';
import { SlideOverDrawer, StatusPill } from '../ui';
import {
  UPI_MERCHANT_NAME,
  UPI_VPA,
  formatAgeHours,
  formatRupees,
  generateUpiQrDataUrl,
  getOrderAmount,
  getOrderBagCodes,
  getOrderCustomerName,
  getOrderCustomerPhone,
  getOrderNumberLabel,
  logOutletActivity,
  resolveOrderPaymentMeta,
  subscribeOutletOrders,
  toMillisSafe,
} from './outletHelpers';

const FORTY_EIGHT_H_MS = 48 * 3600 * 1000;

const RESPONSIVE_CSS = `
.ol-sh-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
}
.ol-sh-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 310px;
  gap: 14px;
  align-items: start;
}
@media (max-width: 1120px) {
  .ol-sh-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 900px) {
  .ol-sh-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 520px) {
  .ol-sh-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
}
@keyframes olPulseHighlight {
  0%, 100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.55); }
  50% { box-shadow: 0 0 0 6px rgba(56, 189, 248, 0.08); }
}
.ol-sh-highlight {
  animation: olPulseHighlight 1.1s ease-in-out 2;
  border-color: var(--ck-accent-2) !important;
}
`;

function classifySlotState(slot, linkedOrder) {
  const occupied = Boolean(slot?.occupied || slot?.status === 'ready');
  if (!occupied) return 'free';
  const shelvedMs = Number(slot.shelvedAtMs || 0) || toMillisSafe(slot.updatedAt) || 0;
  if (shelvedMs > 0 && Date.now() - shelvedMs >= FORTY_EIGHT_H_MS) {
    return 'overdue';
  }
  const paySt = String(slot.paymentStatus || '').toLowerCase();
  const orderPay = linkedOrder ? resolveOrderPaymentMeta(linkedOrder) : null;
  const paid =
    ['paid', 'completed', 'settled'].includes(paySt)
    || slot.upiPaid === true
    || slot.passCovered === true
    || slot.cashFallbackUsed === true
    || Boolean(orderPay?.paid);
  return paid ? 'paid' : 'due';
}

function slotStyleVars(state) {
  if (state === 'paid') {
    return {
      bg: 'var(--ck-accent-soft)',
      border: '1px solid var(--ck-accent-border)',
      accent: 'var(--ck-accent-2)',
      label: 'Paid & Ready',
      pillTone: 'blue',
    };
  }
  if (state === 'due') {
    return {
      bg: 'var(--ck-warn-soft)',
      border: '1px solid var(--ck-warn-border)',
      accent: 'var(--ck-warn)',
      label: 'UPI Due',
      pillTone: 'warn',
    };
  }
  if (state === 'overdue') {
    return {
      bg: 'var(--ck-danger-soft)',
      border: '1px solid var(--ck-danger-border)',
      accent: 'var(--ck-danger)',
      label: 'Unclaimed >48h',
      pillTone: 'danger',
    };
  }
  return {
    bg: 'var(--ck-surface)',
    border: '1px dashed var(--ck-border-strong)',
    accent: 'var(--ck-text-muted)',
    label: 'Free',
    pillTone: 'neutral',
  };
}

export default function OutletPickupShelfTab({
  activeStore,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
  user,
}) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openOrderEditor, openBag } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const storeId = activeStore?.id || 'bhugaon-outlet';
  const isComingSoon = Boolean(activeStore?.isComingSoon || activeStore?.status === 'coming_soon');
  const launchDateLabel = activeStore?.launchDateLabel || activeStore?.launchDate || '15 Jan 2027';

  const [slots, setSlots] = useState([]);
  const [orders, setOrders] = useState([]);
  const [scanInput, setScanInput] = useState('');
  const [scanFeedback, setScanFeedback] = useState(null);
  const [highlightedSlot, setHighlightedSlot] = useState('');
  const [selectedSlotId, setSelectedSlotId] = useState(null);

  // Assign-to-free-slot form
  const [assignOrderId, setAssignOrderId] = useState('');
  const [assignBagCode, setAssignBagCode] = useState('');
  const [assignOrderNumber, setAssignOrderNumber] = useState('');
  const [assignCustomer, setAssignCustomer] = useState('');
  const [assignAmount, setAssignAmount] = useState('');
  const [assignPayStatus, setAssignPayStatus] = useState('unpaid');

  // Occupied slot payment / handoff state
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerError, setDrawerError] = useState('');
  const [upiQrUrl, setUpiQrUrl] = useState('');
  const [upiQrLoading, setUpiQrLoading] = useState(false);
  const [vpaCopied, setVpaCopied] = useState(false);
  const [cashFallbackOpen, setCashFallbackOpen] = useState(false);
  const [cashReason, setCashReason] = useState('');
  const [confirmShelfAction, setConfirmShelfAction] = useState(null); // 'release' | 'handoff' | null

  const scanRef = useRef(null);

  useOverlayEscape(Boolean(confirmShelfAction), () => !drawerBusy && setConfirmShelfAction(null));

  useEffect(() => {
    const unsubs = [
      subscribeOutletShelf(storeId, setSlots),
      subscribeOutletOrders(storeId, setOrders),
    ];
    return () => unsubs.forEach((fn) => fn?.());
  }, [storeId]);

  // Global "/" focuses QR Scan-to-Release bar
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/') return;
      const tag = String(document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      scanRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const orderById = useMemo(() => {
    const m = new Map();
    for (const o of orders) m.set(o.id, o);
    return m;
  }, [orders]);

  const enrichedSlots = useMemo(() => {
    return slots.map((s) => {
      const linkedOrder = s.orderId ? orderById.get(s.orderId) : null;
      const state = classifySlotState(s, linkedOrder);
      const shelvedMs = Number(s.shelvedAtMs || 0) || toMillisSafe(s.updatedAt) || 0;
      const amount = Number(s.amount || 0) || (linkedOrder ? getOrderAmount(linkedOrder) : 0);
      const rawPhone = s.customerPhone || (linkedOrder ? getOrderCustomerPhone(linkedOrder) : '');
      const payMeta = linkedOrder ? resolveOrderPaymentMeta(linkedOrder) : null;
      const isPaid =
        ['paid', 'completed', 'settled'].includes(String(s.paymentStatus || '').toLowerCase())
        || s.upiPaid === true
        || s.passCovered === true
        || s.cashFallbackUsed === true
        || Boolean(payMeta?.paid);
      const payMethod = s.passCovered
        ? 'andes_pass'
        : s.cashFallbackUsed
          ? 'cash'
          : (s.paymentMethod || payMeta?.method || 'upi');
      return {
        ...s,
        linkedOrder,
        state,
        shelvedMs,
        amount,
        rawPhone,
        isPaid,
        payMethod,
      };
    });
  }, [slots, orderById]);

  const summary = useMemo(() => {
    const counts = { paid: 0, due: 0, overdue: 0, free: 0 };
    for (const s of enrichedSlots) counts[s.state] = (counts[s.state] || 0) + 1;
    return counts;
  }, [enrichedSlots]);

  const handoffQueue = useMemo(() => {
    const rank = { overdue: 0, due: 1, paid: 2 };
    return enrichedSlots
      .filter((s) => s.state !== 'free')
      .sort((a, b) => (rank[a.state] ?? 3) - (rank[b.state] ?? 3) || a.shelvedMs - b.shelvedMs);
  }, [enrichedSlots]);

  const selectedSlot = useMemo(
    () => enrichedSlots.find((s) => s.slotId === selectedSlotId) || null,
    [enrichedSlots, selectedSlotId],
  );

  // Orders eligible to assign to a free shelf slot
  const assignableOrders = useMemo(() => {
    const onShelfIds = new Set(enrichedSlots.filter((s) => s.state !== 'free' && s.orderId).map((s) => s.orderId));
    return orders.filter((o) => {
      if (onShelfIds.has(o.id)) return false;
      const st = String(o.status || '').toLowerCase();
      return !/(delivered|completed|cancel)/.test(st);
    }).slice(0, 40);
  }, [orders, enrichedSlots]);

  // Reset drawer state on slot change
  useEffect(() => {
    setDrawerError('');
    setCashFallbackOpen(false);
    setCashReason('');
    setAssignOrderId('');
    setAssignBagCode('');
    setAssignOrderNumber('');
    setAssignCustomer('');
    setAssignAmount('');
    setAssignPayStatus('unpaid');
  }, [selectedSlotId]);

  // Generate dynamic UPI QR inside drawer when occupied slot has payment due
  useEffect(() => {
    if (!selectedSlot || selectedSlot.state === 'free' || selectedSlot.isPaid || selectedSlot.amount <= 0) {
      setUpiQrUrl('');
      return undefined;
    }
    let alive = true;
    setUpiQrLoading(true);
    const note = `${selectedSlot.slotId} ${selectedSlot.orderNumber || selectedSlot.bagCode || ''}`.trim();
    generateUpiQrDataUrl(selectedSlot.amount, note, 280)
      .then((url) => {
        if (alive) setUpiQrUrl(url);
      })
      .catch(() => {
        if (alive) setUpiQrUrl('');
      })
      .finally(() => {
        if (alive) setUpiQrLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedSlot?.slotId, selectedSlot?.state, selectedSlot?.isPaid, selectedSlot?.amount, selectedSlot?.orderNumber, selectedSlot?.bagCode]);

  const handleScanSubmit = (raw) => {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return;
    const parsedBag = parseBagCode(cleaned).toUpperCase();
    const upper = cleaned.toUpperCase().replace(/^#/, '');
    setScanInput('');

    const match = enrichedSlots.find((s) => {
      if (s.slotId.toUpperCase() === upper) return true;
      if (s.state === 'free') return false;
      if (s.bagCode && String(s.bagCode).toUpperCase() === parsedBag) return true;
      if (s.orderNumber && String(s.orderNumber).replace(/^#/, '').toUpperCase() === upper) return true;
      if (s.orderId && String(s.orderId).toUpperCase() === upper) return true;
      return false;
    });

    if (!match) {
      setScanFeedback({ tone: 'danger', text: `No shelf slot matches "${cleaned}".` });
      return;
    }

    setScanFeedback({
      tone: 'ok',
      text: `Found ${match.slotId}${match.customerName ? ` · ${match.customerName}` : ''}`,
    });
    setHighlightedSlot(match.slotId);
    setSelectedSlotId(match.slotId);
    window.setTimeout(() => setHighlightedSlot(''), 2400);
  };

  const handlePickOrderToAssign = (oid) => {
    setAssignOrderId(oid);
    if (!oid) {
      setAssignCustomer('');
      setAssignOrderNumber('');
      setAssignBagCode('');
      setAssignAmount('');
      setAssignPayStatus('unpaid');
      return;
    }
    const o = orderById.get(oid);
    if (!o) return;
    setAssignCustomer(getOrderCustomerName(o));
    setAssignOrderNumber(getOrderNumberLabel(o));
    setAssignBagCode(getOrderBagCodes(o)[0] || '');
    setAssignAmount(String(getOrderAmount(o)));
    const pay = resolveOrderPaymentMeta(o);
    setAssignPayStatus(pay.method === 'andes_pass' ? 'andes_pass' : pay.paid ? 'paid' : 'unpaid');
  };

  const handleAssignSlot = async (e) => {
    e.preventDefault();
    if (!selectedSlot || isViewer) return;
    setDrawerError('');
    const bag = parseBagCode(assignBagCode).toUpperCase();
    const cust = assignCustomer.trim();
    if (!bag && !assignOrderNumber.trim() && !cust) {
      setDrawerError('Select an order or enter Bag QR / Customer Name.');
      return;
    }
    const amt = Math.max(0, Math.round(Number(assignAmount) || 0));
    const isPass = assignPayStatus === 'andes_pass';
    const isPaid = isPass || assignPayStatus === 'paid';
    setDrawerBusy(true);
    try {
      const batch = writeBatch(db);
      const slotRef = doc(db, 'outlet_shelf_slots', `${storeId}__${selectedSlot.slotId}`);
      batch.set(slotRef, {
        storeId,
        slotId: selectedSlot.slotId,
        occupied: true,
        status: 'ready',
        orderId: assignOrderId || '',
        orderNumber: assignOrderNumber.trim(),
        bagCode: bag,
        customerName: cust || 'Walk-in Customer',
        customerPhone: assignOrderId ? getOrderCustomerPhone(orderById.get(assignOrderId)) : '',
        amount: amt,
        paymentStatus: isPaid ? 'paid' : 'unpaid',
        paymentMethod: isPass ? 'andes_pass' : 'upi',
        upiPaid: isPaid && !isPass,
        passCovered: isPass,
        cashFallbackUsed: false,
        shelvedAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      }, { merge: true });
      if (assignOrderId) {
        batch.set(
          doc(db, 'cartdetails', assignOrderId),
          {
            status: 'ready for pickup',
            zoneStatus: 'ready for pickup',
            shelfSlotId: selectedSlot.slotId,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }
      await batch.commit();
      logOutletActivity('outlet_shelf_assigned', `Assigned ${bag || assignOrderNumber || cust} to ${selectedSlot.slotId}`, {
        storeId,
        slotId: selectedSlot.slotId,
        orderId: assignOrderId || null,
      });
      notify.success(`Assigned to ${selectedSlot.slotId}`, {
        message: `${bag || assignOrderNumber || cust} is now ready on shelf.`,
      });
    } catch (err) {
      setDrawerError(err?.message || 'Failed to assign shelf slot.');
      notify.error(err, { action: 'outlet_shelf.assign_slot', title: 'Shelf assignment failed' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleMarkPaid = async (method) => {
    if (!selectedSlot || drawerBusy || isViewer) return;
    setDrawerError('');
    setDrawerBusy(true);
    try {
      const batch = writeBatch(db);
      const slotRef = doc(db, 'outlet_shelf_slots', `${storeId}__${selectedSlot.slotId}`);
      batch.set(slotRef, {
        storeId,
        slotId: selectedSlot.slotId,
        paymentStatus: 'paid',
        paymentMethod: method,
        upiPaid: method === 'upi',
        passCovered: method === 'andes_pass',
        cashFallbackUsed: method === 'cash',
        ...(method === 'cash' && cashReason.trim() ? { cashFallbackReason: cashReason.trim() } : {}),
        paidAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      }, { merge: true });
      if (selectedSlot.orderId) {
        batch.set(
          doc(db, 'cartdetails', selectedSlot.orderId),
          {
            paymentStatus: 'completed',
            paymentMethod: method,
            paymentMethodOnDelivery: method,
            paymentDoneOnDelivery: true,
            upiPaid: method === 'upi',
            passCovered: method === 'andes_pass',
            cashFallbackUsed: method === 'cash',
            ...(method === 'cash' && cashReason.trim() ? { cashFallbackReason: cashReason.trim() } : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }
      await batch.commit();
      logOutletActivity('outlet_shelf_payment_confirmed', `${selectedSlot.slotId} marked paid (${method})`, {
        storeId,
        slotId: selectedSlot.slotId,
        orderId: selectedSlot.orderId || null,
        method,
        amount: selectedSlot.amount,
      });
      notify.success(`Payment confirmed (${method.toUpperCase()})`, {
        message: `${selectedSlot.slotId} · ${formatRupees(selectedSlot.amount)} cleared for handoff.`,
      });
      setCashFallbackOpen(false);
    } catch (err) {
      setDrawerError(err?.message || 'Failed to confirm payment.');
      notify.error(err, { action: 'outlet_shelf.confirm_payment', title: 'Payment confirmation failed' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleConfirmHandOff = async () => {
    if (!selectedSlot || drawerBusy || isViewer) return;
    if (!selectedSlot.isPaid) {
      setDrawerError('Handoff blocked: confirm UPI Paid, Andes Pass, or Last-Resort Cash Fallback first.');
      return;
    }
    setDrawerError('');
    setDrawerBusy(true);
    try {
      const batch = writeBatch(db);
      if (selectedSlot.orderId) {
        batch.set(
          doc(db, 'cartdetails', selectedSlot.orderId),
          {
            status: 'delivered',
            zoneStatus: 'delivered',
            isDelivered: true,
            deliveredAt: serverTimestamp(),
            handedOffAtMs: Date.now(),
            handedOffFromSlot: selectedSlot.slotId,
            handedOffBy: user?.email || '',
            shelfSlotId: '',
            juteBagIds: [],
            readyBagIds: [],
            deliveryJuteBagIds: [],
            juteBagsDelivered: true,
            juteBagsDeliveredAt: serverTimestamp(),
            paymentStatus: 'completed',
            paymentDoneOnDelivery: true,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }
      if (selectedSlot.bagCode) {
        batch.set(doc(db, 'jute_bags', String(selectedSlot.bagCode).toUpperCase()), {
          status: 'unassigned',
          bag_stage: null,
          slot_id: null,
          current_order_id: null,
          current_customer_name: null,
          current_customer_phone: null,
          updated_at: serverTimestamp(),
        }, { merge: true });
      }
      const slotRef = doc(db, 'outlet_shelf_slots', `${storeId}__${selectedSlot.slotId}`);
      batch.set(slotRef, {
        storeId,
        slotId: selectedSlot.slotId,
        occupied: false,
        status: 'empty',
        orderId: '',
        orderNumber: '',
        bagCode: '',
        customerName: '',
        customerPhone: '',
        amount: 0,
        paymentStatus: 'empty',
        upiPaid: false,
        passCovered: false,
        cashFallbackUsed: false,
        cashFallbackReason: '',
        lastOrderNumber: selectedSlot.orderNumber || '',
        lastHandedOffAtMs: Date.now(),
        shelvedAtMs: 0,
        updatedAt: serverTimestamp(),
      }, { merge: true });
      await batch.commit();
      logOutletActivity(
        'outlet_shelf_handoff',
        `Handed off ${selectedSlot.orderNumber || selectedSlot.bagCode || selectedSlot.slotId} from ${selectedSlot.slotId} (${selectedSlot.payMethod})`,
        { storeId, slotId: selectedSlot.slotId, orderId: selectedSlot.orderId || null, method: selectedSlot.payMethod },
      );
      notify.success(`Handed off ${selectedSlot.slotId}`, {
        message: `${selectedSlot.orderNumber || selectedSlot.bagCode || 'Order'} released to customer.`,
      });
      setConfirmShelfAction(null);
      setSelectedSlotId(null);
    } catch (err) {
      setDrawerError(err?.message || 'Failed to complete handoff.');
      notify.error(err, { action: 'outlet_shelf.handoff', title: 'Handoff failed' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleReleaseSlot = async () => {
    if (!selectedSlot || drawerBusy || isViewer) return;
    setDrawerBusy(true);
    try {
      const batch = writeBatch(db);
      if (selectedSlot.orderId) {
        batch.set(doc(db, 'cartdetails', selectedSlot.orderId), {
          shelfSlotId: '',
          updatedAt: serverTimestamp(),
        }, { merge: true });
      }
      const slotRef = doc(db, 'outlet_shelf_slots', `${storeId}__${selectedSlot.slotId}`);
      batch.set(slotRef, {
        storeId,
        slotId: selectedSlot.slotId,
        occupied: false,
        status: 'empty',
        orderId: '',
        orderNumber: '',
        bagCode: '',
        customerName: '',
        customerPhone: '',
        amount: 0,
        paymentStatus: 'empty',
        upiPaid: false,
        passCovered: false,
        cashFallbackUsed: false,
        cashFallbackReason: '',
        shelvedAtMs: 0,
        updatedAt: serverTimestamp(),
      }, { merge: true });
      await batch.commit();
      logOutletActivity('outlet_shelf_released', `Cleared ${selectedSlot.slotId} without marking delivered`, {
        storeId,
        slotId: selectedSlot.slotId,
      });
      notify.info(`Cleared ${selectedSlot.slotId}`, { message: 'Slot freed without marking delivered.' });
      setConfirmShelfAction(null);
      setSelectedSlotId(null);
    } catch (err) {
      setDrawerError(err?.message || 'Could not clear slot.');
      notify.error(err, { action: 'outlet_shelf.release_slot', title: 'Could not clear slot' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleCopyVpa = async () => {
    try {
      await navigator.clipboard.writeText(UPI_VPA);
      setVpaCopied(true);
      notify.info('UPI VPA copied', { message: UPI_VPA });
      window.setTimeout(() => setVpaCopied(false), 1800);
    } catch {
      notify.warn('Could not copy VPA', { message: 'Copy manually: ' + UPI_VPA });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <style>{RESPONSIVE_CSS}</style>

      {isComingSoon && (
        <div
          className="ck-bento"
          style={{
            padding: '12px 15px',
            borderColor: 'var(--ck-warn-border)',
            background: 'var(--ck-warn-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Hammer size={16} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />
            <div style={{ fontSize: 12.5, color: 'var(--ck-text)', lineHeight: 1.4 }}>
              <strong>{activeStore?.shortLabel || 'Bhugaon'} Outlet · Under works · Launching {launchDateLabel}</strong>
              <span style={{ color: 'var(--ck-text-dim)', marginLeft: 8 }}>
                True {orders.length} {activeStore?.shortLabel || 'Bhugaon'} orders (zero Kothrud leakage). Shelf slots S-01 – S-20 ready for launch inspection.
              </span>
            </div>
          </div>
          <span className="ck-pill ck-pill-xs ck-pill-warn">Pre-Launch</span>
        </div>
      )}

      {/* Persistent Top QR Scan-to-Release Bar */}
      <div className="ck-bento" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: '1 1 260px' }}>
            <QrCode
              size={16}
              style={{
                position: 'absolute',
                left: 12,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ck-accent-2)',
                pointerEvents: 'none',
              }}
            />
            <input
              ref={scanRef}
              type="text"
              className="ck-input tabular"
              placeholder="Scan QR / type Bag Code, Order #, or Slot (e.g. S-04) — press / to focus"
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleScanSubmit(e.currentTarget.value);
                }
              }}
              style={{
                paddingLeft: 38,
                minHeight: 44,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            />
          </div>
          <button
            type="button"
            className="ck-btn-primary"
            style={{ minHeight: 44 }}
            onClick={() => handleScanSubmit(scanInput)}
            disabled={!scanInput.trim()}
          >
            Find Slot
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <StatusPill tone="blue" label={`${summary.paid} Paid & Ready`} size="xs" />
            <StatusPill tone="warn" label={`${summary.due} UPI Due`} size="xs" />
            <StatusPill tone="danger" label={`${summary.overdue} Unclaimed >48h`} size="xs" />
            <StatusPill tone="neutral" label={`${summary.free} Free`} size="xs" />
          </div>
          {scanFeedback && (
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: scanFeedback.tone === 'ok' ? 'var(--ck-ok)' : 'var(--ck-danger)',
              }}
            >
              {scanFeedback.text}
            </span>
          )}
        </div>
      </div>

      {/* Main Shelf Grid + Ready Handoff Queue */}
      <div className="ol-sh-layout">
        {/* Visual 5x4 Pickup Shelf Grid (S-01 to S-20) */}
        <section className="ck-bento" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>
              Pickup Shelf Grid · S-01 – S-20
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
              Tap any slot to assign, pay UPI, or hand off
            </div>
          </div>

          <div className="ol-sh-grid">
            {enrichedSlots.map((slot) => {
              const st = slotStyleVars(slot.state);
              const isSelected = slot.slotId === selectedSlotId;
              const isHl = slot.slotId === highlightedSlot;
              const age = slot.state !== 'free' && slot.shelvedMs ? formatAgeHours(slot.shelvedMs) : '';
              return (
                <div
                  key={slot.slotId}
                  onClick={() => setSelectedSlotId(slot.slotId)}
                  className={isHl ? 'ol-sh-highlight' : undefined}
                  style={{
                    minHeight: 96,
                    padding: '10px 10px',
                    borderRadius: 12,
                    background: st.bg,
                    border: isSelected ? '2px solid var(--ck-accent)' : st.border,
                    color: 'var(--ck-text)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    textAlign: 'left',
                    cursor: 'pointer',
                    gap: 6,
                    transition: 'transform 120ms ease, border-color 140ms ease',
                  }}
                >
                  <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    <span
                      className="tabular"
                      style={{
                        fontSize: 13,
                        fontWeight: 800,
                        color: st.accent,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      }}
                    >
                      {slot.slotId}
                    </span>
                    {age && (
                      <span className="tabular" style={{ fontSize: 10, fontWeight: 700, color: slot.state === 'overdue' ? 'var(--ck-danger)' : 'var(--ck-text-muted)' }}>
                        {age}
                      </span>
                    )}
                  </div>

                  {slot.state === 'free' ? (
                    <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
                      Empty · Tap to assign
                    </div>
                  ) : (
                    <div style={{ width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: 'var(--ck-text)',
                          maxWidth: '100%',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          display: 'block',
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openCustomer({
                            userId: slot.linkedOrder?.userId || slot.linkedOrder?.uid || '',
                            name: slot.customerName || 'Customer',
                            phone: slot.rawPhone,
                            address: slot.linkedOrder?.address || '',
                            orderId: slot.orderId || '',
                            order: slot.linkedOrder || null,
                          });
                        }}
                      >
                        {slot.customerName || 'Customer'}
                      </button>
                      <div
                        className="tabular"
                        style={{
                          fontSize: 10.5,
                          color: 'var(--ck-text-dim)',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        {slot.orderId ? (
                          <button
                            type="button"
                            className="ck-link-btn tabular"
                            style={{ fontSize: 10.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: 'var(--ck-accent-2)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openOrderEditor(slot.orderId);
                            }}
                          >
                            {slot.orderNumber || slot.bagCode || 'Order'}
                          </button>
                        ) : (
                          <span>{slot.bagCode || slot.orderNumber || 'Bag'}</span>
                        )}
                      </div>
                    </div>
                  )}

                  <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: st.accent }}>
                      {slot.state === 'free' ? 'Free' : slot.isPaid ? 'Paid' : 'UPI Due'}
                    </span>
                    {slot.state !== 'free' && slot.amount > 0 && (
                      <span className="tabular" style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-text)' }}>
                        {formatRupees(slot.amount)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Side / Bottom Ready Handoff Queue */}
        <aside className="ck-bento" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>
              Ready Handoff Queue
            </div>
            <span className="tabular ck-pill ck-pill-xs ck-pill-blue">{handoffQueue.length}</span>
          </div>

          {handoffQueue.length === 0 ? (
            <div style={{ padding: '24px 10px', textAlign: 'center', fontSize: 12.5, color: 'var(--ck-text-dim)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
              <Package size={18} style={{ color: 'var(--ck-text-muted)' }} />
              <span>All shelf slots are clear.</span>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 520, overflowY: 'auto' }}>
              {handoffQueue.map((s) => {
                const st = slotStyleVars(s.state);
                return (
                  <div
                    key={s.slotId}
                    onClick={() => setSelectedSlotId(s.slotId)}
                    style={{
                      padding: '10px 11px',
                      borderRadius: 10,
                      border: st.border,
                      background: st.bg,
                      color: 'var(--ck-text)',
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="tabular" style={{ fontSize: 12, fontWeight: 800, color: st.accent, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                          {s.slotId}
                        </span>
                        <button
                          type="button"
                          className="ck-link-btn"
                          style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--ck-text)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openCustomer({
                              userId: s.linkedOrder?.userId || s.linkedOrder?.uid || '',
                              name: s.customerName || 'Customer',
                              phone: s.rawPhone,
                              address: s.linkedOrder?.address || '',
                              orderId: s.orderId || '',
                              order: s.linkedOrder || null,
                            });
                          }}
                        >
                          {s.customerName || 'Customer'}
                        </button>
                      </div>
                      <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        {s.orderId ? (
                          <button
                            type="button"
                            className="ck-link-btn tabular"
                            style={{ fontSize: 11, color: 'var(--ck-accent-2)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              openOrderEditor(s.orderId);
                            }}
                          >
                            {s.orderNumber || s.bagCode || 'Order'}
                          </button>
                        ) : (
                          <span>{s.bagCode || s.orderNumber || '—'}</span>
                        )}
                        <span>· {s.shelvedMs ? formatAgeHours(s.shelvedMs) : 'now'}</span>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div className="tabular" style={{ fontSize: 12.5, fontWeight: 800 }}>
                        {s.amount > 0 ? formatRupees(s.amount) : '—'}
                      </div>
                      <div style={{ fontSize: 10, fontWeight: 700, color: s.isPaid ? 'var(--ck-ok)' : 'var(--ck-warn)' }}>
                        {s.isPaid ? 'Ready' : 'UPI Due'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* Slot Detail SlideOverDrawer */}
      <SlideOverDrawer
        open={Boolean(selectedSlot)}
        onClose={() => setSelectedSlotId(null)}
        zIndex={9200}
        title={selectedSlot ? `Shelf Slot ${selectedSlot.slotId}` : ''}
        subtitle={
          selectedSlot
            ? slotStyleVars(selectedSlot.state).label
            : ''
        }
        widthClass="max-w-[460px]"
        footer={
          selectedSlot && selectedSlot.state !== 'free' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {!selectedSlot.isPaid && (
                <div style={{ fontSize: 11.5, color: 'var(--ck-warn)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertCircle size={13} />
                  Confirm UPI Paid, Andes Pass, or Last-Resort Cash Fallback to unlock handoff.
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="ck-btn-secondary"
                  disabled={drawerBusy || isViewer}
                  onClick={() => setConfirmShelfAction('release')}
                  title="Clear slot without marking delivered"
                >
                  <Undo2 size={14} />
                  Clear
                </button>
                <button
                  type="button"
                  className="ck-btn-primary"
                  disabled={drawerBusy || isViewer || !selectedSlot.isPaid}
                  onClick={() => setConfirmShelfAction('handoff')}
                  style={{ flex: 1, minHeight: 44 }}
                >
                  <CheckCircle2 size={15} />
                  <span>Confirm Hand Off</span>
                </button>
              </div>
            </div>
          )
        }
      >
        {selectedSlot && selectedSlot.state === 'free' && (
          <form onSubmit={handleAssignSlot} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)' }}>
              Assign a ready outlet order or scanned bag to <strong style={{ color: 'var(--ck-accent-2)' }}>{selectedSlot.slotId}</strong>.
            </div>

            {assignableOrders.length > 0 && (
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Quick Pick Outlet Order
                </label>
                <select
                  className="ck-input"
                  value={assignOrderId}
                  onChange={(e) => handlePickOrderToAssign(e.target.value)}
                >
                  <option value="">— Select order or enter manually below —</option>
                  {assignableOrders.map((o) => (
                    <option key={o.id} value={o.id}>
                      {getOrderNumberLabel(o)} · {getOrderCustomerName(o)} ({formatRupees(getOrderAmount(o))})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Bag QR
                </label>
                <input
                  className="ck-input tabular"
                  placeholder="A7K2"
                  value={assignBagCode}
                  onChange={(e) => setAssignBagCode(e.target.value)}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textTransform: 'uppercase' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Order #
                </label>
                <input
                  className="ck-input tabular"
                  placeholder="#123456"
                  value={assignOrderNumber}
                  onChange={(e) => setAssignOrderNumber(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                Customer Name
              </label>
              <input
                className="ck-input"
                placeholder="Customer name"
                value={assignCustomer}
                onChange={(e) => setAssignCustomer(e.target.value)}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Amount (₹)
                </label>
                <input
                  className="ck-input tabular"
                  type="number"
                  min="0"
                  placeholder="0"
                  value={assignAmount}
                  onChange={(e) => setAssignAmount(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Payment Status
                </label>
                <select
                  className="ck-input"
                  value={assignPayStatus}
                  onChange={(e) => setAssignPayStatus(e.target.value)}
                >
                  <option value="unpaid">UPI Due</option>
                  <option value="paid">UPI Paid</option>
                  <option value="andes_pass">Andes Pass</option>
                </select>
              </div>
            </div>

            {drawerError && (
              <div style={{ padding: '9px 11px', borderRadius: 10, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
                {drawerError}
              </div>
            )}

            <button type="submit" className="ck-btn-primary" disabled={drawerBusy || isViewer} style={{ minHeight: 44 }}>
              {drawerBusy && <Loader2 size={14} className="spin" />}
              <span>Assign to {selectedSlot.slotId}</span>
            </button>
          </form>
        )}

        {selectedSlot && selectedSlot.state !== 'free' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Info card */}
            <div style={{ padding: 14, borderRadius: 12, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="ck-link-btn"
                  style={{ fontSize: 16, fontWeight: 800, color: 'var(--ck-text)' }}
                  onClick={() => openCustomer({
                    userId: selectedSlot.linkedOrder?.userId || selectedSlot.linkedOrder?.uid || '',
                    name: selectedSlot.customerName || 'Walk-in Customer',
                    phone: selectedSlot.rawPhone,
                    address: selectedSlot.linkedOrder?.address || '',
                    orderId: selectedSlot.orderId || '',
                    order: selectedSlot.linkedOrder || null,
                  })}
                >
                  {selectedSlot.customerName || 'Walk-in Customer'}
                </button>
                <StatusPill
                  tone={slotStyleVars(selectedSlot.state).pillTone}
                  label={slotStyleVars(selectedSlot.state).label}
                  size="xs"
                />
              </div>
              <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                {selectedSlot.rawPhone ? maskPhone(selectedSlot.rawPhone, showRawPhone) : 'No phone recorded'}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, paddingTop: 8, borderTop: '1px solid var(--ck-border)', fontSize: 12 }}>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Bag QR</div>
                  <div className="tabular" style={{ fontWeight: 800, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                    {selectedSlot.bagCode ? (
                      <button
                        type="button"
                        className="ck-link-btn tabular"
                        style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 800, color: 'var(--ck-text)' }}
                        onClick={() => openBag(selectedSlot.bagCode)}
                      >
                        {selectedSlot.bagCode}
                      </button>
                    ) : '—'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Order #</div>
                  <div className="tabular" style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    {selectedSlot.orderId ? (
                      <button
                        type="button"
                        className="ck-link-btn tabular"
                        style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}
                        onClick={() => openOrderEditor(selectedSlot.orderId)}
                      >
                        {selectedSlot.orderNumber || `#${selectedSlot.orderId.slice(-6).toUpperCase()}`}
                      </button>
                    ) : (selectedSlot.orderNumber || '—')}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Shelved</div>
                  <div className="tabular" style={{ fontWeight: 600 }}>
                    {selectedSlot.shelvedMs ? `${formatIst24h(selectedSlot.shelvedMs)} (${formatAgeHours(selectedSlot.shelvedMs)})` : '—'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Amount</div>
                  <div className="tabular" style={{ fontSize: 15, fontWeight: 800 }}>
                    {formatRupees(selectedSlot.amount)}
                  </div>
                </div>
              </div>
            </div>

            {/* Payment status / collection */}
            {selectedSlot.isPaid ? (
              <div
                style={{
                  padding: 13,
                  borderRadius: 12,
                  border: '1px solid var(--ck-ok-border)',
                  background: 'var(--ck-ok-soft)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <ShieldCheck size={20} style={{ color: 'var(--ck-ok)', flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-ok)' }}>
                    {selectedSlot.payMethod === 'andes_pass'
                      ? 'Covered by Andes Pass'
                      : selectedSlot.payMethod === 'cash'
                        ? 'Cash Fallback Recorded'
                        : 'UPI Payment Verified'}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    Cleared for customer counter handoff.
                  </div>
                </div>
              </div>
            ) : (
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-surface-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>
                      Collect via Dynamic UPI QR
                    </div>
                    <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                      {UPI_MERCHANT_NAME} · {UPI_VPA}
                    </div>
                  </div>
                  <button type="button" className="ck-btn-ghost" onClick={handleCopyVpa} style={{ padding: '4px 8px', fontSize: 11.5 }}>
                    <Copy size={12} />
                    {vpaCopied ? 'Copied' : 'VPA'}
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                  <div
                    data-preserve-theme="true"
                    style={{
                      width: 146,
                      height: 146,
                      borderRadius: 10,
                      background: '#ffffff',
                      padding: 6,
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {upiQrLoading ? (
                      <Loader2 size={24} className="spin" style={{ color: '#111318' }} />
                    ) : upiQrUrl ? (
                      <img src={upiQrUrl} alt="Dynamic UPI QR" style={{ width: '100%', height: '100%', display: 'block' }} />
                    ) : (
                      <span style={{ fontSize: 11, color: '#52525b', textAlign: 'center' }}>No ₹ due</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 160px' }}>
                    <div className="tabular" style={{ fontSize: 22, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                      {formatRupees(selectedSlot.amount)}
                    </div>
                    <button
                      type="button"
                      className="ck-btn-primary"
                      disabled={drawerBusy || isViewer}
                      onClick={() => handleMarkPaid('upi')}
                      style={{ minHeight: 40 }}
                    >
                      <CheckCircle2 size={14} />
                      Mark UPI Paid
                    </button>
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      disabled={drawerBusy || isViewer}
                      onClick={() => handleMarkPaid('andes_pass')}
                      style={{ minHeight: 38, fontSize: 12 }}
                    >
                      Andes Pass Covered
                    </button>
                  </div>
                </div>

                {/* Expandable Last-Resort Cash Fallback */}
                <div style={{ borderTop: '1px solid var(--ck-border)', paddingTop: 9 }}>
                  <button
                    type="button"
                    onClick={() => setCashFallbackOpen((v) => !v)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--ck-text-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {cashFallbackOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    <span>Last-resort fallback: Record Cash</span>
                  </button>
                  {cashFallbackOpen && (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <input
                        className="ck-input"
                        placeholder="Optional reason (e.g. UPI network down)"
                        value={cashReason}
                        onChange={(e) => setCashReason(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ck-btn-secondary"
                        disabled={drawerBusy || isViewer}
                        onClick={() => handleMarkPaid('cash')}
                        style={{ borderColor: 'var(--ck-warn-border)', color: 'var(--ck-warn)' }}
                      >
                        Confirm Cash Received ({formatRupees(selectedSlot.amount)})
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {drawerError && (
              <div style={{ padding: '9px 11px', borderRadius: 10, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
                {drawerError}
              </div>
            )}
          </div>
        )}
      </SlideOverDrawer>

      {confirmShelfAction && selectedSlot && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9750 }} role="alertdialog" aria-modal="true" aria-label="Confirm shelf action">
          <div className="ck-overlay" onClick={() => !drawerBusy && setConfirmShelfAction(null)} />
          <div className="ck-modal-card" style={{ maxWidth: 410, padding: 20 }}>
            <div style={{ fontSize: 15.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              {confirmShelfAction === 'handoff'
                ? `Hand off ${selectedSlot.slotId}?`
                : `Clear ${selectedSlot.slotId}?`}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', marginTop: 8, lineHeight: 1.5 }}>
              {confirmShelfAction === 'handoff'
                ? `Marks ${selectedSlot.orderNumber || selectedSlot.bagCode || 'order'} as delivered, frees any linked bag, and empties ${selectedSlot.slotId}.`
                : `Empties ${selectedSlot.slotId} without marking the order as delivered.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="ck-btn-secondary" disabled={drawerBusy} onClick={() => setConfirmShelfAction(null)}>Cancel</button>
              <button
                type="button"
                className="ck-btn-primary"
                disabled={drawerBusy}
                onClick={confirmShelfAction === 'handoff' ? handleConfirmHandOff : handleReleaseSlot}
              >
                {drawerBusy ? 'Working…' : confirmShelfAction === 'handoff' ? 'Confirm Hand Off' : 'Clear Slot'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
