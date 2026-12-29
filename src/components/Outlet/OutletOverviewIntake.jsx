import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Hammer,
  Loader2,
  Printer,
  QrCode,
  ShieldCheck,
  Truck,
  UserCheck,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  db,
  lookupCustomerByPhone,
  maskPhone,
  subscribeOutletShelf,
  subscribeStoreTransfers,
  validateCustomerName,
} from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { parseBagCode } from '../../lib/darkStore';
import { formatIstTime24h } from '../../lib/timeFormat';
import { RollingNumber, StatusPill } from '../ui';
import {
  OUTLET_SERVICE_CATEGORIES,
  UPI_MERCHANT_NAME,
  UPI_VPA,
  classifyOutletStage,
  formatRupees,
  generateUpiQrDataUrl,
  getOrderAmount,
  getOrderBagCodes,
  getOrderCreatedMs,
  getOrderCustomerName,
  getOrderCustomerPhone,
  getOrderHandedOffMs,
  getOrderNumberLabel,
  isSameIstDay,
  isTestOrder,
  logOutletActivity,
  normalizeTransferBags,
  printThermalOrderTag,
  resolveOrderPaymentMeta,
  stagePillMeta,
  subscribeOutletOrders,
  todayIstDay,
} from './outletHelpers';

const RESPONSIVE_CSS = `
.ol-ov-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.ol-ov-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.ol-ov-services {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.ol-ov-nums {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 1020px) {
  .ol-ov-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ol-ov-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 520px) {
  .ol-ov-nums {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ol-ov-services {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
`;

