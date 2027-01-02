import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Bike,
  Calendar,
  Check,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  FlaskConical,
  Layers,
  MessageCircle,
  MoreHorizontal,
  Package,
  Pencil,
  Phone,
  Sparkles,
  Store,
  User,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  buildOrderActivityTimeline,
  buildOrderBagLifecycleSummary,
  classifyPipelineStage,
  cleanServiceName,
  computeCanonicalOrderBill,
  formatInrSigned,
  formatPieces,
  getCanonicalPaymentPill,
  getPriorityMeta,
  isPlaceholderPhone,
  isPureStoreWalkIn,
  isSubscriptionRow,
  isTestOrderLike,
  isWalkInOrder,
  resolveCancellationAttribution,
  resolveOrderNumberDisplay,
  resolveOrderRiderDisplay,
  SERVICE_GROUPS,
} from '../../lib/orders';
import { fetchUserProfile } from '../../firebase';
import { buildAdminSubscriberUrl } from '../../lib/portalEnv';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { formatDispatchSchedule } from '../../lib/dispatchTracker';
import { formatSlot24h } from '../../lib/timeFormat';
import { extractOrderCoordinates, resolveActivatedArea } from '../../lib/puneAreas';
import { canCancelOrDeleteOrder, fmtInrPlain, getOrderPartialMeta } from '../../lib/partialDelivery';
import { bagDisplayCode } from '../../lib/darkStore';
import { downloadCustomerBillPdf } from '../../lib/customerBillPdf';
import { fmtDay, fmtKg } from './shared';
import { StatusPill, formatStatusLabel, ActionMenu } from '../ui';
import { useOverlayEscape } from '../../lib/overlayStack';

const GROUP_LABELS = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));

const JOURNEY_STEPS = [
  { id: 'placed', label: 'Placed' },
  { id: 'picked_up', label: 'Picked up' },
  { id: 'at_store', label: 'At store' },
  { id: 'processing', label: 'Washing' },
  { id: 'ready', label: 'Ready' },
  { id: 'out_for_delivery', label: 'Out for delivery' },
  { id: 'delivered', label: 'Delivered' },
];

function stepIndexOf(row) {
  const stage = classifyPipelineStage(row);
  if (stage === 'delivered') return 6;
  if (stage === 'out_for_delivery') return 5;
  if (stage === 'ready') return 4;
  if (stage === 'at_store') {
    const raw = String(row?.orderStatus || row?.order?.status || '').toLowerCase();
    if (/wash|dry|iron|fold|process|pack/.test(raw)) return 3;
    return 2;
  }
  if (stage === 'picked_up') return 1;
  return 0;
}

function isClosedOrder(st) {
  const s = String(st || '').toLowerCase();
  return /cancel|delivered|completed|archived/.test(s);
}

function formatSourceLabel(leadSource, isWalkIn) {
  if (isWalkIn) return 'Walk-In';
  switch (String(leadSource || '').toLowerCase()) {
    case 'user_app': return 'User App';
    case 'website': return 'Website';
    case 'whatsapp': return 'WhatsApp';
    case 'call': return 'Phone Call';
    case 'walk_in': return 'Walk-In';
    default: return 'App Order';
  }
}

const FMT_TS_SAME_YEAR = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
});
const FMT_TS_WITH_YEAR = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
});

function fmtTs(raw) {
  if (!raw) return '';
  let ms = 0;
  if (typeof raw?.toMillis === 'function') {
    try { ms = raw.toMillis(); } catch { return ''; }
  } else if (typeof raw?.toDate === 'function') {
    try { ms = raw.toDate().getTime(); } catch { return ''; }
  } else if (typeof raw?.seconds === 'number') ms = raw.seconds * 1000;
  else if (typeof raw === 'number') ms = raw < 1e12 ? raw * 1000 : raw;
  else ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const curYear = Number(new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 4));
  const dYear = Number(new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 4));
  return (dYear === curYear ? FMT_TS_SAME_YEAR : FMT_TS_WITH_YEAR).format(d);
}

function fmtShortTs(raw) {
  if (!raw) return '';
  let ms = 0;
  if (typeof raw?.toMillis === 'function') {
    try { ms = raw.toMillis(); } catch { return ''; }
  } else if (typeof raw?.toDate === 'function') {
    try { ms = raw.toDate().getTime(); } catch { return ''; }
  } else if (typeof raw?.seconds === 'number') ms = raw.seconds * 1000;
  else if (typeof raw === 'number') ms = raw < 1e12 ? raw * 1000 : raw;
  else ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const curYear = Number(new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 4));
  const dYear = Number(new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 4));
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    ...(dYear === curYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function actorRoleTone(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'customer') return 'neutral';
  if (r === 'rider') return 'blue';
  if (r === 'admin') return 'violet';
  if (r === 'manager') return 'warn';
  if (r === 'system') return 'neutral';
  return 'neutral';
}

function SectionCard({ title, icon: Icon, children, action = null, subtitle = null }) {
  return (
    <section
      style={{
        background: 'var(--ck-surface-2)',
        border: '1px solid var(--ck-border)',
        borderRadius: 12,
        padding: '13px 15px',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {Icon && <Icon size={13.5} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />}
          <h3 style={{ margin: 0, fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
            {title}
          </h3>
        </div>
        {action}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{children}</div>
      {subtitle && (
        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', paddingTop: 2 }}>{subtitle}</div>
      )}
    </section>
  );
}

function KvRow({ k, v, mono = false, last = false }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 12,
        padding: '5px 0',
        borderBottom: last ? 'none' : '1px solid var(--ck-border)',
        fontSize: 12.5,
      }}
    >
      <span style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }}>{k}</span>
      <span
        className={mono ? 'tabular' : undefined}
        style={{
          color: 'var(--ck-text)',
          textAlign: 'right',
          fontWeight: 500,
          wordBreak: 'break-word',
          fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
        }}
      >
        {v}
      </span>
    </div>
  );
}

const drawerProfileCache = new Map();

