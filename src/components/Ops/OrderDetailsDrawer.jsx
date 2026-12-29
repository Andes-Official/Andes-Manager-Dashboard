import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  Bike,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Layers,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Package,
  Pencil,
  Phone,
  Sparkles,
  User,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  cleanServiceName,
  classifyPipelineStage,
  computeCanonicalOrderBill,
  formatInrSigned,
  formatPieces,
  isPlaceholderPhone,
  isSubscriptionRow,
  isWalkInOrder,
  resolveOrderNumberDisplay,
  resolveOrderRiderDisplay,
  SERVICE_GROUPS,
} from '../../lib/orders';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { formatDispatchSchedule } from '../../lib/dispatchTracker';
import { formatSlot24h } from '../../lib/timeFormat';
import { extractOrderCoordinates, resolveActivatedArea } from '../../lib/puneAreas';
import { bagDisplayCode } from '../../lib/darkStore';
import { fmtDay, fmtKg } from './shared';
import { StatusPill, formatStatusLabel } from '../ui';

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

function fmtTs(raw) {
  if (!raw) return '—';
  let ms = 0;
  if (typeof raw?.toMillis === 'function') ms = raw.toMillis();
  else if (typeof raw?.toDate === 'function') ms = raw.toDate().getTime();
  else if (typeof raw?.seconds === 'number') ms = raw.seconds * 1000;
  else if (typeof raw === 'number') ms = raw < 1e12 ? raw * 1000 : raw;
  else ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function SectionCard({ number, title, icon: Icon, children, action = null }) {
  return (
    <section
      style={{
        background: 'var(--ck-surface-2)',
        border: '1px solid var(--ck-border)',
        borderRadius: 12,
        padding: '13px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className="tabular"
            style={{
              width: 20,
              height: 20,
              borderRadius: 999,
              background: 'var(--ck-accent)',
              color: '#fff',
              fontSize: 11,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {number}
          </span>
          {Icon && <Icon size={13.5} style={{ color: 'var(--ck-text-muted)' }} />}
          <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>{title}</h3>
        </div>
        {action}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
    </section>
  );
}

function KvRow({ k, v, mono = false }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 12,
        padding: '4px 0',
        borderBottom: '1px solid var(--ck-border)',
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

export default function OrderDetailsDrawer({
  row,
  onClose,
  onVerify,
  verifying = false,
  onEdit,
  onEditPayment,
  onEditDetails,
  onAssign,
  onManageBags,
  onReschedule,
  onChangeStatus,
  onDelay,
  onUpgrade,
  onCancel,
  onOpenCustomer,
  onOpenRider,
  onOpenBag,
  onOpenOrderEditor,
  showRawPhone = true,
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedPayId, setCopiedPayId] = useState(false);

  useEffect(() => {
    setMoreOpen(false);
    if (!row) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (moreOpen) setMoreOpen(false);
        else onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [row, moreOpen, onClose]);

  if (typeof document === 'undefined' || !row) return null;

  const order = row.order || {};
  const orderNumber = resolveOrderNumberDisplay(order);
  const isWalkIn = isWalkInOrder(order);
  const isSub = isSubscriptionRow(row);
  const hasPass = Boolean(order.passApplied || order.andesPassApplied || order.passPlanId);
  const closed = row.isDelivered || isClosedOrder(row.orderStatus) || row.status === 'cancelled';
  const delayInfo = classifyOrderDelay(order);
  const bill = computeCanonicalOrderBill(row);
  const riderDisplay = resolveOrderRiderDisplay(order);
  const stage = classifyPipelineStage(row);
  const curStep = stepIndexOf(row);

  const rawAddr = String(
    row.address ||
    order.address ||
    order.location?.userEnteredAddress ||
    order.location?.address ||
    '',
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
  const isCash = String(row.payment?.method || '').toLowerCase() === 'cash';

  const statusTone = row.status === 'cancelled'
    ? 'danger'
    : row.isDelivered
      ? 'ok'
      : delayInfo.isOperationalDelay
        ? 'danger'
        : delayInfo.isCustomerHold
          ? 'amber'
          : row.status === 'pending'
            ? 'blue'
            : 'ok';

  const statusPillLabel = row.status === 'cancelled'
    ? 'Cancelled'
    : row.isDelivered
      ? 'Delivered'
      : delayInfo.isCustomerHold
        ? delayInfo.delayText
        : `${formatStatusLabel(row.orderStatus || stage || 'placed')}${row.status === 'pending' ? ' · To verify' : ''}`;

  const primaryAction = (() => {
    if (row.status === 'cancelled') return null;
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

  const history = [
    ...(Array.isArray(row.verification?.history) ? row.verification.history : []),
    ...(Array.isArray(order.editHistory) ? order.editHistory : []),
  ].slice(0, 12);

  const paymentBadgeLabel = bill.isPlanCovered
    ? 'Plan covered'
    : bill.weightPending
      ? 'Weight pending'
      : bill.isPaid
        ? (isCash ? 'Cash paid' : 'UPI paid')
        : `${isCash ? 'Cash' : 'UPI'} due · ₹${bill.due.toLocaleString('en-IN')}`;

  return createPortal(
    <AnimatePresence>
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
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          style={{
            position: 'absolute',
            inset: 0,
            background: 'var(--ck-backdrop)',
            backdropFilter: 'blur(4px)',
          }}
        />
        <motion.div
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ duration: 0.22, ease: [0.22, 0.8, 0.2, 1] }}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'relative',
            width: 'min(100vw, 720px)',
            height: '100vh',
            background: 'var(--ck-surface)',
            borderLeft: '1px solid var(--ck-border-strong)',
            boxShadow: 'var(--ck-shadow-lg)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            color: 'var(--ck-text)',
          }}
        >
          {/* Sticky Top Bar */}
          <header
            style={{
              padding: '13px 16px',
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
                      navigator.clipboard?.writeText(row.id);
                      setCopiedId(true);
                      setTimeout(() => setCopiedId(false), 1600);
                    }}
                    className="tabular"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      border: 'none',
                      background: 'none',
                      padding: 0,
                      color: 'var(--ck-text)',
                      fontSize: 18,
                      fontWeight: 700,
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
                  {isWalkIn && <StatusPill tone="neutral" size="xs" label="Walk-in" />}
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
                    type="button"
                    className="ck-btn-secondary"
                    onClick={() => setMoreOpen((v) => !v)}
                    aria-expanded={moreOpen}
                    style={{ padding: '7px 11px', fontSize: 12.5, borderRadius: 9 }}
                  >
                    More <MoreHorizontal size={14} />
                  </button>
                  {moreOpen && (
                    <>
                      <div style={{ position: 'fixed', inset: 0, zIndex: 20 }} onClick={() => setMoreOpen(false)} />
                      <div
                        style={{
                          position: 'absolute',
                          right: 0,
                          top: 'calc(100% + 5px)',
                          zIndex: 30,
                          minWidth: 200,
                          background: 'var(--ck-surface-2)',
                          border: '1px solid var(--ck-border-strong)',
                          borderRadius: 10,
                          padding: 5,
                          boxShadow: 'var(--ck-shadow-md)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        {onEdit && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEdit(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Pencil size={13} /> Edit items &amp; weight</span>
                          </button>
                        )}
                        {onOpenOrderEditor && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onOpenOrderEditor(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><ExternalLink size={13} /> Full order editor</span>
                          </button>
                        )}
                        {onEditPayment && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEditPayment(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><CreditCard size={13} /> Edit payment</span>
                          </button>
                        )}
                        {onAssign && !closed && !isWalkIn && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onAssign(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Bike size={13} /> {riderDisplay.riderId ? 'Reassign rider' : 'Assign rider'}</span>
                          </button>
                        )}
                        {onManageBags && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onManageBags(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Package size={13} /> Manage bags</span>
                          </button>
                        )}
                        {onReschedule && !closed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onReschedule(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Calendar size={13} /> Reschedule slot</span>
                          </button>
                        )}
                        {onEditDetails && !closed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onEditDetails(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Clock size={13} /> Edit pickup/drop dates</span>
                          </button>
                        )}
                        {onChangeStatus && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onChangeStatus(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Layers size={13} /> Change status</span>
                          </button>
                        )}
                        {onUpgrade && !closed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onUpgrade(row, null); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Sparkles size={13} /> Service upgrade</span>
                          </button>
                        )}
                        {onDelay && !closed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onDelay(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ck-warn)' }}><AlertTriangle size={13} /> Put on customer delay</span>
                          </button>
                        )}
                        {onCancel && !closed && (
                          <button type="button" className="ck-store-opt" onClick={() => { setMoreOpen(false); onCancel(row); }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--ck-danger)' }}><XCircle size={13} /> Cancel order</span>
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </header>

          {/* Scrollable Body */}
          <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 7-Step Order Journey Stepper */}
            {row.status !== 'cancelled' && (
              <div
                style={{
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border)',
                  borderRadius: 12,
                  padding: '12px 10px',
                  overflowX: 'auto',
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(68px, 1fr))', gap: 2 }}>
                  {JOURNEY_STEPS.map((st, idx) => {
                    const done = idx < curStep || (idx === 6 && row.isDelivered);
                    const current = idx === curStep && !row.isDelivered;
                    return (
                      <div key={st.id} style={{ textAlign: 'center', position: 'relative' }}>
                        <div style={{ display: 'flex', alignItems: 'center' }}>
                          <div style={{ flex: 1, height: 2, background: idx === 0 ? 'transparent' : (done || current ? 'var(--ck-accent)' : 'var(--ck-border-strong)') }} />
                          <div
                            style={{
                              width: 18,
                              height: 18,
                              borderRadius: 999,
                              background: done ? 'var(--ck-accent)' : 'var(--ck-surface)',
                              border: `2px solid ${done || current ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                              color: '#fff',
                              fontSize: 10,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {done ? <Check size={10} /> : current ? <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--ck-accent)' }} /> : null}
                          </div>
                          <div style={{ flex: 1, height: 2, background: idx === JOURNEY_STEPS.length - 1 ? 'transparent' : (done ? 'var(--ck-accent)' : 'var(--ck-border-strong)') }} />
                        </div>
                        <div style={{ fontSize: 10.5, fontWeight: current ? 700 : done ? 600 : 500, color: current ? 'var(--ck-accent-2)' : done ? 'var(--ck-text)' : 'var(--ck-text-muted)', marginTop: 5 }}>
                          {st.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 12 }}>
              {/* 1. Customer */}
              <SectionCard number={1} title="Customer" icon={User}>
                <KvRow k="Name" v={row.customer || '—'} />
                <KvRow
                  k="Phone"
                  v={
                    phoneInvalid ? (
                      <span style={{ color: 'var(--ck-danger)', fontWeight: 600 }}>{shownPhone}</span>
                    ) : (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <a href={`tel:${rawPhone}`} style={{ color: 'var(--ck-accent-2)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Phone size={11} /> {shownPhone}
                        </a>
                        <a href={`https://wa.me/91${waDigits}`} target="_blank" rel="noreferrer" style={{ color: 'var(--ck-ok)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          <MessageCircle size={11} /> WhatsApp
                        </a>
                      </span>
                    )
                  }
                />
                <KvRow k="Address" v={rawAddr || '—'} />
                <KvRow k="Type" v={isSub ? 'Monthly Subscription' : hasPass ? 'Andes Pass' : isWalkIn ? 'Walk-In' : 'Regular'} />
                {onOpenCustomer && (
                  <button
                    type="button"
                    className="ck-link-btn"
                    style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-accent-2)', marginTop: 4, textDecoration: 'none' }}
                    onClick={() => onOpenCustomer({ userId: order.userId, name: row.customer, phone: rawPhone, address: rawAddr })}
                  >
                    Open customer history &amp; wallet →
                  </button>
                )}
              </SectionCard>

              {/* 2. Schedule & Rider */}
              <SectionCard number={2} title="Schedule & rider" icon={Calendar}>
                <KvRow k="Pickup" v={formatDispatchSchedule(fmtDay(row.pickupDay), formatSlot24h(row.pickupSlot || ''))} />
                <KvRow k="Drop" v={row.dropDay ? formatDispatchSchedule(fmtDay(row.dropDay), formatSlot24h(row.dropSlot || '')) : 'Standard (48h)'} />
                <KvRow
                  k="Pickup rider"
                  v={isWalkIn ? 'Store Counter' : (riderDisplay.pickupName ? (
                    onOpenRider ? (
                      <button type="button" className="ck-link-btn" style={{ textDecoration: 'none', color: 'var(--ck-accent-2)', fontWeight: 600 }} onClick={() => onOpenRider(order.pickupRiderId || riderDisplay.pickupName)}>
                        {riderDisplay.pickupName}
                      </button>
                    ) : riderDisplay.pickupName
                  ) : 'Not assigned yet')}
                />
                <KvRow
                  k="Delivery rider"
                  v={isWalkIn ? 'Store Pickup' : (riderDisplay.deliveryName ? (
                    onOpenRider ? (
                      <button type="button" className="ck-link-btn" style={{ textDecoration: 'none', color: 'var(--ck-accent-2)', fontWeight: 600 }} onClick={() => onOpenRider(order.deliveryRiderId || riderDisplay.deliveryName)}>
                        {riderDisplay.deliveryName}
                      </button>
                    ) : riderDisplay.deliveryName
                  ) : 'Not assigned yet')}
                />
                <KvRow k="Source" v={formatSourceLabel(row.leadSource, isWalkIn)} />
              </SectionCard>
            </div>

            {/* 3. Items & Weight */}
            <SectionCard
              number={3}
              title="Items & weight"
              icon={Layers}
              action={onEdit && (
                <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onEdit(row)}>
                  Edit items
                </button>
              )}
            >
              {(row.lines || []).length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ck-text-muted)' }}>No service lines recorded yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                  {(row.lines || []).map((l, idx) => {
                    const isKg = l.isKg || l.group === 'wash_fold' || l.group === 'wash_iron';
                    const name = cleanServiceName(l.name);
                    const amt = Number(l.amount || 0);
                    return (
                      <div key={`${name}-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--ck-border)', fontSize: 12.5 }}>
                        <div style={{ minWidth: 0 }}>
                          <span style={{ fontWeight: 600, color: 'var(--ck-text)' }}>{name}</span>
                          <span style={{ color: 'var(--ck-text-muted)', fontSize: 11.5 }}> · {GROUP_LABELS[l.group] || 'Service'}</span>
                        </div>
                        <div className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {isKg && Number(l.kg) <= 0 ? (
                            <StatusPill tone="warn" size="xs" label="Weight pending" />
                          ) : (
                            <>
                              {isKg && <span style={{ color: 'var(--ck-text-dim)' }}>{fmtKg(l.kg)} · </span>}
                              <span>{formatPieces(l.qty)}</span>
                              {amt > 0 && <strong style={{ marginLeft: 8, color: 'var(--ck-text)' }}>₹{Math.round(amt).toLocaleString('en-IN')}</strong>}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4, fontSize: 12.5 }}>
                <span style={{ color: 'var(--ck-text-muted)' }}>Total pieces &amp; weight</span>
                <span className="tabular" style={{ fontWeight: 700, color: 'var(--ck-text)' }}>
                  {formatPieces(row.clothes || 0)} · {row.kg > 0 ? fmtKg(row.kg) : (bill.weightPending ? 'Not weighed yet' : '—')}
                </span>
              </div>
            </SectionCard>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 12 }}>
              {/* 4. Bill (UPI default, Cash fallback) */}
              <SectionCard
                number={4}
                title="Bill (UPI default · Cash fallback)"
                icon={CreditCard}
                action={onEditPayment && (
                  <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onEditPayment(row)}>
                    Edit payment
                  </button>
                )}
              >
                <KvRow k="Items" v={bill.weightPending && bill.itemsSubtotal <= 0 ? 'Weight pending' : `₹${bill.itemsSubtotal.toLocaleString('en-IN')}`} />
                <KvRow k="Delivery" v={bill.deliveryFee <= 0 ? 'Free' : `₹${bill.deliveryFee.toLocaleString('en-IN')}`} />
                {bill.convenienceFee > 0 && <KvRow k="Convenience fee" v={`₹${bill.convenienceFee.toLocaleString('en-IN')}`} />}
                {bill.discount > 0 && <KvRow k="Discount" v={formatInrSigned(-bill.discount)} />}
                {bill.walletUsed > 0 && <KvRow k="Wallet used" v={formatInrSigned(-bill.walletUsed)} />}
                <KvRow k="Total" v={<strong>{bill.isPlanCovered ? 'Plan covered' : `₹${bill.total.toLocaleString('en-IN')}`}</strong>} />
                <KvRow k="Paid" v={`₹${bill.paid.toLocaleString('en-IN')}`} />
                <KvRow k="Status" v={<StatusPill tone={bill.isPaid || bill.isPlanCovered ? 'ok' : 'warn'} size="xs" label={paymentBadgeLabel} />} />
                {bill.hasSubtotalMismatch && (
                  <div style={{ fontSize: 11.5, color: 'var(--ck-warn)', marginTop: 2 }}>
                    Note: itemized subtotal differs from stored order total. Verify weights/rates before closing.
                  </div>
                )}
                {row.payment?.paymentId && (
                  <KvRow
                    k="Payment ID"
                    mono
                    v={
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(row.payment.paymentId);
                          setCopiedPayId(true);
                          setTimeout(() => setCopiedPayId(false), 1600);
                        }}
                        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ck-accent-2)', display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5 }}
                      >
                        {row.payment.paymentId}
                        {copiedPayId ? <Check size={11} /> : <Copy size={11} />}
                      </button>
                    }
                  />
                )}
                {bill.weightPending && (
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    Wash price updates automatically once weighed at store.
                  </div>
                )}
              </SectionCard>

              {/* 5. Bags & Rack */}
              <SectionCard
                number={5}
                title="Bags & rack"
                icon={Package}
                action={onManageBags && (
                  <button type="button" className="ck-link-btn" style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }} onClick={() => onManageBags(row)}>
                    Manage bags
                  </button>
                )}
              >
                <KvRow
                  k="Bags"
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
                  ) : 'None yet (assigned at pickup)'}
                />
                <KvRow k="Rack" v={rackSlots.length ? rackSlots.join(', ') : '—'} />
                {footwearLine && (
                  <KvRow k="Footwear tag" v={`${cleanServiceName(footwearLine.name)} · ${formatPieces(footwearLine.qty)}`} />
                )}
              </SectionCard>
            </div>

            {/* 6. Notes & Issues */}
            <SectionCard number={6} title="Notes & issues" icon={AlertTriangle}>
              <KvRow k="Customer note" v={order.specialInstructions || order.notes || 'None'} />
              <KvRow k="Store note" v={order.managerNote || row.payment?.notes || 'None'} />
              <KvRow
                k="Delay / Hold"
                v={
                  row.isDelivered
                    ? 'None (delivered)'
                    : delayInfo.isCustomerHold
                      ? delayInfo.delayText
                      : delayInfo.isOperationalDelay
                        ? `${delayInfo.priorityTier} · ${delayInfo.delayText}`
                        : 'On time'
                }
              />
            </SectionCard>

            {/* 7. Activity Log */}
            <SectionCard number={7} title="Activity log" icon={Clock}>
              {history.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>Order placed via {formatSourceLabel(row.leadSource, isWalkIn)} on {fmtDay(row.pickupDay)}.</div>
              ) : (
                history.map((h, i) => (
                  <KvRow
                    key={`${h.at || i}-${i}`}
                    k={fmtTs(h.at || h.timestamp)}
                    v={`${formatStatusLabel(h.action || h.field || 'Updated')}${h.reason ? ` · ${h.reason}` : ''}`}
                  />
                ))
              )}
            </SectionCard>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body,
  );
}