export default function OutletOverviewIntake({
  activeStore,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
  user,
  onNavigate,
  onOpenCreateOrder,
  onOpenOrderEditor,
}) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openOrderEditor } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const storeId = activeStore?.id || 'bhugaon-outlet';
  const isComingSoon = Boolean(activeStore?.isComingSoon || activeStore?.status === 'coming_soon');
  const launchDateLabel = activeStore?.launchDateLabel || activeStore?.launchDate || '15 Jan 2027';

  // Live store data
  const [orders, setOrders] = useState([]);
  const [shelfSlots, setShelfSlots] = useState([]);
  const [transfers, setTransfers] = useState([]);

  // Quick 30-second walk-in intake form state
  const [phoneInput, setPhoneInput] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [linkedUserId, setLinkedUserId] = useState('');
  const [lookupStatus, setLookupStatus] = useState(''); // '' | 'checking' | 'found' | 'member' | 'new'
  const [passInfo, setPassInfo] = useState(null); // { hasActivePass, passPlanLabel, hasActiveSub, subscriptionId, subscriptionPlanLabel }
  const [redeemPass, setRedeemPass] = useState(false);

  const [categoryId, setCategoryId] = useState('wash_fold');
  const [weightKg, setWeightKg] = useState('2.5');
  const [pieces, setPieces] = useState('6');
  const [amountOverride, setAmountOverride] = useState('');
  const [bagCodeInput, setBagCodeInput] = useState('');
  const [intakeNotes, setIntakeNotes] = useState('');

  // Payment: UPI-first default + expandable last-resort cash fallback
  const [upiQrOpen, setUpiQrOpen] = useState(false);
  const [upiQrUrl, setUpiQrUrl] = useState('');
  const [upiQrLoading, setUpiQrLoading] = useState(false);
  const [upiPaid, setUpiPaid] = useState(false);
  const [vpaCopied, setVpaCopied] = useState(false);

  const [cashFallbackOpen, setCashFallbackOpen] = useState(false);
  const [cashFallbackUsed, setCashFallbackUsed] = useState(false);
  const [cashFallbackReason, setCashFallbackReason] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successBanner, setSuccessBanner] = useState(null);
  const [lastCreatedTag, setLastCreatedTag] = useState(null);
  const [printingTag, setPrintingTag] = useState(false);

  const nameInputRef = useRef(null);

  useEffect(() => {
    const unsubs = [
      subscribeOutletOrders(storeId, setOrders),
      subscribeOutletShelf(storeId, setShelfSlots),
      subscribeStoreTransfers(storeId, setTransfers),
    ];
    return () => unsubs.forEach((fn) => fn?.());
  }, [storeId]);

  const activeCategory = useMemo(
    () => OUTLET_SERVICE_CATEGORIES.find((c) => c.id === categoryId) || OUTLET_SERVICE_CATEGORIES[0],
    [categoryId],
  );

  const autoAmount = useMemo(() => {
    if (redeemPass) return 0;
    if (activeCategory.isKg) {
      const kg = Math.max(0, Number(weightKg) || 0);
      return Math.round(kg * activeCategory.rate);
    }
    const pcs = Math.max(0, Number(pieces) || 0);
    return Math.round(pcs * activeCategory.rate);
  }, [activeCategory, weightKg, pieces, redeemPass]);

  const effectiveAmount = useMemo(() => {
    if (redeemPass) return 0;
    if (amountOverride !== '' && Number.isFinite(Number(amountOverride)) && Number(amountOverride) >= 0) {
      return Math.round(Number(amountOverride));
    }
    return autoAmount;
  }, [amountOverride, autoAmount, redeemPass]);

  // Live 10-digit customer phone lookup
  useEffect(() => {
    const digits = String(phoneInput || '').replace(/\D/g, '');
    if (digits.length < 10) {
      setLookupStatus('');
      setPassInfo(null);
      setRedeemPass(false);
      setLinkedUserId('');
      return undefined;
    }
    let alive = true;
    setLookupStatus('checking');
    const timer = window.setTimeout(async () => {
      try {
        const hit = await lookupCustomerByPhone(digits.slice(-10));
        if (!alive) return;
        if (!hit) {
          setLookupStatus('new');
          setPassInfo(null);
          setLinkedUserId('');
          return;
        }
        if (hit.isRealUserId && hit.uid) setLinkedUserId(hit.uid);
        if (hit.name && !customerName.trim() && !validateCustomerName(hit.name)) {
          setCustomerName(hit.name);
        }
        const member = Boolean(hit.hasActivePass || hit.hasActiveSub);
        setPassInfo(
          member
            ? {
                hasActivePass: Boolean(hit.hasActivePass),
                passPlanLabel: hit.passPlanLabel || 'Andes Pass',
                hasActiveSub: Boolean(hit.hasActiveSub),
                subscriptionId: hit.subscriptionId || hit.subscriptionPlanId || '',
                subscriptionPlanLabel: hit.subscriptionPlanLabel || 'Active Subscription',
              }
            : null,
        );
        setLookupStatus(member ? 'member' : 'found');
      } catch {
        if (alive) setLookupStatus('');
      }
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneInput]);

  // Regenerate dynamic UPI QR when preview is open or amount changes
  useEffect(() => {
    if (!upiQrOpen || effectiveAmount <= 0 || redeemPass) {
      setUpiQrUrl('');
      return undefined;
    }
    let alive = true;
    setUpiQrLoading(true);
    const note = `${activeStore?.shortLabel || 'Bhugaon'} ${customerName.trim() || 'Walk-in'}`.slice(0, 40);
    generateUpiQrDataUrl(effectiveAmount, note, 300)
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
  }, [upiQrOpen, effectiveAmount, redeemPass, customerName, activeStore?.shortLabel]);

  // KPI computations (strict IST today)
  const metrics = useMemo(() => {
    const today = todayIstDay();
    const realOrders = orders.filter((o) => !isTestOrder(o));
    let walkInsToday = 0;
    let handedOffToday = 0;
    let upiCollectedToday = 0;

    for (const o of realOrders) {
      const createdMs = getOrderCreatedMs(o);
      const stage = classifyOutletStage(o);
      if (isSameIstDay(createdMs, today) && stage !== 'cancelled') {
        walkInsToday += 1;
      }
      if (stage === 'handed_off' && isSameIstDay(getOrderHandedOffMs(o), today)) {
        handedOffToday += 1;
      }
      const pay = resolveOrderPaymentMeta(o);
      if (pay.paid && pay.method === 'upi' && isSameIstDay(createdMs, today)) {
        upiCollectedToday += getOrderAmount(o);
      }
    }

    const readyOnShelf = shelfSlots.filter((s) => s.occupied || s.status === 'ready').length;
    return {
      walkInsToday,
      readyOnShelf,
      handedOffToday,
      upiCollectedToday,
    };
  }, [orders, shelfSlots]);

  const nextOutboundBatch = useMemo(() => {
    return (transfers || []).find((t) => {
      const dir = String(t.direction || '').toLowerCase();
      const st = String(t.status || '').toLowerCase();
      return dir !== 'inbound_from_kothrud' && !['received', 'completed', 'shelved', 'cancelled'].includes(st);
    }) || null;
  }, [transfers]);

  const openInboundCount = useMemo(() => {
    return (transfers || []).filter((t) => {
      const dir = String(t.direction || '').toLowerCase();
      const st = String(t.status || '').toLowerCase();
      return dir === 'inbound_from_kothrud' && !['shelved', 'completed', 'cancelled'].includes(st);
    }).length;
  }, [transfers]);

  const recentOrders = useMemo(() => orders.slice(0, 8), [orders]);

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

  const resetIntakeForm = () => {
    setPhoneInput('');
    setCustomerName('');
    setLinkedUserId('');
    setLookupStatus('');
    setPassInfo(null);
    setRedeemPass(false);
    setCategoryId('wash_fold');
    setWeightKg('2.5');
    setPieces('6');
    setAmountOverride('');
    setBagCodeInput('');
    setIntakeNotes('');
    setUpiQrOpen(false);
    setUpiPaid(false);
    setCashFallbackOpen(false);
    setCashFallbackUsed(false);
    setCashFallbackReason('');
    setLastCreatedTag(null);
  };

  const handlePrintTag = async (overrideTag = null) => {
    setError('');
    setPrintingTag(true);
    try {
      const tag = overrideTag || lastCreatedTag || {
        orderNumber: 'DRAFT',
        customerName: customerName.trim() || 'Walk-in Customer',
        bagCode: parseBagCode(bagCodeInput).toUpperCase(),
        amount: effectiveAmount,
        serviceLabel: activeCategory.shortLabel,
      };
      await printThermalOrderTag({
        ...tag,
        storeLabel: `${activeStore?.shortLabel || 'Bhugaon'} Outlet`,
        userUid: user?.uid || null,
      });
    } catch (err) {
      setError(err?.message || 'Unable to open print preview.');
      notify.error(err, { action: 'outlet_overview.print_tag', title: 'Print preview failed' });
    } finally {
      setPrintingTag(false);
    }
  };

  const handleCreateWalkIn = async (e) => {
    e.preventDefault();
    if (isViewer || submitting) return;
    setError('');
    setSuccessBanner(null);

    const trimmedName = customerName.trim();
    const nameErr = validateCustomerName(trimmedName);
    if (nameErr) {
      setError(nameErr);
      nameInputRef.current?.focus();
      return;
    }

    const cleanDigits = String(phoneInput || '').replace(/\D/g, '').slice(-10);
    if (phoneInput.trim() && !/^[6-9]\d{9}$/.test(cleanDigits)) {
      setError('Enter a valid 10-digit Indian mobile number (or leave blank if unavailable).');
      return;
    }

    const wt = activeCategory.isKg ? Math.max(0, Math.round((Number(weightKg) || 0) * 100) / 100) : 0;
    const pcs = Math.max(0, Math.round(Number(pieces) || 0));
    if (activeCategory.isKg && wt <= 0) {
      setError('Enter weight (kg) greater than 0.');
      return;
    }
    if (!activeCategory.isKg && pcs <= 0) {
      setError('Enter pieces/pairs count greater than 0.');
      return;
    }

    const cleanBag = parseBagCode(bagCodeInput).toUpperCase();
    const orderId = `outlet_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const orderNum = Math.floor(100000 + Math.random() * 900000);
    const today = todayIstDay();
    const nowIso = new Date().toISOString();

    const isPassMode = Boolean(redeemPass && passInfo);
    const isCashMode = Boolean(!isPassMode && cashFallbackUsed);
    const isUpiPaidMode = Boolean(!isPassMode && !isCashMode && upiPaid);
    const isPaid = isPassMode || isCashMode || isUpiPaidMode;
    const paymentMethod = isPassMode ? 'andes_pass' : isCashMode ? 'cash' : 'upi';

    const payload = {
      id: orderId,
      globalOrderNumber: orderNum,
      ...(linkedUserId ? { userId: linkedUserId } : {}),
      storeId,
      storeType: 'outlet',
      channel: 'outlet',
      source: 'outlet',
      orderSource: 'store_walkin',
      orderChannel: 'outlet_counter',
      fulfillmentType: 'store_pickup',
      isWalkIn: true,
      isStorePickup: true,
      deliverySelected: false,
      userName: trimmedName,
      customerName: trimmedName,
      name: trimmedName,
      userMobile: cleanDigits,
      customerNumber: cleanDigits,
      phoneNumber: cleanDigits,
      noPhoneRecorded: !cleanDigits,
      service: activeCategory.label,
      serviceCategory: activeCategory.id,
      slaLabel: activeCategory.slaLabel,
      services: [
        {
          service: activeCategory.label,
          serviceName: activeCategory.label,
          name: activeCategory.label,
          quantity: pcs || 1,
          pieces: pcs || 1,
          weight: wt,
          price: activeCategory.rate,
        },
      ],
      clothesWeightKg: wt,
      internalWeightKg: wt,
      weight: wt,
      totalPieces: pcs,
      clothesCount: pcs,
      clothes: pcs,
      totalCost: effectiveAmount,
      totalAmount: effectiveAmount,
      amount: effectiveAmount,
      finalAmount: effectiveAmount,
      originalTotalCost: autoAmount,
      amountOverridden: amountOverride !== '' && Number(amountOverride) !== autoAmount,
      paymentStatus: isPaid ? 'completed' : 'pending',
      paymentMethod,
      paymentMethodOnDelivery: paymentMethod,
      paymentDoneOnDelivery: isPaid,
      upiPaid: isUpiPaidMode,
      cashFallbackUsed: isCashMode,
      ...(isCashMode && cashFallbackReason.trim() ? { cashFallbackReason: cashFallbackReason.trim() } : {}),
      ...(isPassMode
        ? {
            passCovered: true,
            passApplied: Boolean(passInfo?.hasActivePass),
            activePassLabel: passInfo?.passPlanLabel || 'Andes Pass',
            subscriptionOrder: Boolean(passInfo?.hasActiveSub),
            ...(passInfo?.subscriptionId ? { subscriptionId: passInfo.subscriptionId } : {}),
            ...(passInfo?.subscriptionPlanLabel ? { subscriptionPlanLabel: passInfo.subscriptionPlanLabel } : {}),
          }
        : {}),
      ...(cleanBag
        ? {
            bagCode: cleanBag,
            juteBagIds: [cleanBag],
            bags: [
              {
                bagId: cleanBag,
                bag_id: cleanBag,
                bagCode: cleanBag,
                service: activeCategory.label,
                clothCount: pcs || null,
                linkedAt: nowIso,
              },
            ],
          }
        : {}),
      ...(intakeNotes.trim() ? { notes: intakeNotes.trim(), managerNote: intakeNotes.trim() } : {}),
      address: `${activeStore?.shortLabel || 'Bhugaon'} Outlet Counter`,
      area: activeStore?.area || 'Bhugaon',
      areaKey: activeStore?.area || 'Bhugaon',
      status: 'pending',
      zoneStatus: 'pending',
      pickupDate: today,
      orderDate: today,
      orderTimestamp: Date.now(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdManuallyAt: nowIso,
      createdManuallyBy: user?.email || '',
    };

    setSubmitting(true);
    try {
      await setDoc(doc(db, 'cartdetails', orderId), payload);
      logOutletActivity(
        'outlet_walkin_created',
        `Outlet walk-in #${orderNum} · ${trimmedName} · ${formatRupees(effectiveAmount)} (${paymentMethod})`,
        { storeId, orderId, orderNum, bagCode: cleanBag || null, paymentMethod, amount: effectiveAmount },
      );

      const tagData = {
        orderNumber: `#${orderNum}`,
        customerName: trimmedName,
        bagCode: cleanBag,
        amount: effectiveAmount,
        serviceLabel: activeCategory.shortLabel,
      };
      setLastCreatedTag(tagData);
      setSuccessBanner({
        orderId,
        orderNumber: `#${orderNum}`,
        userId: linkedUserId || '',
        phone: cleanDigits || '',
        customerName: trimmedName,
        amount: effectiveAmount,
        bagCode: cleanBag,
        tagData,
        paymentLabel: isPassMode ? 'Andes Pass' : isCashMode ? 'Cash Fallback' : isUpiPaidMode ? 'UPI Paid' : 'UPI Due',
      });
      notify.success(`Walk-in #${orderNum} saved`, {
        message: `${trimmedName} · ${formatRupees(effectiveAmount)} · ${isPassMode ? 'Andes Pass' : isCashMode ? 'Cash Fallback' : isUpiPaidMode ? 'UPI Paid' : 'UPI Due'}`,
      });
      resetIntakeForm();
    } catch (err) {
      setError(err?.message || 'Failed to save walk-in order.');
      notify.error(err, { action: 'outlet_overview.create_walkin', title: 'Failed to save walk-in' });
    } finally {
      setSubmitting(false);
    }
  };

  const nextBatchBags = useMemo(() => normalizeTransferBags(nextOutboundBatch), [nextOutboundBatch]);
  const nextBatchVerified = nextBatchBags.filter((b) => b.verified).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <style>{RESPONSIVE_CSS}</style>

      {isComingSoon && (
        <div
          className="ck-bento"
          style={{
            padding: '12px 16px',
            borderColor: 'var(--ck-warn-border)',
            background: 'var(--ck-warn-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Hammer size={17} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />
            <div style={{ fontSize: 12.5, color: 'var(--ck-text)', lineHeight: 1.4 }}>
              <strong>{activeStore?.shortLabel || 'Bhugaon'} Outlet · Under works · Launching {launchDateLabel}</strong>
              <span style={{ color: 'var(--ck-text-dim)', marginLeft: 8 }}>
                Showing true <strong className="tabular">{orders.length}</strong> {activeStore?.shortLabel || 'Bhugaon'} orders (zero Kothrud leakage). Counter &amp; UPI QR UI ready for launch inspection.
              </span>
            </div>
          </div>
          <span className="ck-pill ck-pill-xs ck-pill-warn">Pre-Launch</span>
        </div>
      )}

      {/* 4 RollingNumber KPI Tiles */}
      <div className="ol-ov-kpis">
        <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
            Walk-ins Today
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--ck-text)', lineHeight: 1.1 }}>
            <RollingNumber value={metrics.walkInsToday} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-accent-2)', fontWeight: 600 }}>
            {activeStore?.shortLabel || 'Bhugaon'} counter intake
          </div>
        </div>

        <button
          type="button"
          className="ck-bento ck-bento-interactive"
          onClick={() => onNavigate?.('outlet_shelf')}
          style={{
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            textAlign: 'left',
            cursor: 'pointer',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
            Ready on Shelf
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--ck-text)', lineHeight: 1.1 }}>
            <RollingNumber value={metrics.readyOnShelf} suffix="/20" />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
            Slots S-01 – S-20 live
          </div>
        </button>

        <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
            Handed Off Today
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--ck-text)', lineHeight: 1.1 }}>
            <RollingNumber value={metrics.handedOffToday} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
            Counter pickup releases
          </div>
        </div>

        <div className="ck-bento" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
            UPI Collected Today
          </div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--ck-accent-2)', lineHeight: 1.1 }}>
            <RollingNumber value={metrics.upiCollectedToday} prefix="₹" formatINR />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
            Verified UPI default
          </div>
        </div>
      </div>

      {/* Main 2-Column Cockpit Grid */}
      <div className="ol-ov-grid">
        {/* LEFT: 30-Second Quick Walk-in Intake Panel */}
        <section className="ck-bento" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                30-Second Walk-in Intake
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--ck-text-dim)' }}>
                Counter drop-off → Bag tag → UPI QR collect → Shuttle to Kothrud
              </p>
            </div>
            {onOpenCreateOrder && (
              <button
                type="button"
                className="ck-btn-ghost"
                onClick={() => onOpenCreateOrder({})}
                style={{ fontSize: 12, padding: '6px 10px' }}
              >
                Full Form
                <ArrowRight size={13} />
              </button>
            )}
          </div>

          {successBanner && (
            <div
              role="status"
              style={{
                padding: '10px 12px',
                borderRadius: 11,
                border: '1px solid var(--ck-ok-border)',
                background: 'var(--ck-ok-soft)',
                color: 'var(--ck-text)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                <CheckCircle2 size={16} style={{ color: 'var(--ck-ok)', flexShrink: 0 }} />
                <span>
                  <button
                    type="button"
                    className="ck-link-btn tabular"
                    style={{ fontWeight: 800, color: 'var(--ck-accent-2)' }}
                    onClick={() => openOrderEditor(successBanner.orderId)}
                  >
                    {successBanner.orderNumber}
                  </button>{' '}
                  saved for{' '}
                  <button
                    type="button"
                    className="ck-link-btn"
                    style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                    onClick={() => openCustomer({
                      userId: successBanner.userId || '',
                      phone: successBanner.phone || '',
                      name: successBanner.customerName,
                      orderId: successBanner.orderId,
                    })}
                  >
                    {successBanner.customerName}
                  </button>{' '}
                  ({formatRupees(successBanner.amount)} · {successBanner.paymentLabel})
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ padding: '5px 10px', fontSize: 11.5 }}
                  onClick={() => handlePrintTag(successBanner.tagData || lastCreatedTag)}
                >
                  <Printer size={13} />
                  Print Tag
                </button>
                {onOpenOrderEditor && (
                  <button
                    type="button"
                    className="ck-btn-ghost"
                    style={{ padding: '5px 10px', fontSize: 11.5 }}
                    onClick={() => onOpenOrderEditor(successBanner.orderId)}
                  >
                    Open
                  </button>
                )}
              </div>
            </div>
          )}

          <form
            onSubmit={handleCreateWalkIn}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target?.tagName === 'INPUT') {
                e.preventDefault();
              }
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 13 }}
          >
            {/* Phone lookup + Name */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
              <div>
                <label
                  htmlFor="ol-phone"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}
                >
                  <span>Customer Phone (10-digit)</span>
                  {lookupStatus === 'checking' && <Loader2 size={11} className="spin" />}
                  {lookupStatus === 'member' && <span style={{ color: 'var(--ck-violet)', textTransform: 'none' }}>Pass / Sub</span>}
                  {lookupStatus === 'found' && <span style={{ color: 'var(--ck-accent-2)', textTransform: 'none' }}>Found</span>}
                  {lookupStatus === 'new' && <span style={{ color: 'var(--ck-text-muted)', textTransform: 'none' }}>New</span>}
                </label>
                <input
                  id="ol-phone"
                  className="ck-input tabular"
                  type="tel"
                  inputMode="numeric"
                  maxLength={13}
                  placeholder="9876543210"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                />
              </div>

              <div>
                <label
                  htmlFor="ol-name"
                  style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}
                >
                  Customer Name <span style={{ color: 'var(--ck-danger)' }}>*</span>
                </label>
                <input
                  ref={nameInputRef}
                  id="ol-name"
                  className="ck-input"
                  type="text"
                  required
                  placeholder="Required — e.g. Priya Kulkarni"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </div>
            </div>

            {/* Active Andes Pass / Subscription balance pill */}
            {passInfo && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--ck-violet-border)',
                  background: 'var(--ck-violet-soft)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <UserCheck size={15} style={{ color: 'var(--ck-violet)', flexShrink: 0 }} />
                  <div style={{ fontSize: 12, color: 'var(--ck-text)' }}>
                    <strong>
                      {passInfo.hasActivePass ? passInfo.passPlanLabel : passInfo.subscriptionPlanLabel}
                    </strong>{' '}
                    <span style={{ color: 'var(--ck-text-dim)' }}>detected on phone</span>
                  </div>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={redeemPass}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setRedeemPass(next);
                      if (next) {
                        setUpiPaid(false);
                        setCashFallbackUsed(false);
                        setUpiQrOpen(false);
                      }
                    }}
                  />
                  Redeem Andes Pass
                </label>
              </div>
            )}

            {/* Service Category Chips */}
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 6, textTransform: 'uppercase' }}>
                Service Category
              </div>
              <div className="ol-ov-services">
                {OUTLET_SERVICE_CATEGORIES.map((cat) => {
                  const selected = cat.id === categoryId;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setCategoryId(cat.id);
                        setAmountOverride('');
                      }}
                      style={{
                        minHeight: 44,
                        padding: '8px 11px',
                        borderRadius: 10,
                        border: `1px solid ${selected ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                        background: selected ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                        color: selected ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>{cat.label}</span>
                      <span className="tabular" style={{ fontSize: 10.5, fontWeight: 600, color: selected ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)', whiteSpace: 'nowrap' }}>
                        ₹{cat.rate}/{cat.unit}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Weight / Pieces / Amount */}
            <div className="ol-ov-nums">
              <div>
                <label htmlFor="ol-weight" style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Weight (kg)
                </label>
                <input
                  id="ol-weight"
                  className="ck-input tabular"
                  type="number"
                  min="0"
                  step="0.1"
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="ol-pieces" style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Pieces / Pairs
                </label>
                <input
                  id="ol-pieces"
                  className="ck-input tabular"
                  type="number"
                  min="0"
                  step="1"
                  value={pieces}
                  onChange={(e) => setPieces(e.target.value)}
                />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
                  <label htmlFor="ol-amount" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', textTransform: 'uppercase' }}>
                    Bill (₹)
                  </label>
                  {amountOverride !== '' && !redeemPass && (
                    <button
                      type="button"
                      onClick={() => setAmountOverride('')}
                      style={{ background: 'none', border: 'none', padding: 0, fontSize: 10.5, fontWeight: 700, color: 'var(--ck-accent-2)', cursor: 'pointer' }}
                    >
                      Auto
                    </button>
                  )}
                </div>
                <input
                  id="ol-amount"
                  className="ck-input tabular"
                  type="number"
                  min="0"
                  step="1"
                  disabled={redeemPass}
                  value={redeemPass ? 0 : (amountOverride !== '' ? amountOverride : autoAmount)}
                  onChange={(e) => setAmountOverride(e.target.value)}
                  style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}
                />
              </div>
            </div>

            {/* Jute Bag QR + Optional note */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <div>
                <label htmlFor="ol-bag" style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Jute Bag QR
                </label>
                <input
                  id="ol-bag"
                  className="ck-input tabular"
                  type="text"
                  placeholder="Scan or type e.g. A7K2"
                  value={bagCodeInput}
                  onChange={(e) => setBagCodeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const cleaned = parseBagCode(e.currentTarget.value).toUpperCase();
                      setBagCodeInput(cleaned);
                    }
                  }}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textTransform: 'uppercase' }}
                />
              </div>
              <div>
                <label htmlFor="ol-notes" style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--ck-text-dim)', marginBottom: 5, textTransform: 'uppercase' }}>
                  Garment / Counter Note
                </label>
                <input
                  id="ol-notes"
                  className="ck-input"
                  type="text"
                  placeholder="Optional stain/SLA note"
                  value={intakeNotes}
                  onChange={(e) => setIntakeNotes(e.target.value)}
                />
              </div>
            </div>

            {/* UPI-Only Default Payment Box + Expandable Last-Resort Cash Fallback */}
            <div
              style={{
                borderRadius: 12,
                border: '1px solid var(--ck-border)',
                background: 'var(--ck-surface)',
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <QrCode size={16} style={{ color: 'var(--ck-accent-2)' }} />
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                      {redeemPass ? 'Covered by Andes Pass (₹0 due)' : `UPI Default · ${formatRupees(effectiveAmount)}`}
                    </div>
                    <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                      {UPI_VPA}
                    </div>
                  </div>
                </div>
                {!redeemPass && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ck-btn-secondary"
                      style={{ padding: '6px 10px', fontSize: 12 }}
                      onClick={() => setUpiQrOpen((v) => !v)}
                    >
                      <QrCode size={13} />
                      {upiQrOpen ? 'Hide UPI QR' : 'Show UPI QR'}
                    </button>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 10px',
                        borderRadius: 10,
                        border: `1px solid ${upiPaid ? 'var(--ck-ok-border)' : 'var(--ck-border-strong)'}`,
                        background: upiPaid ? 'var(--ck-ok-soft)' : 'var(--ck-surface-2)',
                        color: upiPaid ? 'var(--ck-ok)' : 'var(--ck-text)',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={upiPaid}
                        onChange={(e) => {
                          setUpiPaid(e.target.checked);
                          if (e.target.checked) setCashFallbackUsed(false);
                        }}
                      />
                      UPI Paid
                    </label>
                  </div>
                )}
              </div>

              {upiQrOpen && !redeemPass && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                    flexWrap: 'wrap',
                    padding: 12,
                    borderRadius: 10,
                    background: 'var(--ck-surface-2)',
                    border: '1px solid var(--ck-accent-border)',
                  }}
                >
                  <div
                    data-preserve-theme="true"
                    style={{
                      width: 140,
                      height: 140,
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
                      <img src={upiQrUrl} alt={`UPI QR for ${formatRupees(effectiveAmount)}`} style={{ width: '100%', height: '100%', display: 'block' }} />
                    ) : (
                      <span style={{ fontSize: 11, color: '#52525b', textAlign: 'center' }}>Enter amount &gt; ₹0</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>{UPI_MERCHANT_NAME}</div>
                    <div className="tabular" style={{ fontSize: 20, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                      {formatRupees(effectiveAmount)}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                      Scan with GPay, PhonePe, Paytm, or BHIM
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                      <button type="button" className="ck-btn-ghost" onClick={handleCopyVpa} style={{ padding: '4px 8px', fontSize: 11.5 }}>
                        <Copy size={12} />
                        {vpaCopied ? 'Copied VPA' : 'Copy VPA'}
                      </button>
                      <button
                        type="button"
                        className="ck-btn-primary"
                        onClick={() => {
                          setUpiPaid(true);
                          setCashFallbackUsed(false);
                        }}
                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                      >
                        <ShieldCheck size={13} />
                        {upiPaid ? 'Confirmed Paid' : 'Confirm UPI Received'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Expandable Last-Resort Cash Fallback */}
              {!redeemPass && (
                <div style={{ borderTop: '1px solid var(--ck-border)', paddingTop: 8 }}>
                  <button
                    type="button"
                    onClick={() => setCashFallbackOpen((v) => !v)}
                    style={{
                      background: 'none',
                      border: 'none',
                      padding: '2px 0',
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
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 600, color: 'var(--ck-warn)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={cashFallbackUsed}
                          onChange={(e) => {
                            setCashFallbackUsed(e.target.checked);
                            if (e.target.checked) setUpiPaid(false);
                          }}
                        />
                        Confirm cash received (UPI unavailable / customer insisted)
                      </label>
                      {cashFallbackUsed && (
                        <input
                          className="ck-input"
                          type="text"
                          placeholder="Reason (optional — e.g. UPI server down)"
                          value={cashFallbackReason}
                          onChange={(e) => setCashFallbackReason(e.target.value)}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {error && (
              <div
                role="alert"
                style={{
                  padding: '9px 11px',
                  borderRadius: 10,
                  border: '1px solid var(--ck-danger-border)',
                  background: 'var(--ck-danger-soft)',
                  color: 'var(--ck-danger)',
                  fontSize: 12,
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                }}
              >
                <AlertCircle size={14} style={{ flexShrink: 0 }} />
                <span>{error}</span>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="submit"
                className="ck-btn-primary"
                disabled={submitting || isViewer}
                style={{ flex: '1 1 200px', minHeight: 44 }}
              >
                {submitting && <Loader2 size={15} className="spin" />}
                <span>Create Walk-in Order · {formatRupees(effectiveAmount)}</span>
              </button>
              <button
                type="button"
                className="ck-btn-secondary"
                disabled={printingTag}
                onClick={() => handlePrintTag(null)}
                style={{ minHeight: 44 }}
              >
                {printingTag ? <Loader2 size={14} className="spin" /> : <Printer size={14} />}
                <span>Print 60×60mm Tag</span>
              </button>
            </div>
          </form>
        </section>

        {/* RIGHT: Next Kothrud Shuttle + Recent Counter Walk-ins */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="ck-bento" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <span className="ck-store-icon">
                  <Truck size={15} />
                </span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>
                    Next Kothrud Shuttle
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    Live outbound manifest to Dark Store
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="ck-btn-secondary"
                style={{ padding: '6px 10px', fontSize: 12 }}
                onClick={() => onNavigate?.('outlet_transfers')}
              >
                Transfers
                <ArrowRight size={13} />
              </button>
            </div>

            {nextOutboundBatch ? (
              <div
                style={{
                  padding: '12px 13px',
                  borderRadius: 11,
                  background: 'var(--ck-surface)',
                  border: '1px solid var(--ck-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="tabular" style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--ck-accent-2)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                    {nextOutboundBatch.batchId || nextOutboundBatch.id}
                  </span>
                  <StatusPill status={nextOutboundBatch.status || 'draft'} />
                </div>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, color: 'var(--ck-text-dim)' }}>
                  <span>
                    Bags: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{nextBatchVerified}/{nextBatchBags.length}</strong> verified
                  </span>
                  {Number(nextOutboundBatch.totalWeightKg) > 0 && (
                    <span>
                      Weight: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{nextOutboundBatch.totalWeightKg} kg</strong>
                    </span>
                  )}
                  {nextOutboundBatch.driverName && (
                    <span>
                      Van: <strong style={{ color: 'var(--ck-text)' }}>{nextOutboundBatch.driverName}</strong>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div
                style={{
                  padding: '14px 12px',
                  borderRadius: 11,
                  border: '1px dashed var(--ck-border-strong)',
                  background: 'var(--ck-surface)',
                  fontSize: 12.5,
                  color: 'var(--ck-text-dim)',
                }}
              >
                No open outbound manifest yet. Create one in Kothrud Transfers before shuttle dispatch.
              </div>
            )}

            {openInboundCount > 0 && (
              <button
                type="button"
                onClick={() => onNavigate?.('outlet_transfers')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-accent-soft)',
                  color: 'var(--ck-accent-2)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <span>{openInboundCount} inbound batch{openInboundCount === 1 ? '' : 'es'} from Kothrud ready to shelve</span>
                <ArrowRight size={13} />
              </button>
            )}
          </section>

          <section className="ck-bento" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>
                Recent Counter Walk-ins
              </div>
              <button
                type="button"
                className="ck-btn-ghost"
                style={{ padding: '4px 8px', fontSize: 12 }}
                onClick={() => onNavigate?.('outlet_orders')}
              >
                View All
                <ArrowRight size={12} />
              </button>
            </div>

            {recentOrders.length === 0 ? (
              <div style={{ padding: '20px 10px', textAlign: 'center', fontSize: 12.5, color: 'var(--ck-text-dim)' }}>
                No counter walk-ins recorded yet. Use the form to log the first drop-off.
              </div>
            ) : (
              <div className="ck-table-wrap" style={{ borderRadius: 11 }}>
                <table className="ck-table">
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Customer</th>
                      <th>Amt</th>
                      <th>Stage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentOrders.map((o) => {
                      const stage = stagePillMeta(classifyOutletStage(o));
                      const pay = resolveOrderPaymentMeta(o);
                      const bags = getOrderBagCodes(o);
                      const rawPhone = getOrderCustomerPhone(o);
                      return (
                        <tr
                          key={o.id}
                          onClick={() => (onOpenOrderEditor ? onOpenOrderEditor(o.id) : openOrderEditor(o.id))}
                          style={{ cursor: 'pointer' }}
                        >
                          <td className="tabular" style={{ fontWeight: 700, color: 'var(--ck-accent-2)', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openOrderEditor(o.id);
                              }}
                            >
                              {getOrderNumberLabel(o)}
                            </button>
                            <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', fontWeight: 500 }}>
                              {formatIstTime24h(getOrderCreatedMs(o))}
                            </div>
                          </td>
                          <td style={{ minWidth: 110 }}>
                            <button
                              type="button"
                              className="ck-link-btn"
                              style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                openCustomer({
                                  userId: o.userId || o.uid || '',
                                  name: getOrderCustomerName(o),
                                  phone: rawPhone,
                                  address: o.address || '',
                                  orderId: o.id,
                                  order: o,
                                });
                              }}
                            >
                              {getOrderCustomerName(o)}
                            </button>
                            <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>
                              {bags[0] ? `Bag ${bags[0]}` : (rawPhone ? maskPhone(rawPhone, showRawPhone) : '—')}
                            </div>
                          </td>
                          <td className="tabular" style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 700 }}>{formatRupees(getOrderAmount(o))}</div>
                            <div style={{ fontSize: 10, color: pay.paid ? 'var(--ck-ok)' : 'var(--ck-warn)', fontWeight: 600 }}>
                              {pay.label}
                            </div>
                          </td>
                          <td>
                            <StatusPill tone={stage.tone} label={stage.label} size="xs" />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