function formatPlanDateShort(raw) {
  if (!raw) return '—';
  let ms = 0;
  if (typeof raw?.toMillis === 'function') {
    try { ms = raw.toMillis(); } catch { ms = 0; }
  } else if (typeof raw?.toDate === 'function') {
    try { ms = raw.toDate().getTime(); } catch { ms = 0; }
  } else if (typeof raw?.seconds === 'number') ms = raw.seconds * 1000;
  else if (typeof raw === 'number') ms = raw < 1e12 ? raw * 1000 : raw;
  else ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatPieceQuotaSummary(piecesObj) {
  if (!piecesObj || typeof piecesObj !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(piecesObj)) {
    const n = Number(v);
    const rawLbl = cleanServiceName(k);
    const lbl = rawLbl ? `${rawLbl.charAt(0).toUpperCase()}${rawLbl.slice(1)}` : k;
    if (Number.isFinite(n) && n >= 0 && n < 9000) {
      parts.push(`${lbl}: ${n}`);
    } else if (n >= 9000) {
      parts.push(`${lbl}: Unlimited`);
    }
  }
  return parts.join(' · ');
}

export default function OrderDetailsDrawer({
  row,
  ridersByKey = null,
  bagEvents = [],
  staffEvents = [],
  loadingAudit = false,
  onClose,
  onVerify,
  verifying = false,
  onMarkWalkInCollected,
  collectingWalkIn = false,
  onEdit,
  onEditPayment,
  onEditDetails,
  onAssign,
  onManageBags,
  onReschedule,
  onChangeStatus,
  onDelay,
  onUpgrade,
  onToggleTestOrder,
  onCancel,
  onOpenCustomer,
  onOpenRider,
  onOpenBag,
  onOpenOrderEditor,
  onTogglePriority,
  onGenerateBill,
  showRawPhone = true,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [generatingBill, setGeneratingBill] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedPayId, setCopiedPayId] = useState(false);
  const [planPanelOpen, setPlanPanelOpen] = useState(false);
  const [memberProfile, setMemberProfile] = useState(null);
  const [memberProfileLoading, setMemberProfileLoading] = useState(false);
  const moreBtnRef = useRef(null);
  const copyTimerRef = useRef(null);
  const copyPayTimerRef = useRef(null);

  useEffect(() => {
    setMoreOpen(false);
    setPlanPanelOpen(false);
  }, [row?.id]);

  useEffect(() => () => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    if (copyPayTimerRef.current) window.clearTimeout(copyPayTimerRef.current);
  }, []);

  useOverlayEscape(Boolean(row), () => onClose?.());

  const timeline = useMemo(
    () => (row ? buildOrderActivityTimeline(row, { bagEvents, staffEvents }) : []),
    [row, bagEvents, staffEvents],
  );
  const bagLifecycle = useMemo(
    () => (row ? buildOrderBagLifecycleSummary(row, bagEvents) : { totalEverAssigned: 0, activeCount: 0, releasedCount: 0, activeBags: [], releasedBags: [], bags: [] }),
    [row, bagEvents],
  );

  const memberUid = String(row?.order?.userId || row?.order?.uid || '').trim();
  const shouldFetchMember = Boolean(
    row && memberUid && (isSubscriptionRow(row) || row.order?.passApplied || row.order?.andesPassApplied || row.order?.passPlanId || planPanelOpen),
  );
  useEffect(() => {
    if (!shouldFetchMember) {
      setMemberProfile(null);
      setMemberProfileLoading(false);
      return undefined;
    }
    const cached = drawerProfileCache.get(memberUid);
    if (cached) {
      setMemberProfile(cached);
      setMemberProfileLoading(false);
      return undefined;
    }
    let alive = true;
    setMemberProfileLoading(true);
    fetchUserProfile(memberUid)
      .then((res) => {
        if (!alive) return;
        const prof = res?.profile || null;
        if (prof) drawerProfileCache.set(memberUid, prof);
        setMemberProfile(prof);
      })
      .catch(() => {
        if (alive) setMemberProfile(null);
      })
      .finally(() => {
        if (alive) setMemberProfileLoading(false);
      });
    return () => { alive = false; };
  }, [shouldFetchMember, memberUid]);

  if (typeof document === 'undefined' || !row) return null;

  const order = row.order || {};
  const orderNumber = resolveOrderNumberDisplay(order);
  const isWalkIn = isWalkInOrder(order);
  const isPureWalkIn = isPureStoreWalkIn(order);
  const bill = computeCanonicalOrderBill(row);
  const cov = bill.coverage;
  const isEmpBenefit = Boolean(cov?.isEmployeeBenefit || memberProfile?.isEmployeeBenefit);
  const isSub = Boolean(cov?.hasSubscription || isSubscriptionRow(row));
  const hasPass = Boolean(cov?.hasAndesPass || memberProfile?.passActive);
  const canSeeAdminBacklink = Boolean(isAdmin || isDeveloper);
  const payPill = getCanonicalPaymentPill(row);
  const prioMeta = getPriorityMeta(row);
  const cancelAttr = resolveCancellationAttribution(order, row.verification);
  const closed = row.isDelivered || isClosedOrder(row.orderStatus) || row.status === 'cancelled' || cancelAttr.isCancelled;
  const delayInfo = classifyOrderDelay(order);
  const partialMeta = row.partialMeta || getOrderPartialMeta(order, { verification: row.verification });
  const cancelGuard = canCancelOrDeleteOrder(order);
  const riderDisplay = resolveOrderRiderDisplay(order, ridersByKey);
  const lookupRiderName = (rid) => {
    const k = String(rid || '').trim();
    if (!k) return '';
    if (ridersByKey) {
      const hit = ridersByKey instanceof Map ? ridersByKey.get(k) : ridersByKey[k];
      if (hit?.name) return String(hit.name).trim();
    }
    if (order?.deliveryRiderId === k && order?.deliveryRiderName) return String(order.deliveryRiderName).trim();
    if (order?.pickupRiderId === k && order?.pickupRiderName) return String(order.pickupRiderName).trim();
    if (order?.riderId === k && order?.riderName) return String(order.riderName).trim();
    return /^[A-Za-z0-9_-]{10,}$/.test(k) ? '' : k;
  };
  const stage = classifyPipelineStage(row);
  const curStep = stepIndexOf(row);

  const rawAddr = String(
    row.address
    || order.address
    || order.location?.userEnteredAddress
    || order.location?.address
    || '',
  ).trim();
  const coords = extractOrderCoordinates(order, null);
  const area = resolveActivatedArea({
    areaKey: order.areaKey || order.areaZone || order.area || '',
    text: rawAddr,
    lat: coords?.lat ?? null,
    lng: coords?.lng ?? null,
    allowStoreHqFallback: false,
  }) || String(order.areaZone || order.area || order.society || '').trim();

  const rawPhone = String(row.phone || '').trim();
  const phoneInvalid = !rawPhone || isPlaceholderPhone(rawPhone);
  const waDigits = rawPhone.replace(/\D/g, '').slice(-10);
  const shownPhone = phoneInvalid
    ? (rawPhone ? `${rawPhone} (Invalid)` : 'No phone recorded')
    : (showRawPhone ? rawPhone : `••••${waDigits.slice(-4)}`);

  const bagCodes = [...new Set([
    ...(Array.isArray(order.bags) ? order.bags.map((b) => bagDisplayCode(b) || b?.bagCode || b?.bagId || b?.id) : []),
    ...(Array.isArray(order.juteBagIds) ? order.juteBagIds : []),
  ].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean))];

  const rackSlots = [...new Set([
    order.rackSlot,
    order.slotId,
    ...(Array.isArray(order.bags) ? order.bags.map((b) => b?.slotId || b?.slot_id) : []),
  ].map((x) => String(x || '').trim().toUpperCase()).filter(Boolean))];

  const footwearLine = (row.lines || []).find((l) => l.group === 'shoes' || /shoe|sneaker|boot|sandal|bag/i.test(String(l.name || '')));
  const methodLabel = row.payment?.methodLabel || 'UPI';

  const statusTone = cancelAttr.isCancelled
    ? 'danger'
    : row.isDelivered
      ? 'ok'
      : delayInfo.isOperationalDelay
        ? 'danger'
        : delayInfo.isCustomerHold
          ? 'warn'
          : row.status === 'pending'
            ? 'blue'
            : 'ok';

  const statusPillLabel = cancelAttr.isCancelled
    ? `Cancelled · ${cancelAttr.badgeLabel}`
    : row.isDelivered
      ? 'Delivered'
      : partialMeta.isPartReady
        ? partialMeta.partReadyLabel
        : delayInfo.isCustomerHold
          ? delayInfo.delayText
          : `${formatStatusLabel(row.orderStatus || stage || 'placed')}${row.status === 'pending' ? ' · To verify' : ''}`;

  const primaryAction = (() => {
    if (isViewer || cancelAttr.isCancelled) return null;
    if (isWalkIn && !row.isDelivered && onMarkWalkInCollected) {
      return {
        label: collectingWalkIn ? 'Marking…' : 'Mark collected',
        onClick: () => onMarkWalkInCollected(row),
        disabled: collectingWalkIn,
      };
    }
    if (!row.isDelivered && (row.status === 'pending' || row.status === 'changed') && onVerify) {
      return { label: verifying ? 'Verifying…' : 'Verify order', onClick: () => onVerify(row), disabled: verifying };
    }
    if (!closed && stage === 'ready' && !isWalkIn && !riderDisplay.riderId && onAssign) {
      return { label: 'Assign rider', onClick: () => onAssign(row) };
    }
    if (!bill.isPaid && !bill.weightPending && bill.total > 0 && onEditPayment) {
      return { label: 'Edit payment', onClick: () => onEditPayment(row) };
    }
    if (onEdit) {
      return { label: 'Edit order', onClick: () => onEdit(row) };
    }
    return null;
  })();

  const paymentBadgeLabel = cancelAttr.isCancelled
    ? (bill.isPaid && bill.total > 0 ? 'Cancelled · Paid' : 'Cancelled · No charge')
    : payPill.label;

  const stepSubtext = (idx) => {
    if (idx === 0) return fmtShortTs(order.createdAt || order.orderTimestamp) || fmtDay(row.pickupDay) || '—';
    if (idx === 1) return fmtShortTs(order.pickedUpAt || order.actualPickedUpAt) || (row.pickupSlot ? `Slot ${formatSlot24h(row.pickupSlot)}` : '—');
    if (idx === 2) return fmtShortTs(order.reachedStoreAt || order.reachedLaundryAt || row.verification?.storeReceipt?.at) || '—';
    if (idx === 3) return curStep === 3 ? 'In progress' : (curStep > 3 ? 'Done' : '—');
    if (idx === 4) return fmtShortTs(order.readyAt) || (rackSlots.length ? `Rack ${rackSlots[0]}` : '—');
    if (idx === 5) return fmtShortTs(order.outForDeliveryAt) || (row.dropSlot ? `Slot ${formatSlot24h(row.dropSlot)}` : '—');
    if (idx === 6) return fmtShortTs(order.deliveredAt || order.completedAt) || (row.dropDay ? `Due ${fmtDay(row.dropDay)}` : '—');
    return '—';
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Order details for ${orderNumber}`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9400,
        display: 'flex',
        justifyContent: 'flex-end',
      }}
    >
      <div
        onClick={onClose}
        style={{
          position: 'absolute',
          inset: 0,
          background: 'var(--ck-backdrop)',
          backdropFilter: 'blur(4px)',
          animation: 'ckFadeIn 160ms ease',
        }}
      />
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          width: 'min(100vw, 860px)',
          height: '100dvh',
          minHeight: 0,
          background: 'var(--ck-surface)',
          borderLeft: '1px solid var(--ck-border-strong)',
          boxShadow: 'var(--ck-shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: 'var(--ck-text)',
          animation: 'ckDrawerSlideIn 220ms cubic-bezier(0.22, 0.8, 0.2, 1)',
          willChange: 'transform',
        }}
      >
          {/* Sticky Top Bar */}
          <header
            style={{
              padding: '13px 18px',
              borderBottom: '1px solid var(--ck-border)',
              background: 'var(--ck-surface)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <button
                type="button"
                className="ck-link-btn"
                onClick={onClose}
                style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
              >
                <ArrowLeft size={14} /> Back to list
              </button>
              <button
                type="button"
                className="ck-icon-btn"
                onClick={onClose}
                aria-label="Close order details"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      Promise.resolve(navigator.clipboard?.writeText(row.id)).catch(() => {});
                      setCopiedId(true);
                      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
                      copyTimerRef.current = window.setTimeout(() => setCopiedId(false), 1600);
                    }}
                    className="tabular"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      border: 'none',
                      background: 'none',
                      padding: 0,
                      color: 'var(--ck-text)',
                      fontSize: 18,
                      fontWeight: 700,
                      letterSpacing: '-0.02em',
                      cursor: 'pointer',
                    }}
                    title="Copy full order ID"
                  >
                    {orderNumber} · {row.customer}
                    {copiedId ? <Check size={13} color="var(--ck-ok)" /> : <Copy size={12} style={{ opacity: 0.45 }} />}
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginTop: 4, fontSize: 12, color: 'var(--ck-text-dim)' }}>
                  <span>{area || 'Pune'} · {formatSourceLabel(row.leadSource, isWalkIn)} · {fmtDay(row.pickupDay)}</span>
                  <StatusPill tone={statusTone} size="xs" label={statusPillLabel} />
                  {prioMeta.active && (
                    <StatusPill
                      tone="warn"
                      size="xs"
                      label={`${prioMeta.label}${prioMeta.byTimeLabel ? ` · ${prioMeta.byTimeLabel}` : ''}`}
                    />
                  )}
                  {isWalkIn && <StatusPill tone="neutral" size="xs" label="Walk-in" />}
                  {isEmpBenefit ? (
                    <StatusPill tone="blue" size="xs" label="Employee Benefit" />
                  ) : isSub ? (
                    <StatusPill tone="violet" size="xs" label="Subscription" />
                  ) : null}
                  {hasPass && <StatusPill tone="blue" size="xs" label="Andes Pass" />}
                  {isTestOrderLike(row) && <StatusPill tone="warn" size="xs" label="Test Order" />}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 7, position: 'relative' }}>
                {primaryAction && (
                  <button
                    type="button"
                    className="ck-btn-primary"
                    disabled={primaryAction.disabled}
                    onClick={primaryAction.onClick}
                    style={{ padding: '7px 14px', fontSize: 12.5, borderRadius: 9 }}
                  >
                    {primaryAction.label}
                  </button>
                )}
                <div style={{ position: 'relative' }}>
                  <button
                    ref={moreBtnRef}
                    type="button"
                    className="ck-btn-secondary"
                    onClick={() => setMoreOpen((v) => !v)}
                    aria-expanded={moreOpen}
                    aria-haspopup="menu"
                    style={{ padding: '7px 11px', fontSize: 12.5, borderRadius: 9 }}
                  >
                    More <MoreHorizontal size={14} />
                  </button>
                  <ActionMenu
                    open={moreOpen}
                    onClose={() => setMoreOpen(false)}
                    anchorRef={moreBtnRef}
                    align="right"
                    minWidth={220}
                    zIndex={9860}
                    ariaLabel="More order actions"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="ck-store-opt"
                      disabled={generatingBill}
                      onClick={async () => {
                        setMoreOpen(false);
                        if (generatingBill) return;
                        setGeneratingBill(true);
                        try {
                          if (onGenerateBill) {
                            await onGenerateBill(row);
                          } else {
                            await downloadCustomerBillPdf(row);
                          }
                        } catch (err) {
                          console.error('Failed to generate customer bill PDF:', err);
                        } finally {
                          setGeneratingBill(false);
                        }
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ck-accent-2)', fontWeight: 600 }}>
                        <FileText size={13} /> {generatingBill ? 'Generating Bill…' : 'Generate Bill (PDF)'}
                      </span>
                    </button>
                    {!isViewer && onTogglePriority && (!closed || prioMeta.isPriority) && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onTogglePriority(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: prioMeta.isPriority ? 'var(--ck-warn)' : 'var(--ck-text)' }}>
                          <Zap size={13} /> {prioMeta.isPriority ? 'Unmark priority' : 'Mark priority'}
                        </span>
                      </button>
                    )}
                    {!isViewer && onEdit && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEdit(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Pencil size={13} /> Edit items &amp; weight</span>
                      </button>
                    )}
                    {onOpenOrderEditor && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onOpenOrderEditor(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><ExternalLink size={13} /> Full editor / override</span>
                      </button>
                    )}
                    {!isViewer && onEditPayment && !cancelAttr.isCancelled && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEditPayment(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><CreditCard size={13} /> Edit payment</span>
                      </button>
                    )}
                    {!isViewer && onAssign && !closed && !isPureWalkIn && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onAssign(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Bike size={13} /> {riderDisplay.riderId ? 'Reassign rider' : 'Assign rider'}</span>
                      </button>
                    )}
                    {onManageBags && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onManageBags(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Package size={13} /> {isViewer ? 'View bags' : 'Manage bags'}</span>
                      </button>
                    )}
                    {!isViewer && onReschedule && !closed && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onReschedule(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Calendar size={13} /> Reschedule slot</span>
                      </button>
                    )}
                    {!isViewer && onEditDetails && !closed && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEditDetails(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Clock size={13} /> Edit pickup/drop dates</span>
                      </button>
                    )}
                    {!isViewer && onChangeStatus && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onChangeStatus(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Layers size={13} /> Change status</span>
                      </button>
                    )}
                    {!isViewer && onUpgrade && !closed && /picked|store|wash|process|sort|tag|iron|dry/i.test(String(row.orderStatus || '')) && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onUpgrade(row, null); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Sparkles size={13} /> Service upgrade</span>
                      </button>
                    )}
                    {!isViewer && onDelay && !closed && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onDelay(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ck-warn)' }}><AlertTriangle size={13} /> Put on customer delay</span>
                      </button>
                    )}
                    {!isViewer && onToggleTestOrder && (
                      <button type="button" role="menuitem" className="ck-store-opt" onClick={() => { setMoreOpen(false); onToggleTestOrder(row); }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: isTestOrderLike(row) ? 'var(--ck-accent-2)' : 'var(--ck-warn)' }}>
                          <FlaskConical size={13} /> {isTestOrderLike(row) ? 'Unmark test order' : 'This was a test order'}
                        </span>
                      </button>
                    )}
                    {!isViewer && onCancel && !closed && (
                      <button
                        type="button"
                        role="menuitem"
                        className="ck-store-opt"
                        disabled={!cancelGuard.allowed}
                        title={!cancelGuard.allowed ? cancelGuard.reason : 'Cancel order'}
                        style={!cancelGuard.allowed ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                        onClick={() => { if (!cancelGuard.allowed) return; setMoreOpen(false); onCancel(row); }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ck-danger)' }}><XCircle size={13} /> {cancelGuard.allowed ? 'Cancel order' : 'Cancel blocked (part delivered)'}</span>
                      </button>
                    )}
                  </ActionMenu>
                </div>
              </div>
            </div>
          </header>

          {/* Scrollable Body */}
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 18px 28px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Top Strip: Cancellation Attribution Banner OR Fixed 7-Step Journey Stepper */}
            {cancelAttr.isCancelled ? (
              <div
                style={{
                  flexShrink: 0,
                  background: 'var(--ck-danger-soft)',
                  border: '1px solid var(--ck-danger-border)',
                  borderRadius: 12,
                  padding: '13px 15px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: 'var(--ck-danger)' }}>
                    <XCircle size={15} />
                    <span>Order Cancelled</span>
                    <StatusPill tone="danger" size="xs" label={cancelAttr.badgeLabel} />
                  </div>
                  {cancelAttr.atMs > 0 && (
                    <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                      {fmtTs(cancelAttr.atMs)}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ck-text)' }}>
                  <span style={{ color: 'var(--ck-text-muted)' }}>Actor: </span>
                  <strong>{cancelAttr.actorDisplay}</strong>
                  {cancelAttr.reason && (
                    <>
                      <span style={{ color: 'var(--ck-text-muted)' }}> · Reason: </span>
                      <span>{cancelAttr.reason}</span>
                    </>
                  )}
                </div>
                {cancelAttr.note && cancelAttr.note !== cancelAttr.reason && (
                  <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>Note: {cancelAttr.note}</div>
                )}
              </div>
            ) : (
              <div
                style={{
                  flexShrink: 0,
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border)',
                  borderRadius: 12,
                  padding: '14px 12px',
                  overflowX: 'auto',
                  overflowY: 'hidden',
                  WebkitOverflowScrolling: 'touch',
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(86px, 1fr))', gap: 2 }}>
                  {JOURNEY_STEPS.map((st, idx) => {
                    const done = idx < curStep || (idx === 6 && row.isDelivered);
                    const current = idx === curStep && !row.isDelivered;
                    return (
                      <div key={st.id} style={{ textAlign: 'center', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center' }}>
                          <div style={{ flex: 1, height: 2, background: idx === 0 ? 'transparent' : (done || current ? 'var(--ck-accent)' : 'var(--ck-border-strong)') }} />
                          <div
                            style={{
                              width: 20,
                              height: 20,
                              borderRadius: 999,
                              background: done ? 'var(--ck-accent)' : 'var(--ck-surface)',
                              border: `2px solid ${done || current ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                              color: '#fff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                              boxShadow: current ? '0 0 0 3px var(--ck-accent-soft)' : 'none',
                            }}
                          >
                            {done ? <Check size={11} strokeWidth={2.6} /> : current ? <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--ck-accent)' }} /> : null}
                          </div>
                          <div style={{ flex: 1, height: 2, background: idx === JOURNEY_STEPS.length - 1 ? 'transparent' : (done ? 'var(--ck-accent)' : 'var(--ck-border-strong)') }} />
                        </div>
                        <div style={{ fontSize: 11.5, fontWeight: current ? 700 : done ? 600 : 500, color: current ? 'var(--ck-accent-2)' : done ? 'var(--ck-text)' : 'var(--ck-text-muted)', marginTop: 6, whiteSpace: 'nowrap' }}>
                          {st.label}
                        </div>
                        <div className="tabular" style={{ fontSize: 10, color: 'var(--ck-text-muted)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {stepSubtext(idx)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Middle Asymmetric 2-Column Layout (Mobile: Right Context Rail renders FIRST) */}
            <div className="ck-order-detail-grid">
              {/* Primary Operational Column (Left on desktop, 2nd on mobile) */}
              <div className="ck-order-detail-main">
                {/* Items & Weight */}
                <SectionCard
                  title="Items & Weight"
                  icon={Layers}
                  action={!isViewer && onEdit && (
                    <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onEdit(row)}>
                      Edit items
                    </button>
                  )}
                >
                  {(row.lines || []).length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--ck-text-muted)', padding: '6px 0' }}>No service lines recorded yet.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      {(row.lines || []).map((l, idx) => {
                        const isKg = l.isKg || l.group === 'wash_fold' || l.group === 'wash_iron';
                        const name = cleanServiceName(l.name);
                        const grpLbl = GROUP_LABELS[l.group] || '';
                        const showGrp = grpLbl && grpLbl.toLowerCase() !== name.toLowerCase();
                        const amt = Number(l.amount || 0);
                        return (
                          <div
                            key={`${name}-${idx}`}
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0, 1fr) auto',
                              alignItems: 'center',
                              gap: 10,
                              padding: '7px 0',
                              borderBottom: '1px solid var(--ck-border)',
                              fontSize: 12.5,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {name}
                              </div>
                              {showGrp && (
                                <div style={{ color: 'var(--ck-text-muted)', fontSize: 11 }}>{grpLbl}</div>
                              )}
                            </div>
                            <div className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              {isKg && Number(l.kg) <= 0 ? (
                                <StatusPill tone="warn" size="xs" label="Weight pending" />
                              ) : (
                                <>
                                  {isKg && <span style={{ color: 'var(--ck-text-dim)' }}>{fmtKg(l.kg)} · </span>}
                                  <span style={{ color: 'var(--ck-text-dim)' }}>{formatPieces(l.qty)}</span>
                                  {amt > 0 && <strong style={{ marginLeft: 10, color: 'var(--ck-text)' }}>₹{Math.round(amt).toLocaleString('en-IN')}</strong>}
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, fontSize: 12.5 }}>
                    <span style={{ color: 'var(--ck-text-muted)' }}>Total pieces &amp; weight</span>
                    <span className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                      {formatPieces(row.clothes || 0)} · {row.kg > 0 ? fmtKg(row.kg) : (bill.weightPending ? 'Not weighed yet' : '—')}
                    </span>
                  </div>
                  {Array.isArray(bill.extraServicesItems) && bill.extraServicesItems.length > 0 && (
                    <div
                      style={{
                        marginTop: 8,
                        paddingTop: 8,
                        borderTop: '1px dashed var(--ck-border-strong)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-warn)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                        Additional / Rider-added items
                      </div>
                      {bill.extraServicesItems.map((ex, i) => (
                        <div
                          key={`${ex.rawName}-${i}`}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            fontSize: 12,
                          }}
                        >
                          <span style={{ color: 'var(--ck-text)' }}>
                            <strong>{ex.name}</strong>
                            {!ex.isIronOrDryClean && (
                              <span style={{ marginLeft: 6, fontSize: 10.5, color: 'var(--ck-warn)', fontWeight: 600 }}>Outside plan</span>
                            )}
                          </span>
                          <span className="tabular" style={{ color: 'var(--ck-text-dim)', whiteSpace: 'nowrap' }}>
                            {ex.kg > 0 ? `${fmtKg(ex.kg)} · ` : ''}{formatPieces(ex.qty)}
                            {ex.amount > 0 ? <strong style={{ marginLeft: 8, color: 'var(--ck-text)' }}>₹{ex.amount.toLocaleString('en-IN')}</strong> : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>

                {/* Bill & Payment */}
                <SectionCard
                  title="Bill & Payment"
                  icon={CreditCard}
                  action={!isViewer && onEditPayment && !cancelAttr.isCancelled && (
                    <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onEditPayment(row)}>
                      Edit payment
                    </button>
                  )}
                  subtitle={bill.weightPending
                    ? 'Wash price updates automatically once weighed at store. UPI payments only.'
                    : 'UPI payments only.'}
                >
                  <KvRow k="Items (catalog)" v={bill.weightPending && bill.itemsSubtotal <= 0 ? 'Weight pending' : `₹${bill.itemsSubtotal.toLocaleString('en-IN')}`} />
                  {bill.planDiscount > 0 && (
                    <KvRow
                      k={isEmpBenefit ? 'Employee Benefit cover' : 'Plan covered'}
                      v={<span style={{ color: isEmpBenefit ? 'var(--ck-accent-2)' : 'var(--ck-violet)', fontWeight: 600 }}>{formatInrSigned(-bill.planDiscount)}</span>}
                    />
                  )}
                  {bill.passDiscount > 0 && (
                    <KvRow
                      k="Andes Pass discount"
                      v={<span style={{ color: 'var(--ck-accent-2)', fontWeight: 600 }}>{formatInrSigned(-bill.passDiscount)}</span>}
                    />
                  )}
                  <KvRow
                    k="Delivery"
                    v={
                      <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
                        <span>{bill.deliveryFee <= 0 ? 'Free' : `₹${bill.deliveryFee.toLocaleString('en-IN')}`}</span>
                        {bill.deliveryFeeReason && (isSub || hasPass || bill.deliveryFee > 0) && (
                          <span style={{ fontSize: 10.5, fontWeight: 400, color: 'var(--ck-text-muted)', maxWidth: 260, textAlign: 'right', lineHeight: 1.3 }}>
                            {bill.deliveryFeeReason}
                          </span>
                        )}
                      </span>
                    }
                  />
                  {bill.convenienceFee > 0 && <KvRow k="Convenience fee" v={`₹${bill.convenienceFee.toLocaleString('en-IN')}`} />}
                  {bill.discount > 0 && bill.discount > (bill.planDiscount + bill.passDiscount) && (
                    <KvRow k="Other discount" v={formatInrSigned(-(bill.discount - bill.planDiscount - bill.passDiscount))} />
                  )}
                  {bill.walletUsed > 0 && <KvRow k="Wallet used" v={formatInrSigned(-bill.walletUsed)} />}
                  <KvRow
                    k="Total"
                    v={
                      <strong style={{ fontSize: 13.5 }}>
                        {isEmpBenefit && bill.total <= 0
                          ? 'Employee Benefit (₹0)'
                          : bill.isPlanCovered
                            ? 'Plan covered (₹0)'
                            : (bill.weightPending && bill.total <= 0 ? 'Pending' : `₹${bill.total.toLocaleString('en-IN')}`)}
                      </strong>
                    }
                  />
                  <KvRow k="Paid" v={`₹${bill.paid.toLocaleString('en-IN')}`} />
                  {partialMeta.hasExplicitSplitDue && (
                    <KvRow k="Balance due" v={<strong style={{ color: 'var(--ck-warn)' }}>₹{fmtInrPlain(partialMeta.amountDue)}</strong>} />
                  )}
                  <KvRow
                    k="Status"
                    last={!row.payment?.paymentId && !bill.hasSubtotalMismatch && !bill.dueReason && !hasPass && !isSub}
                    v={
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {(isSub || isEmpBenefit || hasPass) ? (
                          <button
                            type="button"
                            onClick={() => setPlanPanelOpen((v) => !v)}
                            style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                            title="Click to inspect plan / pass details & usage"
                          >
                            <StatusPill tone={isEmpBenefit && bill.due <= 0 ? 'blue' : (bill.isPaid || bill.isPlanCovered ? 'ok' : 'warn')} size="xs" label={partialMeta.hasExplicitSplitDue ? partialMeta.moneySplitLabel : paymentBadgeLabel} />
                            {hasPass && <StatusPill tone="blue" size="xs" label="Andes Pass" />}
                          </button>
                        ) : (
                          <StatusPill tone={bill.isPaid || bill.isPlanCovered ? 'ok' : 'warn'} size="xs" label={partialMeta.hasExplicitSplitDue ? partialMeta.moneySplitLabel : paymentBadgeLabel} />
                        )}
                      </span>
                    }
                  />
                  {(isSub || isEmpBenefit || hasPass) && (
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        onClick={() => setPlanPanelOpen((v) => !v)}
                        className="ck-link-btn"
                        style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
                      >
                        {planPanelOpen ? 'Hide plan & pass details ↑' : 'Inspect plan & pass usage on this order ↓'}
                      </button>
                      {planPanelOpen && (
                        <div
                          style={{
                            marginTop: 7,
                            padding: '10px 11px',
                            borderRadius: 10,
                            border: '1px solid var(--ck-accent-border)',
                            background: 'var(--ck-surface)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            fontSize: 11.8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ color: 'var(--ck-text)' }}>
                              {isEmpBenefit
                                ? 'Employee Benefit (Internal Staff Perk)'
                                : (memberProfile?.subscriptionPlanLabel || cov?.planLabel || (hasPass ? 'Andes Pass' : 'Subscription'))}
                            </strong>
                            <StatusPill
                              tone={isEmpBenefit ? 'blue' : (memberProfile?.subscriptionActive || memberProfile?.passActive ? 'ok' : 'neutral')}
                              size="xs"
                              label={isEmpBenefit ? 'Ongoing' : (memberProfile?.subscriptionActive || memberProfile?.passActive ? 'Active' : (memberProfileLoading ? 'Checking…' : 'Check status'))}
                            />
                          </div>
                          {memberProfile?.subscriptionStartDate || memberProfile?.subscriptionExpiryDate ? (
                            <div className="tabular" style={{ color: 'var(--ck-text-dim)' }}>
                              Validity: <strong>{formatPlanDateShort(memberProfile.subscriptionStartDate)}</strong> → <strong>{formatPlanDateShort(memberProfile.subscriptionExpiryDate)}</strong>
                            </div>
                          ) : null}
                          {memberProfile?.subscriptionPlanKg > 0 && memberProfile.subscriptionPlanKg < 9000 && (
                            <div className="tabular" style={{ color: 'var(--ck-text-dim)' }}>
                              Weight quota: <strong>{memberProfile.subscriptionUsedKg || 0} kg</strong> used of <strong>{memberProfile.subscriptionPlanKg} kg</strong>
                            </div>
                          )}
                          {formatPieceQuotaSummary(cov?.piecesLeft || memberProfile?.subscriptionPlanPieces) && (
                            <div className="tabular" style={{ color: 'var(--ck-text-dim)' }}>
                              {cov?.piecesLeft ? 'Pieces left after order: ' : 'Plan pieces quota: '}
                              <strong>{formatPieceQuotaSummary(cov?.piecesLeft || memberProfile?.subscriptionPlanPieces)}</strong>
                            </div>
                          )}
                          {hasPass && (
                            <div style={{ color: 'var(--ck-accent-2)', fontWeight: 500 }}>
                              Andes Pass perks: Free delivery on orders ≥₹{memberProfile?.passFreeDeliveryThreshold || 149} · ₹{memberProfile?.passSteamIronPrice || 10} steam iron
                              {memberProfile?.passExpiryDate ? ` · Valid till ${formatPlanDateShort(memberProfile.passExpiryDate)}` : ''}
                            </div>
                          )}
                          {cov?.dueReason && (
                            <div style={{ color: 'var(--ck-warn)', background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 7, padding: '6px 8px', lineHeight: 1.4 }}>
                              <strong>Why ₹{bill.due.toLocaleString('en-IN')} is due:</strong> {cov.dueReason}
                            </div>
                          )}
                          {order.deliveredUnpaidConfirmed && order.deliveredUnpaidReason && (
                            <div style={{ color: 'var(--ck-warn)', fontWeight: 600 }}>
                              Confirmed delivered unpaid: {order.deliveredUnpaidReason}
                            </div>
                          )}
                          {canSeeAdminBacklink && (
                            <a
                              href={buildAdminSubscriberUrl({
                                uid: memberUid,
                                phone: rawPhone,
                                name: row.customer,
                                isPass: hasPass && !isSub,
                              })}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                marginTop: 2,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: 'var(--ck-accent-2)',
                                textDecoration: 'none',
                              }}
                            >
                              View purchase, spend &amp; usage in Admin Portal <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {bill.dueReason && !planPanelOpen && (
                    <div style={{ fontSize: 11.5, color: 'var(--ck-warn)', paddingTop: 4, lineHeight: 1.4 }}>
                      {bill.dueReason}
                    </div>
                  )}
                  {partialMeta.hadPartialDeliveries && (
                    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                        Delivery Trips ({partialMeta.trips.length + (row.isDelivered ? 1 : 0)})
                      </div>
                      {!row.isDelivered && !closed && !cancelGuard.allowed && (
                        <div style={{ fontSize: 11, color: 'var(--ck-danger)', background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 7, padding: '6px 8px' }}>
                          {cancelGuard.reason}
                        </div>
                      )}
                      {partialMeta.trips.map((trip) => (
                        <div key={trip.index} style={{ fontSize: 11.5, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <strong style={{ color: 'var(--ck-text)' }}>Trip {trip.index + 1} · {trip.bagIds.join(', ') || `${trip.bags.length} bag(s)`}</strong>
                            <span className="tabular" style={{ color: 'var(--ck-text-dim)' }}>{trip.atMs ? fmtTs(trip.atMs) : '—'}</span>
                          </div>
                          <div style={{ color: 'var(--ck-text-dim)' }}>
                            Paid ₹{fmtInrPlain(trip.amountPaid)} · Left ₹{fmtInrPlain(trip.amountLeft)}
                            {trip.reasonText ? ` · ${trip.reasonText}` : ''}
                            {trip.riderName || lookupRiderName(trip.riderId) ? ` · Rider: ${trip.riderName || lookupRiderName(trip.riderId)}` : ''}
                          </div>
                        </div>
                      ))}
                      {row.isDelivered && (
                        <div style={{ fontSize: 11.5, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-ok-border, rgba(16,185,129,0.3))', borderRadius: 8, padding: '7px 9px' }}>
                          <strong>Final trip · Delivered</strong>
                          <div style={{ color: 'var(--ck-text-dim)' }}>
                            {partialMeta.amountPaid > 0 ? `Total settled ₹${fmtInrPlain(bill.total)}` : 'Completed'}
                            {order.deliveryRiderName ? ` · Rider: ${order.deliveryRiderName}` : ''}
                          </div>
                        </div>
                      )}
                      {!row.isDelivered && partialMeta.pendingBagIds.length > 0 && (
                        <div style={{ fontSize: 11.5, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 8, padding: '7px 9px', color: 'var(--ck-warn)' }}>
                          <strong>Pending bags:</strong> {partialMeta.pendingBagIds.join(', ')}
                          {partialMeta.amountDue > 0 ? ` · ₹${fmtInrPlain(partialMeta.amountDue)} due on delivery` : ''}
                        </div>
                      )}
                    </div>
                  )}
                  {bill.hasSubtotalMismatch && (
                    <div style={{ fontSize: 11.5, color: 'var(--ck-warn)', paddingTop: 4 }}>
                      Itemized subtotal differs from stored total. Verify weights and rates before closing.
                    </div>
                  )}
                  {row.payment?.paymentId && (
                    <KvRow
                      k="Payment ID"
                      mono
                      last
                      v={
                        <button
                          type="button"
                          onClick={() => {
                            Promise.resolve(navigator.clipboard?.writeText(row.payment.paymentId)).catch(() => {});
                            setCopiedPayId(true);
                            if (copyPayTimerRef.current) window.clearTimeout(copyPayTimerRef.current);
                            copyPayTimerRef.current = window.setTimeout(() => setCopiedPayId(false), 1600);
                          }}
                          style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ck-accent-2)', display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5 }}
                        >
                          {row.payment.paymentId}
                          {copiedPayId ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                      }
                    />
                  )}
                </SectionCard>

                {/* Notes & Issues */}
                <SectionCard title="Notes & Issues" icon={AlertTriangle}>
                  <KvRow k="Customer note" v={order.specialInstructions || order.notes || 'None'} />
                  <KvRow k="Store note" v={order.managerNote || row.payment?.notes || 'None'} />
                  <KvRow
                    k="Delay / Hold"
                    last={!order.conflictFlag}
                    v={
                      cancelAttr.isCancelled
                        ? 'Cancelled'
                        : row.isDelivered
                          ? 'None (delivered)'
                          : delayInfo.isCustomerHold
                            ? delayInfo.delayText
                            : delayInfo.isOperationalDelay
                              ? `${delayInfo.priorityTier} · ${delayInfo.delayText}`
                              : 'On time'
                    }
                  />
                  {order.conflictFlag && (
                    <KvRow k="Flag" last v={<StatusPill tone="danger" size="xs" label="Bag / order conflict" />} />
                  )}
                </SectionCard>
              </div>

              {/* Context Rail (Right on desktop, 1st on mobile) */}
              <div className="ck-order-detail-rail">
                {/* Customer */}
                <SectionCard title="Customer" icon={User}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>{row.customer || '—'}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 1 }}>
                        {isEmpBenefit ? 'Employee Benefit' : isSub ? 'Monthly Subscription' : hasPass ? 'Andes Pass' : isWalkIn ? 'Walk-In Customer' : 'Regular Customer'}
                      </div>
                    </div>

                    {phoneInvalid ? (
                      <div style={{ fontSize: 12, color: 'var(--ck-danger)', fontWeight: 600 }}>{shownPhone}</div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <a
                          href={`tel:${rawPhone}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '4px 9px',
                            borderRadius: 7,
                            border: '1px solid var(--ck-accent-border)',
                            background: 'var(--ck-accent-soft)',
                            color: 'var(--ck-accent-2)',
                            fontSize: 12,
                            fontWeight: 600,
                            textDecoration: 'none',
                          }}
                        >
                          <Phone size={11} /> {shownPhone}
                        </a>
                        <a
                          href={`https://wa.me/91${waDigits}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '4px 9px',
                            borderRadius: 7,
                            border: '1px solid var(--ck-ok-border)',
                            background: 'var(--ck-ok-soft)',
                            color: 'var(--ck-ok)',
                            fontSize: 12,
                            fontWeight: 600,
                            textDecoration: 'none',
                          }}
                        >
                          <MessageCircle size={11} /> WhatsApp
                        </a>
                      </div>
                    )}

                    <div
                      style={{
                        fontSize: 12,
                        lineHeight: 1.45,
                        color: 'var(--ck-text-dim)',
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--ck-surface)',
                        border: '1px solid var(--ck-border)',
                      }}
                    >
                      {rawAddr || 'No street address recorded'}
                    </div>

                    {onOpenCustomer && (
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none', alignSelf: 'flex-start' }}
                        onClick={() => onOpenCustomer({ userId: order.userId || order.uid || '', name: row.customer, phone: rawPhone, address: rawAddr, orderId: row.id, order })}
                      >
                        History &amp; wallet →
                      </button>
                    )}
                  </div>
                </SectionCard>

                {/* Schedule & Riders */}
                <SectionCard title={isPureWalkIn ? 'Store Counter Schedule' : 'Schedule & Riders'} icon={isPureWalkIn ? Store : Calendar}>
                  <KvRow k={isWalkIn ? 'Drop-off' : 'Pickup'} v={formatDispatchSchedule(fmtDay(row.pickupDay), formatSlot24h(row.pickupSlot || ''))} />
                  <KvRow k={isWalkIn ? 'Collection' : 'Drop'} v={row.dropDay ? formatDispatchSchedule(fmtDay(row.dropDay), formatSlot24h(row.dropSlot || '')) : 'Standard (48h)'} />
                  {!isPureWalkIn && (
                    <>
                      <KvRow
                        k="Pickup rider"
                        v={riderDisplay.pickupName ? (
                          onOpenRider ? (
                            <button type="button" className="ck-link-btn" style={{ textDecoration: 'none', color: 'var(--ck-accent-2)', fontWeight: 600 }} onClick={() => onOpenRider(order.pickupRiderId || riderDisplay.pickupName)}>
                              {riderDisplay.pickupName}
                            </button>
                          ) : riderDisplay.pickupName
                        ) : 'Unassigned'}
                      />
                      <KvRow
                        k="Delivery rider"
                        v={riderDisplay.deliveryName ? (
                          onOpenRider ? (
                            <button type="button" className="ck-link-btn" style={{ textDecoration: 'none', color: 'var(--ck-accent-2)', fontWeight: 600 }} onClick={() => onOpenRider(order.deliveryRiderId || riderDisplay.deliveryName)}>
                              {riderDisplay.deliveryName}
                            </button>
                          ) : riderDisplay.deliveryName
                        ) : 'Unassigned'}
                      />
                    </>
                  )}
                  <KvRow k="Source" last v={formatSourceLabel(row.leadSource, isWalkIn)} />
                </SectionCard>

                {/* Bags & Rack */}
                <SectionCard
                  title="Bags & Rack"
                  icon={Package}
                  action={onManageBags && (
                    <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onManageBags(row)}>
                      {isViewer ? 'View' : 'Manage'}
                    </button>
                  )}
                >
                  <KvRow
                    k="Bags"
                    last={!rackSlots.length && !footwearLine}
                    v={bagCodes.length ? (
                      <span style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {bagCodes.map((b) => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => onOpenBag?.(b)}
                            style={{
                              border: '1px solid var(--ck-border-strong)',
                              background: 'var(--ck-surface)',
                              color: 'var(--ck-text)',
                              borderRadius: 5,
                              padding: '1px 6px',
                              fontFamily: 'ui-monospace, monospace',
                              fontSize: 11.5,
                              cursor: onOpenBag ? 'pointer' : 'default',
                            }}
                          >
                            {b}
                          </button>
                        ))}
                      </span>
                    ) : 'None yet'}
                  />
                  {rackSlots.length > 0 && <KvRow k="Rack" last={!footwearLine} v={rackSlots.join(', ')} />}
                  {footwearLine && <KvRow k="Footwear" last v={`${cleanServiceName(footwearLine.name)} · ${formatPieces(footwearLine.qty)}`} />}
                </SectionCard>
              </div>
            </div>

            {/* Full-Width Bottom Activity Log & Audit Trail */}
            <SectionCard
              title={`Activity Log & Audit Trail (${timeline.length})`}
              icon={Clock}
              action={loadingAudit ? <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Syncing history…</span> : null}
            >
              {/* Single-place Bag Lifecycle Summary */}
              {bagLifecycle.totalEverAssigned > 0 && (
                <div
                  style={{
                    marginBottom: 8,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid var(--ck-border-strong)',
                    background: 'var(--ck-surface)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                      <Package size={13} style={{ color: 'var(--ck-accent-2)' }} /> Bag Lifecycle Summary
                    </span>
                    <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                      <StatusPill tone="neutral" size="xs" label={`Ever assigned: ${bagLifecycle.totalEverAssigned}`} />
                      <StatusPill tone={bagLifecycle.activeCount > 0 ? 'blue' : 'ok'} size="xs" label={`Active: ${bagLifecycle.activeCount}`} />
                      <StatusPill tone="ok" size="xs" label={`Released / Delivered: ${bagLifecycle.releasedCount}`} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {bagLifecycle.bags.map((b) => (
                      <button
                        key={b.code}
                        type="button"
                        onClick={() => onOpenBag?.(b.code)}
                        title={b.releaseReason ? `${b.code} · ${b.releaseReason}${b.actor ? ` by ${b.actor}` : ''}` : `Bag ${b.code}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '2px 8px',
                          borderRadius: 6,
                          border: `1px solid ${b.status === 'active' ? 'var(--ck-accent-border)' : 'var(--ck-border-strong)'}`,
                          background: b.status === 'active' ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                          color: b.status === 'active' ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                          fontSize: 11,
                          fontFamily: 'ui-monospace, monospace',
                          cursor: onOpenBag ? 'pointer' : 'default',
                        }}
                      >
                        <strong>{b.code}</strong>
                        <span style={{ fontFamily: 'var(--ck-font)', fontSize: 10.5 }}>
                          {b.status === 'active' ? (b.slot ? `Rack ${b.slot}` : 'Active') : (b.status === 'delivered' ? 'Delivered' : 'Released')}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {timeline.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ck-text-muted)', padding: '6px 0' }}>
                  No activity logged yet.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 0, position: 'relative', paddingLeft: 16 }}>
                  <div
                    style={{
                      position: 'absolute',
                      left: 5,
                      top: 8,
                      bottom: 8,
                      width: 1,
                      background: 'var(--ck-border-strong)',
                    }}
                  />
                  {timeline.map((ev) => {
                    const dotColor = ev.tone === 'danger'
                      ? 'var(--ck-danger)'
                      : ev.tone === 'ok'
                        ? 'var(--ck-ok)'
                        : ev.tone === 'warn'
                          ? 'var(--ck-warn)'
                          : ev.tone === 'blue'
                            ? 'var(--ck-accent-2)'
                            : 'var(--ck-text-muted)';
                    return (
                      <div
                        key={ev.id}
                        style={{
                          position: 'relative',
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 12,
                          padding: '8px 0',
                          borderBottom: '1px solid var(--ck-border)',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            position: 'absolute',
                            left: -14,
                            top: 13,
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            background: dotColor,
                            border: '2px solid var(--ck-surface-2)',
                          }}
                        />
                        <div style={{ minWidth: 0, flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: ev.tone === 'danger' ? 'var(--ck-danger)' : 'var(--ck-text)' }}>
                              {ev.title}
                            </span>
                            <StatusPill tone={actorRoleTone(ev.actorRole)} size="xs" label={ev.actorRole} />
                            {ev.actorLabel && ev.actorLabel.toLowerCase() !== ev.actorRole.toLowerCase() && (
                              <span style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{ev.actorLabel}</span>
                            )}
                          </div>
                          {ev.detail && (
                            <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', lineHeight: 1.4 }}>
                              {ev.detail}
                            </div>
                          )}
                          <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 1 }}>
                            {ev.statusTransition ? (
                              <StatusPill tone="blue" size="xs" label={ev.statusTransition} />
                            ) : ev.statusAtEvent ? (
                              <StatusPill tone="neutral" size="xs" label={`Status: ${ev.statusAtEvent}`} />
                            ) : null}
                            <StatusPill
                              tone={ev.activeBagsCount > 0 ? 'neutral' : 'ok'}
                              size="xs"
                              label={ev.activeBagsCount > 0
                                ? `${ev.activeBagsCount} bag${ev.activeBagsCount === 1 ? '' : 's'} active`
                                : '0 bags left'}
                            />
                          </div>
                        </div>
                        <span className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                          {ev.atMs > 0 ? fmtTs(ev.atMs) : 'Timestamp n/a'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </SectionCard>
          </div>
        </div>
      </div>,
    document.body,
  );
}
