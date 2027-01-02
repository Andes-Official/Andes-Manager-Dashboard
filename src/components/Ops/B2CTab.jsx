import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import { createPortal } from 'react-dom';
import {
  Search, Loader2, AlertTriangle, Pencil, X,
  Copy, Check, Phone, MapPin, Calendar, Bike, Database, Zap, Package, Clock,
  MoreHorizontal, Layers, LayoutGrid, Table2, SlidersHorizontal, FlaskConical,
} from 'lucide-react';
import { cancelOrderAsManager, fetchPricesCatalog, setB2cPriority, setOrderChannel, searchOrdersInDatabase, maskPhone, saveB2cVerification, rescheduleLegFor } from '../../firebase';
import { ActionMenu, formatStatusLabel, StatusPill } from '../ui';
import { useOverlayEscape } from '../../lib/overlayStack';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { resolveActiveLegAndRider, resolveOrderRiderDisplay, computeCanonicalOrderBill, formatPieces, getPriorityMeta, isActivePriorityOrder, isCancelledOrder, resolveCancellationAttribution, classifyPipelineStage, num } from '../../lib/orders';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { SERVICE_BUCKETS } from '../../lib/orderBagDetails';
import { formatDispatchSchedule } from '../../lib/dispatchTracker';
import { formatSlot24h } from '../../lib/timeFormat';
import { ALL_AREA_NAMES, normalizeAreaKey } from '../../lib/puneAreas';
import { formatActionableError } from '../../lib/errorGuidance';
import { getOrderPartialMeta } from '../../lib/partialDelivery';
import { buildB2cRow, getCanonicalPaymentPill, SERVICE_GROUPS, LEAD_SOURCE_TYPES, isSubscriptionRow, isTestOrderLike, stageOf, isWalkInOrder, isPureStoreWalkIn } from '../../lib/orders';
import { buildB2cSearchIndex, matchB2cRow, tokenizeQuery, splitHighlightParts } from '../../lib/b2cSearch';
export { isSubscriptionRow, stageOf };
import {
  fmtKg, fmtDay, EmptyState, StatusBadge, RowActions, ReasonSheet, HistoryList,
  STATUS_FILTERS, matchesFilter,
} from './shared';
import useRenderWindow from '../../hooks/useRenderWindow';

// The red "N Active Orders Delayed" banner is hidden for now. Set to true to show it again.
const SHOW_DELAYED_BANNER = false;

// The B2C page offers these status chips (B2B keeps the full list).
const B2C_STATUS_FILTERS = [
  ...STATUS_FILTERS.filter((f) => ['all'].includes(f.id)),
  { id: 'priority', label: 'Priority' },
  ...STATUS_FILTERS.filter((f) => ['todo'].includes(f.id)),
  { id: 'overdue', label: 'Overdue' },
  { id: 'ready', label: 'Order Ready' },
  { id: 'in_progress', label: 'In Progress' },
  ...STATUS_FILTERS.filter((f) => ['verified', 'completed', 'cancelled'].includes(f.id)),
];

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const leadLabels = Object.fromEntries(LEAD_SOURCE_TYPES.map((l) => [l.id, l.label]));
const isKgLine = (l) => l.group === 'wash_fold' || l.group === 'wash_iron';

function Highlight({ text, tokens }) {
  const str = String(text ?? '');
  if (!tokens?.length) return str;
  const parts = splitHighlightParts(str, tokens);
  return parts.map((p, i) => (p.hit ? <mark key={i} className="search-hl">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>));
}

import {
  getOrderCanonicalArea,
  getOrderFullAddr,
  RewashStrip,
  UpgradeList,
  ReceiptStrip,
  isClosedOrder,
  EditPaymentSheet,
  AssignRiderSheet,
  StatusSheet,
  EditDetailsSheet,
  DelaySheet,
  RescheduleSheet,
  PriorityConfirmSheet,
  TestOrderConfirmSheet,
  EditSheet,
  UpgradeSheet,
} from './OrderActionSheets';
export {
  EditPaymentSheet,
  AssignRiderSheet,
  StatusSheet,
  EditDetailsSheet,
  DelaySheet,
  RescheduleSheet,
  PriorityConfirmSheet,
  TestOrderConfirmSheet,
  EditSheet,
  UpgradeSheet,
};

export const OrderRow = React.memo(function OrderRow({ row, highlight, isJustEdited, searchMatch, searchTokens, onOpenCustomer, onOpenDetails, onEdit, onCancel, onEditPayment, onUpgrade, onReschedule, onDelay, onAssign, onEditDetails, onChangeStatus, onToggleTestOrder, onManageBags, onOpenOrderEditor, showRawPhone = false, isViewer = false, compact = true }) {
  const { notify } = useConsoleNotice();
  const {
    openCustomer: navOpenCustomer,
    openOrderEditor: navOpenOrderEditor,
    openBag,
    openRider,
  } = useOpsNavigation();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedPayId, setCopiedPayId] = useState(false);
  const [pendingChannel, setPendingChannel] = useState(null); // { next, label }
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsBtnRef = useRef(null);
  const [priorityConfirmOpen, setPriorityConfirmOpen] = useState(false);
  const [priorityBusy, setPriorityBusy] = useState(false);
  const [priorityErr, setPriorityErr] = useState('');
  useOverlayEscape(priorityConfirmOpen && !priorityBusy, () => setPriorityConfirmOpen(false));
  useOverlayEscape(Boolean(pendingChannel), () => setPendingChannel(null));
  const isPriorityOn =
    row.order?.priority === 'high' ||
    row.order?.priority === true ||
    row.order?.isPriority === true;
  const confirmPriorityToggle = async () => {
    setPriorityBusy(true);
    setPriorityErr('');
    try {
      await setB2cPriority(row.id, !isPriorityOn);
      setPriorityConfirmOpen(false);
    } catch (e) {
      setPriorityErr(formatActionableError(e, 'Update priority'));
    } finally {
      setPriorityBusy(false);
    }
  };

  const orderBagIds = useMemo(() => {
    const seen = new Set();
    const out = [];
    const push = (val) => {
      const s = String(val || '').trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    };
    if (Array.isArray(row.order?.bags)) {
      row.order.bags.forEach((b) => push(b?.bagCode || b?.short_code || b?.bagId || b?.bag_id || (typeof b === 'string' ? b : '')));
    }
    if (Array.isArray(row.order?.juteBagIds)) {
      row.order.juteBagIds.forEach((b) => push(b));
    }
    return out;
  }, [row.order?.bags, row.order?.juteBagIds]);

  const run = async (action) => {
    if (isViewer) return;
    setBusy(true);
    try {
      await saveB2cVerification(row, action, { lines: row.lines, preservePricing: true });
    } catch (err) {
      notify.error(err, { title: `Could not ${action} order`, action: `B2CTab.OrderRow.${action}` });
    }
    setBusy(false);
  };

  const orderNumber = row.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${row.id.slice(-6).toUpperCase()}`;
  const riderDisplay = resolveOrderRiderDisplay(row.order);
  const isWalkIn = isWalkInOrder({ ...row.order, id: row.id });
  const isPureStoreOnly = isPureStoreWalkIn({ ...row.order, id: row.id });
  const isWalkInHomeDelivery = isWalkIn && !isPureStoreOnly;
  const hasAssignedRiderInfo = Boolean(riderDisplay.riderId || riderDisplay.name);
  const canonicalArea = getOrderCanonicalArea(row.order);
  const fullAddr = getOrderFullAddr(row);
  const delayInfo = classifyOrderDelay(row.order || row);
  const statusLower = String(row.orderStatus || '').toLowerCase();
  const statusDotClass = statusLower.includes('cancel')
    ? 'ck-dot-rose'
    : statusLower.includes('deliver') || statusLower.includes('complete')
      ? 'ck-dot-ok'
      : statusLower.includes('ready') || statusLower.includes('out for delivery')
        ? 'ck-dot-violet'
        : statusLower.includes('pending')
          ? 'ck-dot-amber'
          : 'ck-dot-blue';
  const payPill = getCanonicalPaymentPill(row);
  const payAmt = Math.round(Number(row.payment?.amount || 0));
  const hasAndesPass = Boolean(payPill.passBadge || row.order?.andesPassApplied || row.order?.passApplied || row.order?.passPlanId);
  const rowPartial = row.partialMeta || getOrderPartialMeta(row.order, { verification: row.verification });
  const isPlanCovered = payPill.coverage?.kind === 'plan_covered';
  const isEmpBenefit = payPill.coverage?.isEmployeeBenefit && payAmt <= 0;
  const payDotClass = isEmpBenefit
    ? 'ck-dot-blue'
    : isPlanCovered
      ? 'ck-dot-violet'
      : rowPartial.hasExplicitSplitDue
        ? 'ck-dot-amber'
        : row.payment.status === 'paid'
          ? 'ck-dot-ok'
          : row.payment.status === 'failed'
            ? 'ck-dot-rose'
            : 'ck-dot-amber';
  const isCancRow = row.status === 'cancelled' || isCancelledOrder(row.order || {});
  const payLabel = isCancRow
    ? (row.payment.status === 'paid' && payAmt > 0 ? 'Cancelled · Paid' : 'Cancelled · No charge')
    : payPill.label;

  const handleOpenCustomer = () => {
    const payload = {
      userId: row.order?.userId || row.order?.uid || '',
      name: row.customer,
      phone: row.phone,
      address: row.address || '',
      orderId: row.id,
      order: row.order,
    };
    if (onOpenCustomer) onOpenCustomer(payload);
    else navOpenCustomer(payload);
  };

  const handleOpenEditor = () => {
    if (onOpenOrderEditor) onOpenOrderEditor(row);
    else navOpenOrderEditor(row.id);
  };

  const copyId = (e) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(row.id);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copyPayId = (e) => {
    e.stopPropagation();
    if (!row.payment?.paymentId) return;
    navigator.clipboard?.writeText(row.payment.paymentId);
    setCopiedPayId(true);
    setTimeout(() => setCopiedPayId(false), 2000);
  };

  const handleOpenDetails = () => {
    if (onOpenDetails) onOpenDetails(row);
    else handleOpenEditor();
  };

  // Compact scannable Order Tile (answers: who, where, when, how much, next action)
  if (compact) {
    const bill = computeCanonicalOrderBill(row);
    const pStage = classifyPipelineStage(row);
    const isClosedRow = row.isDelivered || isClosedOrder(row.orderStatus) || row.status === 'cancelled';
    const showVerifyBtn = !isViewer && !isClosedRow && (row.status === 'pending' || row.status === 'changed');
    const prioMeta = getPriorityMeta(row);
    const cancelAttr = resolveCancellationAttribution(row.order, row.verification);
    const methodLabel = row.payment?.methodLabel || 'UPI';
    const moneyText = isCancRow
      ? (bill.isPaid && bill.total > 0 ? `Cancelled · ₹${bill.total.toLocaleString('en-IN')} paid` : 'Cancelled · No charge')
      : isEmpBenefit
        ? 'Employee Benefit'
        : bill.isPlanCovered
          ? 'Plan covered'
          : bill.weightPending
            ? 'Weight pending'
            : bill.hasExplicitSplitDue
              ? bill.moneySplitLabel
              : bill.total <= 0
                ? (bill.discount + bill.walletUsed > 0 ? 'Discounted (₹0)' : '₹0')
                : bill.isPaid
                  ? `₹${bill.total.toLocaleString('en-IN')} · ${methodLabel} paid${hasAndesPass ? ' · Andes Pass' : ''}`
                  : payPill.coverage?.hasSubscription
                    ? `${payPill.label}${hasAndesPass ? ' · Andes Pass' : ''}`
                    : `₹${bill.due.toLocaleString('en-IN')} · ${methodLabel} due${hasAndesPass ? ' · Andes Pass' : ''}`;
    const cardStatusLabel = isCancRow
      ? 'Cancelled'
      : row.isDelivered
        ? 'Delivered'
        : rowPartial.isPartReady
          ? rowPartial.partReadyLabel
          : delayInfo.isCustomerHold
            ? 'Customer delayed'
            : delayInfo.isOperationalDelay
              ? delayInfo.categoryLabel
              : showVerifyBtn
                ? 'To verify'
                : formatStatusLabel(row.orderStatus || pStage || 'placed');
    const cardStatusTone = isCancRow
      ? 'danger'
      : row.isDelivered
        ? 'ok'
        : delayInfo.isOperationalDelay
          ? 'danger'
          : delayInfo.isCustomerHold
            ? 'warn'
            : showVerifyBtn
              ? 'blue'
              : pStage === 'ready' || pStage === 'out_for_delivery'
                ? 'ok'
                : 'blue';
    const rawSlot = pStage === 'ready' || pStage === 'out_for_delivery' || row.isDelivered
      ? { label: 'Drop', day: row.dropDay || row.pickupDay, slot: row.dropSlot || '' }
      : { label: 'Pickup', day: row.pickupDay, slot: row.pickupSlot || '' };
    const cancelBadge = cancelAttr.badgeLabel && cancelAttr.badgeLabel.toLowerCase() !== 'cancelled'
      ? ` · ${cancelAttr.badgeLabel}`
      : '';
    const slotText = isCancRow
      ? [cancelBadge.replace(/^\s*·\s*/, ''), cancelAttr.reason].filter(Boolean).join(' · ') || 'No charge'
      : `${rawSlot.label} · ${formatDispatchSchedule(fmtDay(rawSlot.day), formatSlot24h(rawSlot.slot))}`;
    const riderShort = isPureStoreOnly
      ? 'Store Counter'
      : (riderDisplay.deliveryName || riderDisplay.pickupName || riderDisplay.name || 'Unassigned');

    return (
      <article
        className={`b2c-card ops-row ops-st-${row.status} ${highlight ? 'ops-row-hl' : ''} ${searchMatch ? 'b2c-card-matched' : ''}`}
        id={`b2c-${row.id}`}
        onClick={handleOpenDetails}
        style={{
          background: 'var(--ck-surface)',
          border: `1px solid ${highlight ? 'var(--ck-accent)' : prioMeta.active ? 'var(--ck-warn-border)' : 'var(--ck-border)'}`,
          borderRadius: 12,
          padding: '13px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          cursor: 'pointer',
          boxShadow: 'var(--ck-sheen)',
          transition: 'border-color 140ms var(--ck-ease), transform 140ms var(--ck-ease)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
            <span className="tabular" style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--ck-accent-2)' }}>
              <Highlight text={orderNumber} tokens={searchTokens} />
            </span>
            {prioMeta.active && (
              <StatusPill
                tone="warn"
                size="xs"
                label={`${prioMeta.label}${prioMeta.byTimeLabel ? ` · ${prioMeta.byTimeLabel}` : ''}`}
              />
            )}
            {isWalkIn && <StatusPill tone="neutral" size="xs" label="Walk-in" />}
            {isTestOrderLike(row) && <StatusPill tone="warn" size="xs" label="Test Order" />}
            {isJustEdited && <StatusPill tone="ok" size="xs" label="Saved" />}
          </div>
          <StatusPill tone={cardStatusTone} size="xs" label={cardStatusLabel} />
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <Highlight text={row.customer} tokens={searchTokens} />
          </div>
          {canonicalArea && (
            <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', flexShrink: 0 }}>
              <Highlight text={canonicalArea} tokens={searchTokens} />
            </span>
          )}
        </div>

        <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
          {slotText}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
          <span className="tabular" style={{ fontWeight: 600, color: bill.weightPending ? 'var(--ck-warn)' : 'var(--ck-text)' }}>
            {moneyText}
            {row.clothes > 0 && <span style={{ fontWeight: 500, color: 'var(--ck-text-muted)' }}> · {formatPieces(row.clothes)}</span>}
          </span>
          <span style={{ color: 'var(--ck-text-muted)', fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 165 }}>
            Rider: <strong style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>{riderShort}</strong>
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginTop: 3,
            paddingTop: 9,
            borderTop: '1px solid var(--ck-border)',
          }}
        >
          <span style={{ color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 600 }}>
            Open details →
          </span>
          <div onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {showVerifyBtn ? (
              <button
                type="button"
                className="ck-btn-primary"
                disabled={busy}
                onClick={() => run('verify')}
                style={{ padding: '5px 12px', fontSize: 12, borderRadius: 8 }}
              >
                {busy ? 'Saving…' : 'Verify'}
              </button>
            ) : !isViewer && !isClosedRow && pStage === 'ready' && !isPureStoreOnly && !riderDisplay.riderId && onAssign ? (
              <button
                type="button"
                className="ck-btn-primary"
                onClick={() => onAssign(row)}
                style={{ padding: '5px 12px', fontSize: 12, borderRadius: 8 }}
              >
                Assign
              </button>
            ) : !isViewer && !isClosedRow && !bill.isPaid && !bill.weightPending && bill.total > 0 && onEditPayment ? (
              <button
                type="button"
                className="ck-btn-secondary"
                onClick={() => onEditPayment(row)}
                style={{ padding: '5px 10px', fontSize: 12, borderRadius: 8 }}
              >
                Payment
              </button>
            ) : null}
          </div>
        </div>
      </article>
    );
  }

  const quietChipStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: '2px 8px',
    borderRadius: 6,
    border: '1px solid var(--ck-border)',
    background: 'var(--ck-surface-2)',
    color: 'var(--ck-text-dim)',
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
  };

  return (
    <div
      className={`b2c-card ops-row ops-st-${row.status} ${highlight ? 'ops-row-hl' : ''} ${searchMatch ? 'b2c-card-matched' : ''}`}
      id={`b2c-${row.id}`}
      style={{
        background: 'var(--ck-surface)',
        border: `1px solid ${highlight ? 'var(--ck-accent)' : 'var(--ck-border)'}`,
        borderRadius: 14,
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow: 'var(--ck-sheen)',
      }}
    >
      {searchMatch && (
        <div className="b2c-match-strip">
          <span className="b2c-match-section">{searchMatch.sectionLabel}</span>
          <div className="b2c-match-fields">
            {searchMatch.matches.slice(0, 5).map((m, idx) => (
              <span key={`${m.label}-${idx}`} className="b2c-match-chip">
                <strong>{m.label}:</strong>{' '}
                <Highlight text={m.value.length > 64 ? `${m.value.slice(0, 64)}…` : m.value} tokens={searchTokens} />
              </span>
            ))}
            {searchMatch.matches.length > 5 && (
              <span className="b2c-match-more">+{searchMatch.matches.length - 5} more</span>
            )}
          </div>
        </div>
      )}

      {/* 1. Calm Utilitarian Header Bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
          <button
            type="button"
            onClick={copyId}
            title="Click to copy full Order ID"
            className="tabular"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px',
              borderRadius: 6,
              border: '1px solid var(--ck-border-strong)',
              background: 'var(--ck-surface-2)',
              color: 'var(--ck-text)',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Highlight text={orderNumber} tokens={searchTokens} />
            {copied ? <Check size={11} color="var(--ck-accent-2)" /> : <Copy size={11} style={{ opacity: 0.55 }} />}
          </button>

          {row.orderStatus && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-text)', background: 'transparent', borderColor: 'var(--ck-border)' }}>
              <span className={`ck-dot ${statusDotClass}`} />
              {formatStatusLabel(row.orderStatus)}
            </span>
          )}

          {isWalkIn && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-accent-2)', borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)' }}>
              <span className="ck-dot ck-dot-blue" />
              Walk-In
            </span>
          )}
          {isTestOrderLike(row) && (
            <StatusPill tone="warn" size="xs" label="Test Order" />
          )}

          {orderBagIds.map((bid) => (
            <button
              key={bid}
              type="button"
              onClick={() => openBag(bid)}
              title={`Open bag ${bid} on Dark Store floor`}
              style={{
                border: '1px solid var(--ck-border-strong)',
                background: 'var(--ck-surface-2)',
                color: 'var(--ck-text-dim)',
                borderRadius: 6,
                padding: '2px 7px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {bid}
            </button>
          ))}

          {row.managerDelay && !isClosedOrder(row.orderStatus) && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-danger)', borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)' }} title={row.managerDelay.reason || 'Marked delayed by the team'}>
              <span className="ck-dot ck-dot-rose" /> Delayed · {fmtDay(row.managerDelay.deliveryDate)}
            </span>
          )}
          {!row.managerDelay && delayInfo.isCustomerHold && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-text-dim)' }} title={delayInfo.delayText}>
              <span className="ck-dot ck-dot-violet" /> {delayInfo.delayText}
            </span>
          )}
          {!row.managerDelay && !delayInfo.isCustomerHold && delayInfo.isOperationalDelay && (
            <span style={{ ...quietChipStyle, color: delayInfo.category === 'pickup_delay' ? 'var(--ck-danger)' : 'var(--ck-warn)' }} title={`Scheduled: ${fmtDay(row.dropDay || row.pickupDay)}`}>
              <span className={`ck-dot ${delayInfo.category === 'pickup_delay' ? 'ck-dot-rose' : 'ck-dot-amber'}`} /> {delayInfo.delayText}
            </span>
          )}
          {row.order?.conflictFlag && !row.isDelivered && !isClosedOrder(row.orderStatus) && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-danger)' }} title={row.order?.conflictReason || 'Bag conflict'}>
              <span className="ck-dot ck-dot-rose" /> Conflict
            </span>
          )}
          {row.rewash?.isRewash && (
            <span style={quietChipStyle}>
              <span className="ck-dot ck-dot-violet" /> Rewash{row.rewash.parent ? ` · #${row.rewash.parent}` : ''}
            </span>
          )}
          {row.removedServices.length > 0 && (
            <span style={quietChipStyle} title="Booked but not handed over; skipped at pickup and left out of the bill">
              <span className="ck-dot ck-dot-amber" /> Skipped: {row.removedServices.join(', ')}
            </span>
          )}
          {row.rewash?.requestedFor && (
            <span style={quietChipStyle} title={`Rewash order ${row.rewash.requestedFor}`}>
              <span className="ck-dot ck-dot-violet" /> Rewash req.
            </span>
          )}
          {row._fromFullDb && (
            <span style={quietChipStyle} title="Loaded automatically from outside the selected date range">
              <Database size={10} /> Full DB
            </span>
          )}
          {row.order?.priorityAutoEscalated && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-danger)' }}>
              <span className="ck-dot ck-dot-rose" /> Auto-SLA
            </span>
          )}
          {row.order?.slaApologyWhatsAppSent && (
            <span style={quietChipStyle}>
              <span className="ck-dot ck-dot-blue" /> WA sent
            </span>
          )}
          {isJustEdited && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-ok)' }}>
              <span className="ck-dot ck-dot-ok" /> Saved
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', position: 'relative' }}>
          <StatusBadge status={row.status} locked={row.locked} />
          {isPriorityOn && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-warn)', borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)' }}>
              <Zap size={10} /> Priority
            </span>
          )}
          <button
            type="button"
            className="ck-btn-secondary"
            style={{ padding: '4px 9px', fontSize: 11.5, borderRadius: 7 }}
            onClick={handleOpenEditor}
            title="Open full order editor (services, bags, weights, payment balance)"
          >
            <Pencil size={11} /> Edit
          </button>
          {onManageBags && (
            <button
              type="button"
              className="ck-btn-ghost"
              style={{ padding: '4px 8px', fontSize: 11.5, borderRadius: 7, border: '1px solid var(--ck-border)' }}
              onClick={() => onManageBags(row)}
              title="Assign, swap, move or inspect jute bags for this order"
            >
              <Package size={12} /> {orderBagIds.length > 0 ? `Bags (${orderBagIds.length})` : 'Bags'}
            </button>
          )}
          <div style={{ position: 'relative' }}>
            <button
              ref={actionsBtnRef}
              type="button"
              className="ck-btn-ghost"
              style={{ padding: '4px 8px', fontSize: 11.5, borderRadius: 7, border: '1px solid var(--ck-border)' }}
              onClick={() => setActionsMenuOpen((v) => !v)}
              aria-expanded={actionsMenuOpen}
              aria-haspopup="menu"
            >
              Actions <MoreHorizontal size={13} />
            </button>
            <ActionMenu
              open={actionsMenuOpen}
              onClose={() => setActionsMenuOpen(false)}
              anchorRef={actionsBtnRef}
              align="right"
              minWidth={176}
              zIndex={9860}
              ariaLabel="Order actions"
            >
              {!isViewer && (isPriorityOn || !isClosedOrder(row.orderStatus)) && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    setPriorityErr('');
                    setPriorityConfirmOpen(true);
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: isPriorityOn ? 'var(--ck-warn)' : 'var(--ck-text)' }}>
                    <Zap size={12} /> {isPriorityOn ? 'Unmark Priority' : 'Mark Priority'}
                  </span>
                </button>
              )}
              {!isViewer && onReschedule && rescheduleLegFor(row.orderStatus) && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => { setActionsMenuOpen(false); onReschedule(row); }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <Calendar size={12} /> Reschedule
                  </span>
                </button>
              )}
              {!isViewer && onEditDetails && !isClosedOrder(row.orderStatus) && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => { setActionsMenuOpen(false); onEditDetails(row); }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <Pencil size={12} /> Edit Dates
                  </span>
                </button>
              )}
              {!isViewer && onChangeStatus && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => { setActionsMenuOpen(false); onChangeStatus(row); }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <Layers size={12} /> Edit Status
                  </span>
                </button>
              )}
              {!isViewer && onDelay && !isClosedOrder(row.orderStatus) && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => { setActionsMenuOpen(false); onDelay(row); }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--ck-warn)' }}>
                    <AlertTriangle size={12} /> Mark Delayed
                  </span>
                </button>
              )}
              {!isViewer && onToggleTestOrder && (
                <button
                  type="button"
                  role="menuitem"
                  className="ck-store-opt"
                  onClick={() => { setActionsMenuOpen(false); onToggleTestOrder(row); }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: isTestOrderLike(row) ? 'var(--ck-accent-2)' : 'var(--ck-warn)' }}>
                    <FlaskConical size={12} /> {isTestOrderLike(row) ? 'Unmark Test Order' : 'This was a Test Order'}
                  </span>
                </button>
              )}
            </ActionMenu>
          </div>
        </div>
      </div>

      {/* 2. Clean 2-Column Info Strip (Customer & Location | Schedule & Rider) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: 12,
          padding: '10px 12px',
          borderRadius: 10,
          background: 'var(--ck-surface-2)',
          border: '1px solid var(--ck-border)',
        }}
      >
        {/* Left: Customer, Phone, Channel & Address */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ck-link-btn"
              style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}
              onClick={handleOpenCustomer}
              title="View all orders & wallet for this customer"
            >
              <Highlight text={row.customer} tokens={searchTokens} />
            </button>
            {row.leadSource && (
              <select
                value={row.leadSource}
                disabled={busy}
                title="Change the channel this order came through"
                style={{
                  background: 'var(--ck-surface)',
                  border: '1px solid var(--ck-border-strong)',
                  color: 'var(--ck-text-dim)',
                  borderRadius: 6,
                  padding: '2px 7px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none',
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === row.leadSource) return;
                  const label = LEAD_SOURCE_TYPES.find((l) => l.id === next)?.label || next;
                  setPendingChannel({ next, label });
                }}
              >
                {LEAD_SOURCE_TYPES.filter((l) => l.id !== 'all').map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--ck-text-dim)' }}>
            {row.phone && (
              <a href={showRawPhone ? `tel:${row.phone}` : undefined} className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--ck-text-dim)', textDecoration: 'none' }} title={showRawPhone ? 'Call customer' : 'Customer phone masked'}>
                <Phone size={11} /> <Highlight text={maskPhone(row.phone, showRawPhone)} tokens={searchTokens} />
              </a>
            )}
            {canonicalArea && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--ck-text)', fontWeight: 600, fontSize: 11.5 }}>
                <MapPin size={11} style={{ color: 'var(--ck-accent-2)' }} /> <Highlight text={canonicalArea} tokens={searchTokens} />
              </span>
            )}
          </div>
          {fullAddr && (
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', lineHeight: 1.35 }}>
              <Highlight text={fullAddr} tokens={searchTokens} />
            </div>
          )}
        </div>

        {/* Right: Pickup / Drop Schedule & Rider */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            minWidth: 0,
            fontSize: 12,
            color: 'var(--ck-text-dim)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Calendar size={12} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
            <span>Pickup: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{fmtDay(row.pickupDay)}</strong></span>
            {typeof row.pickupSlot === 'string' && row.pickupSlot && <span className="tabular" style={{ color: 'var(--ck-text-muted)' }}>({formatSlot24h(row.pickupSlot)})</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Clock size={12} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
            <span>Drop: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{row.dropDay ? fmtDay(row.dropDay) : 'Standard'}</strong></span>
            {typeof row.dropSlot === 'string' && row.dropSlot && <span className="tabular" style={{ color: 'var(--ck-text-muted)' }}>({formatSlot24h(row.dropSlot)})</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} title="Assigned rider for current leg">
            <Bike size={12} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
            {isPureStoreOnly ? (
              <span style={{ color: 'var(--ck-text)', fontWeight: 600 }}>Walk-in · Store Only</span>
            ) : (
              <>
                {isWalkInHomeDelivery && (
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 5, background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', border: '1px solid var(--ck-accent-border)' }}>
                    Walk-in · Home Delivery
                  </span>
                )}
                {hasAssignedRiderInfo ? (
                  <button
                    type="button"
                    className="ck-link-btn"
                    style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                    title="Open rider profile"
                    onClick={() => openRider(riderDisplay.riderId || riderDisplay.name)}
                  >
                    <Highlight text={riderDisplay.label} tokens={searchTokens} />
                  </button>
                ) : (
                  <span style={{ color: 'var(--ck-text-muted)' }}>Unassigned</span>
                )}
                {!isClosedOrder(row.orderStatus) && (() => {
                  const stNorm = String(row.order?.status || row.orderStatus || '').toLowerCase().trim();
                  const isReadyPart = rowPartial.isPartReady || row.order?.partialDeliveryReady === true || rowPartial.isRestReady;
                  const blockedNotReady = !isReadyPart && (['reached laundry facility', 'reached store', 'processing', 'washing', 'drying', 'ironing', 'folding'].includes(stNorm) || row.order?.readyOnRack === false);
                  return (
                    <button
                      type="button"
                      className="ck-btn-ghost"
                      disabled={blockedNotReady}
                      style={{ padding: '2px 7px', fontSize: 11, border: '1px solid var(--ck-border)', borderRadius: 6, ...(blockedNotReady ? { opacity: 0.45, cursor: 'not-allowed' } : {}) }}
                      onClick={() => onAssign(row)}
                      title={blockedNotReady ? 'Bags must be Ready on Rack before assigning a delivery rider' : (rowPartial.restAssignBanner || 'Assign or reassign the rider')}
                    >
                      {row.order?.riderId ? 'Reassign' : 'Assign'}
                    </button>
                  );
                })()}
                {typeof row.riderPhone === 'string' && row.riderPhone && (
                  <a href={`tel:${row.riderPhone}`} className="tabular" style={{ color: 'var(--ck-text-muted)', fontSize: 11.5, textDecoration: 'none' }} title={`Call rider (${maskPhone(row.riderPhone, showRawPhone)})`}>
                    {maskPhone(row.riderPhone, showRawPhone)}
                  </a>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {row.rewash?.isRewash && <RewashStrip rewash={row.rewash} />}

      {/* 3. Active-Only Service Buckets + Right-Aligned Total Strip */}
      {(() => {
        const activeBuckets = SERVICE_BUCKETS.map((b) => {
          const entry = row.serviceBreakdown?.[b.key] || { qty: 0, kg: 0 };
          return { ...b, qty: Number(entry.qty) || 0, kg: Number(entry.kg) || 0 };
        }).filter((b) => b.qty > 0 || b.kg > 0);
        const hasOther = (row.serviceBreakdown?.other?.qty > 0 || row.serviceBreakdown?.other?.kg > 0);
        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: '9px 12px',
              borderRadius: 10,
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0, flex: '1 1 220px' }}>
              {activeBuckets.map((b) => (
                <span
                  key={b.key}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: 'var(--ck-surface)',
                    border: '1px solid var(--ck-border-strong)',
                    fontSize: 11.5,
                    color: 'var(--ck-text)',
                  }}
                >
                  <span className="ck-dot ck-dot-blue" />
                  <span style={{ color: 'var(--ck-text-dim)', fontWeight: 500 }}>{b.label}</span>
                  <strong className="tabular">{b.qty} pcs{b.kg > 0 ? ` · ${fmtKg(b.kg)}` : ''}</strong>
                </span>
              ))}
              {hasOther && (
                <span style={quietChipStyle}>
                  <span className="ck-dot ck-dot-violet" />
                  Other: {row.serviceBreakdown.other.qty || 0} pcs
                  {row.serviceBreakdown.other.kg > 0 ? ` · ${fmtKg(row.serviceBreakdown.other.kg)}` : ''}
                </span>
              )}
              {activeBuckets.length === 0 && !hasOther && (
                <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                  {row.kg > 0 ? fmtKg(row.kg) : (row.weightPending ? 'Weight pending' : 'No weighed items')}
                  {row.clothes > 0 ? ` · ${row.clothes} pcs` : ''}
                </span>
              )}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 12,
                marginLeft: 'auto',
                whiteSpace: 'nowrap',
              }}
              title={row.feeOnlyExplanation || undefined}
            >
              <span className="tabular" style={{ fontSize: 12, color: row.weightPending ? 'var(--ck-warn)' : 'var(--ck-text-dim)', fontWeight: 600 }}>
                {row.kg > 0 ? fmtKg(row.kg) : (row.weightPending ? 'Unweighed' : '—')} · {row.clothes} pcs
              </span>
              <span className="tabular" style={{ fontSize: 17, fontWeight: 700, color: 'var(--ck-text)' }}>
                ₹{payAmt.toLocaleString('en-IN')}
              </span>
            </div>
          </div>
        );
      })()}

      {row.weightPending && row.feeOnlyExplanation && (
        <div
          style={{
            padding: '7px 10px',
            borderRadius: 8,
            border: '1px solid var(--ck-border-strong)',
            background: 'var(--ck-surface-2)',
            color: 'var(--ck-text-dim)',
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          {row.feeOnlyExplanation}
        </div>
      )}

      {/* 5. Services Line Items Breakdown */}
      <table className="ops-lines" style={{ margin: 0 }}>
        <tbody>
          {row.lines.map((l) => {
            const r = row.rider.find((x) => x.name === l.name);
            const edited = row.corrected && r && (Math.round(num(r.kg) * 100) !== Math.round(num(l.kg) * 100) || num(r.qty) !== num(l.qty));
            const lineRate = num(l.rate ?? r?.rate);
            const lineAmt = num(l.amount ?? r?.amount);
            const lineIsKg = isKgLine(l);
            return (
              <tr key={l.name}>
                <td>
                  <strong style={{ color: 'var(--ck-text)' }}><Highlight text={l.name} tokens={searchTokens} /></strong>
                  <span className="ops-muted"> · <Highlight text={groupLabel[l.group] || l.group} tokens={searchTokens} /></span>
                  {l.isExtra && (
                    <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', color: 'var(--ck-text-dim)' }}>
                      Extra
                    </span>
                  )}
                </td>
                <td className="ops-num tabular">
                  {lineIsKg && (
                    <span style={{ fontWeight: 600, color: num(l.kg) <= 0 ? 'var(--ck-warn)' : 'var(--ck-text)' }}>
                      {num(l.kg) > 0 ? fmtKg(l.kg) : 'Weight pending'} ·{' '}
                    </span>
                  )}
                  <span>{l.qty} pcs</span>
                  {lineRate > 0 && (
                    <span className="ops-muted"> · ₹{lineRate}/{lineIsKg ? 'kg' : 'pc'}</span>
                  )}
                  {lineAmt > 0 && (
                    <span style={{ fontWeight: 700, color: 'var(--ck-text)', marginLeft: 6 }}>₹{Math.round(lineAmt)}</span>
                  )}
                  {edited && (
                    <div className="ops-was">
                      rider: {lineIsKg && `${fmtKg(r.kg)} · `}{r.qty} pcs
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
          {(() => {
            const itemsSub = num(row.order?.breakdown?.perKg?.subtotal) + num(row.order?.breakdown?.perPiece?.subtotal) ||
              row.lines.reduce((s, l) => s + num(l.amount), 0);
            const delFee = Math.max(num(row.order?.deliveryFee), num(row.order?.deliveryCharge));
            const convFee = num(row.order?.convenienceFee);
            const wallet = num(row.payment?.walletUsed ?? row.order?.walletAmountUsed);
            const disc = num(row.order?.couponDiscount) + num(row.order?.promotionDiscount) + num(row.order?.passSteamIroningDiscount);
            const canonicalTotal = num(row.order?.totalCost ?? row.order?.breakdown?.total ?? row.payment?.amount ?? 0);
            if (!itemsSub && !delFee && !disc && !wallet) return null;
            return (
              <tr style={{ borderTop: '1px solid var(--ck-border)' }}>
                <td colSpan={2} style={{ paddingTop: 6, fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'flex-end' }}>
                    {itemsSub > 0 && <span>Items: <strong style={{ color: 'var(--ck-text)' }}>₹{Math.round(itemsSub)}</strong></span>}
                    <span>Delivery: <strong style={{ color: delFee <= 0 ? 'var(--ck-ok)' : 'var(--ck-text)' }}>{delFee <= 0 ? 'FREE' : `₹${Math.round(delFee)}`}</strong></span>
                    {convFee > 0 && <span>Convenience: <strong>₹{Math.round(convFee)}</strong></span>}
                    {disc > 0 && <span>Discount: <strong style={{ color: 'var(--ck-ok)' }}>-₹{Math.round(disc)}</strong></span>}
                    {wallet > 0 && <span>Wallet: <strong>-₹{Math.round(wallet)}</strong></span>}
                    <span>Total: <strong style={{ color: 'var(--ck-text)' }}>₹{Math.round(canonicalTotal)}</strong></span>
                  </div>
                </td>
              </tr>
            );
          })()}
        </tbody>
      </table>

      {/* 5b. Free service upgrades */}
      <UpgradeList row={row} onUpgrade={onUpgrade} />

      {/* 6. Payment Status, Payment ID and Edit Action */}
      <div className="ops-payment-wrap">
        <div className="ops-payment-info" style={{ flexWrap: 'wrap', gap: 6 }}>
          <span style={{ ...quietChipStyle, color: 'var(--ck-text)', borderColor: 'var(--ck-border-strong)' }}>
            <span className={`ck-dot ${payDotClass}`} />
            {payLabel}
          </span>
          {hasAndesPass && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-accent-2)', borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)' }} title="Andes Pass perks applied on this order">
              <span className="ck-dot ck-dot-blue" />
              Andes Pass
            </span>
          )}
          {isSubRow && !isPlanCovered && (
            <span style={{ ...quietChipStyle, color: 'var(--ck-violet)', borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)' }} title="Monthly subscription order">
              <span className="ck-dot ck-dot-violet" />
              Monthly Plan
            </span>
          )}
          {row.payment.paymentId && (
            <button
              type="button"
              onClick={copyPayId}
              className="chip"
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, padding: '2px 8px' }}
              title={`Click to copy Payment ID: ${row.payment.paymentId}`}
            >
              <span>Pay ID: <Highlight text={row.payment.paymentId} tokens={searchTokens} /></span>
              {copiedPayId ? <Check size={11} color="var(--ck-accent-2)" /> : <Copy size={11} style={{ opacity: 0.6 }} />}
            </button>
          )}
          {row.payment.walletUsed > 0 && (
            <span style={quietChipStyle} title="Amount deducted from customer wallet">
              <span className="ck-dot ck-dot-violet" /> Wallet: ₹{row.payment.walletUsed}
            </span>
          )}
          {row.payment.notes && <span className="ops-muted" title={row.payment.notes}>(<Highlight text={row.payment.notes} tokens={searchTokens} />)</span>}
          {Number(row.order?.cashback?.amount) > 0 && (
            <span style={quietChipStyle} title="5% wallet cashback credited to the customer on delivery">
              <span className="ck-dot ck-dot-ok" /> Cashback ₹{row.order.cashback.amount}
            </span>
          )}
        </div>
        <button
          type="button"
          className="ck-btn-secondary"
          style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 7 }}
          onClick={() => onEditPayment(row)}
          title="Edit payment status, method, or amount"
        >
          <Pencil size={11} />
          <span>Edit Payment</span>
        </button>
      </div>

      {/* 7. Footer Action Buttons */}
      <RowActions
        status={row.status}
        locked={row.locked}
        busy={busy}
        onVerify={() => run('verify')}
        onRestore={() => run('restore')}
        onEdit={() => onEdit(row)}
        onCancel={() => onCancel(row)}
      />

      <ReceiptStrip row={row} />
      <HistoryList history={row.verification?.history} orderId={row.id} />
      {priorityConfirmOpen && typeof document !== 'undefined' && createPortal(
        <div
          onClick={() => !priorityBusy && setPriorityConfirmOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 9700, background: 'var(--ck-backdrop)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <div onClick={(e) => e.stopPropagation()} className="ck-modal-card" style={{ maxWidth: 400 }}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', color: 'var(--ck-text)', fontWeight: 800, fontSize: 14.5 }}>
              {isPriorityOn ? 'Remove Priority Flag?' : 'Mark Order as Priority?'}
            </div>
            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', lineHeight: 1.45 }}>
                {isPriorityOn
                  ? `Remove the priority flag from Order ${orderNumber} (${row.customer})?`
                  : `Mark Order ${orderNumber} (${row.customer}) as priority? The customer and rider will be notified.`}
              </div>
              {priorityErr && <div className="form-error">{priorityErr}</div>}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={priorityBusy} onClick={() => setPriorityConfirmOpen(false)}>Cancel</button>
                <button type="button" className="ck-btn-primary" disabled={priorityBusy} onClick={confirmPriorityToggle}>
                  {priorityBusy ? 'Updating…' : isPriorityOn ? 'Remove Priority' : 'Mark Priority'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {pendingChannel && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9720 }}>
          <div className="ck-overlay" onClick={() => setPendingChannel(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              Change order channel?
            </div>
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                Change this order&apos;s channel to <strong style={{ color: 'var(--ck-text)' }}>{pendingChannel.label}</strong>?
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setPendingChannel(null)}>Cancel</button>
                <button
                  type="button"
                  className="ck-btn-primary"
                  onClick={async () => {
                    const { next } = pendingChannel;
                    setPendingChannel(null);
                    setBusy(true);
                    try {
                      await setOrderChannel(row.id, next, row.leadSource);
                    } catch (err) {
                      notify.error(err, { title: 'Could not change channel', action: 'B2CTab.OrderRow.channel' });
                    }
                    setBusy(false);
                  }}
                >
                  Change Channel
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
});

export default function B2CTab({ rows, allRows = rows, search = '', onClearSearch, focusId, range, initialFilter = 'all', stage = 'placed', onStageChange, onManageBags, onOpenOrderEditor, isAdmin = false, isDeveloper = false, isViewer = false, isCollectedView = false, isWalkInView = false }) {
  const { openCustomer, openOrderDetails } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const [filter, setFilter] = useState(initialFilter || 'all');
  const [leadFilter, setLeadFilter] = useState('all');
  const [riderFilter, setRiderFilter] = useState('all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [planFilter, setPlanFilter] = useState('all'); // 'all' | 'subscription' | 'pass'
  const [hideCancelled, setHideCancelled] = useState(true);
  const [groupByRider, setGroupByRider] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewMode, setViewMode] = useState('cards'); // 'cards' | 'table'
  const [expandedRowId, setExpandedRowId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const [upgrading, setUpgrading] = useState(null); // { row, upgrade|null }
  const [rescheduling, setRescheduling] = useState(null); // order row
  const [delaying, setDelaying] = useState(null); // order row
  const [assigning, setAssigning] = useState(null); // order row
  const [changingStatus, setChangingStatus] = useState(null); // order row
  const [editingDetails, setEditingDetails] = useState(null); // order row
  // The tab (Order placed / Picked up / Delivered) is chosen in the sidebar and passed in.
  // Cancelled orders live under the Cancelled chip, whichever tab is open.
  const setStage = (s) => onStageChange && onStageChange(s);
  const inStage = (r) => (filter === 'cancelled' || stage === 'all' ? true : stageOf(r) === stage);
  const [cancelling, setCancelling] = useState(null);
  const [togglingTest, setTogglingTest] = useState(null);
  const [lastEditedId, setLastEditedId] = useState(null);
  const [pricesCatalog, setPricesCatalog] = useState({});
  const [dbSearch, setDbSearch] = useState({ loading: false, query: '', orders: [], verifications: {}, error: '' });
  const dbSearchSeqRef = useRef(0);
  const deferredSearch = useDeferredValue(search);
  const searchTokens = useMemo(() => tokenizeQuery(deferredSearch), [deferredSearch]);
  const isSearching = searchTokens.length > 0;
  const trimmedSearch = deferredSearch.trim();
  const shouldAutoSearchDb = useMemo(() => {
    const clean = trimmedSearch.replace(/^#/, '');
    if (!clean) return false;
    return clean.length >= 2 || /^\d+$/.test(clean);
  }, [trimmedSearch]);

  useEffect(() => {
    if (!shouldAutoSearchDb) {
      dbSearchSeqRef.current += 1;
      setDbSearch((prev) => (prev.loading || prev.orders.length || prev.error || prev.query ? { loading: false, query: '', orders: [], verifications: {}, error: '' } : prev));
      return undefined;
    }
    const seq = ++dbSearchSeqRef.current;
    const timer = window.setTimeout(async () => {
      setDbSearch({ loading: true, query: trimmedSearch, orders: [], verifications: {}, error: '' });
      try {
        const { orders, verifications } = await searchOrdersInDatabase(trimmedSearch);
        if (seq !== dbSearchSeqRef.current) return;
        setDbSearch({
          loading: false,
          query: trimmedSearch,
          orders: Array.isArray(orders) ? orders : [],
          verifications: verifications || {},
          error: '',
        });
      } catch (err) {
        if (seq !== dbSearchSeqRef.current) return;
        setDbSearch({
          loading: false,
          query: trimmedSearch,
          orders: [],
          verifications: {},
          error: err?.message || 'Database lookup failed.',
        });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [shouldAutoSearchDb, trimmedSearch]);

  useEffect(() => {
    fetchPricesCatalog().then(setPricesCatalog).catch((err) => console.error('fetchPricesCatalog error:', err));
  }, []);

  const categoriesMap = useMemo(
    () => Object.fromEntries(Object.entries(pricesCatalog).map(([k, v]) => [k, v?.category || ''])),
    [pricesCatalog],
  );

  const dbSearchRows = useMemo(() => {
    if (!shouldAutoSearchDb || dbSearch.query !== trimmedSearch || !dbSearch.orders.length) return [];
    return dbSearch.orders
      .map((o) => ({
        ...buildB2cRow(o, dbSearch.verifications[o.id], categoriesMap),
        _fromFullDb: true,
      }))
      .filter((r) => {
        if (isCollectedView && !(r.collectedAmountInRange > 0 || r.payment?.isPaid)) return false;
        if (isWalkInView && !isWalkInOrder(r.order || r)) return false;
        return true;
      });
  }, [shouldAutoSearchDb, dbSearch.query, dbSearch.orders, dbSearch.verifications, trimmedSearch, categoriesMap, isCollectedView, isWalkInView]);

  const allSearchRows = useMemo(() => {
    if (!dbSearchRows.length) return allRows;
    const seen = new Set(allRows.map((r) => r.id));
    const extras = dbSearchRows.filter((r) => !seen.has(r.id));
    return extras.length ? [...allRows, ...extras] : allRows;
  }, [allRows, dbSearchRows]);

  const searchIndex = useMemo(
    () => buildB2cSearchIndex(allSearchRows, { fmtDay, groupLabel, leadLabels, stageOf, isSubscriptionRow }),
    [allSearchRows],
  );

  useEffect(() => {
    if (!focusId) return;
    setFilter('all');
    setLeadFilter('all');
    setRiderFilter('all');
    setAreaFilter('all');
    setCategoryFilter('all');
    setPlanFilter('all');
    const target = rows.find((r) => r.id === focusId);
    if (target) {
      if (stageOf(target) === 'cancelled') setHideCancelled(false);
      if (stage !== 'all') {
        const targetStage = stageOf(target) === 'cancelled' ? 'placed' : stageOf(target);
        if (stage !== targetStage) setStage(targetStage);
      }
    }
    requestAnimationFrame(() => document.getElementById(`b2c-${focusId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }, [focusId, rows.length]);

  useEffect(() => {
    setFilter(initialFilter || 'all');
  }, [stage, initialFilter]);

  const counts = useMemo(() => {
    const out = {};
    for (let i = 0; i < B2C_STATUS_FILTERS.length; i += 1) out[B2C_STATUS_FILTERS[i].id] = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (matchesFilter(r, 'cancelled', lastEditedId, { showCancelled: true })) {
        out.cancelled += 1;
      }
      if (stage !== 'all' && stageOf(r) !== stage && r.id !== lastEditedId) continue;
      if (isActivePriorityOrder(r)) out.priority += 1;
      for (let j = 0; j < B2C_STATUS_FILTERS.length; j += 1) {
        const fid = B2C_STATUS_FILTERS[j].id;
        if (fid === 'cancelled' || fid === 'priority') continue;
        if (matchesFilter(r, fid, lastEditedId, { showCancelled: false })) {
          out[fid] += 1;
        }
      }
    }
    return out;
  }, [rows, lastEditedId, stage]);

  const delayedCount = useMemo(() => rows.filter((r) => r.isDelayed && !matchesFilter(r, 'cancelled')).length, [rows]);

  const searchMatchedRows = useMemo(() => {
    if (!isSearching) return null;
    const scored = [];
    const matches = new Map();
    for (let i = 0; i < allSearchRows.length; i += 1) {
      const r = allSearchRows[i];
      const m = matchB2cRow(searchIndex.get(r.id), searchTokens);
      if (m) {
        matches.set(r.id, m);
        scored.push({ row: r, score: m.score, idx: i });
      } else if (r._fromFullDb && dbSearch.query === trimmedSearch) {
        const fallbackMatch = {
          score: 80,
          sectionLabel: 'Full database match',
          matches: [{ label: 'Found via', value: 'Full database' }],
        };
        matches.set(r.id, fallbackMatch);
        scored.push({ row: r, score: fallbackMatch.score, idx: i });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return { rows: scored.map((x) => x.row), matches };
  }, [isSearching, allSearchRows, searchIndex, searchTokens, dbSearch.query, trimmedSearch]);

  const leadCounts = useMemo(() => {
    const relevantRows = isSearching
      ? (searchMatchedRows?.rows || [])
      : rows.filter((r) => {
          if (!inStage(r) && r.id !== lastEditedId) return false;
          if (!matchesFilter(r, filter, lastEditedId)) return false;
          return true;
        });
    const c = { all: relevantRows.length };
    LEAD_SOURCE_TYPES.forEach((l) => { if (l.id !== 'all') c[l.id] = 0; });
    relevantRows.forEach((r) => {
      const src = r.leadSource || 'other';
      c[src] = (c[src] || 0) + 1;
    });
    return c;
  }, [isSearching, searchMatchedRows, rows, filter, stage, lastEditedId]);

  const riderFilterOptions = useMemo(() => {
    const names = new Set();
    (allRows || []).forEach((r) => {
      const n = String(r.pickupRider || r.riderName || '').trim();
      if (n && n !== 'Assigned Rider' && n !== 'Not assigned') names.add(n);
    });
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [allRows]);

  const isCancelledRow = (r) =>
    r.status === 'cancelled' || /cancel/i.test(String(r.orderStatus || r.order?.status || ''));

  const hasAssignedRider = (r) => {
    const leg = resolveActiveLegAndRider(r.order || r);
    if (leg.leg) return Boolean(leg.riderId);
    const rName = String(r.pickupRider || r.riderName || '').trim();
    return Boolean(rName && rName !== 'Not assigned');
  };

  const { list, matchMap, hiddenCancelledMatches } = useMemo(() => {
    const matchesAreaAndRider = (r, activeStatusFilter) => {
      const rName = String(r.pickupRider || r.riderName || '').trim();
      const hasRider = hasAssignedRider(r);
      if (riderFilter === 'unassigned') {
        if (hasRider) return false;
        // Never clutter "Unassigned Only" with cancelled or already-completed orders unless explicitly requested.
        if (activeStatusFilter !== 'cancelled' && isCancelledRow(r)) return false;
        if (activeStatusFilter !== 'completed' && activeStatusFilter !== 'delivered' && r.isDelivered) return false;
      }
      if (riderFilter !== 'all' && riderFilter !== 'unassigned' && rName !== riderFilter) return false;
      if (areaFilter !== 'all') {
        const canon = getOrderCanonicalArea(r.order);
        if (areaFilter === 'no_area') {
          if (canon) return false;
        } else if (normalizeAreaKey(canon) !== normalizeAreaKey(areaFilter)) {
          return false;
        }
      }
      return true;
    };

    if (isSearching && searchMatchedRows) {
      let cancelledHidden = 0;
      const filtered = searchMatchedRows.rows.filter((r) => {
        if (leadFilter !== 'all' && (r.leadSource || 'other') !== leadFilter) return false;
        if (hideCancelled && isCancelledRow(r)) {
          cancelledHidden += 1;
          return false;
        }
        return matchesAreaAndRider(r, 'all');
      });
      return { list: filtered, matchMap: searchMatchedRows.matches, hiddenCancelledMatches: cancelledHidden };
    }

    const matches = new Map();
    const out = rows.filter((r) => {
      if (!inStage(r) && r.id !== lastEditedId) return false;
      const isCancelledSelected = filter === 'cancelled';
      if (isCancelledSelected) {
        if (!matchesFilter(r, 'cancelled', lastEditedId, { showCancelled: true })) return false;
      } else {
        if (hideCancelled && isCancelledRow(r) && r.id !== lastEditedId) return false;
        if (!matchesFilter(r, filter, lastEditedId, { showCancelled: !hideCancelled })) return false;
      }
      if (categoryFilter !== 'all' && !(r.lines || []).some((l) => l.group === categoryFilter)) return false;
      if (planFilter === 'subscription' && !isSubscriptionRow(r)) return false;
      if (planFilter === 'pass' && !(r.order?.passApplied || r.order?.andesPassApplied || r.order?.passPlanId)) return false;
      if (leadFilter !== 'all' && (r.leadSource || 'other') !== leadFilter) return false;
      if (!matchesAreaAndRider(r, filter)) return false;

      return true;
    });
    return { list: out, matchMap: matches, hiddenCancelledMatches: 0 };
  }, [rows, isSearching, searchMatchedRows, filter, leadFilter, riderFilter, areaFilter, categoryFilter, planFilter, hideCancelled, lastEditedId, stage]);

  const activeExtraFilterCount = (
    (leadFilter !== 'all' ? 1 : 0)
    + (riderFilter !== 'all' ? 1 : 0)
    + (areaFilter !== 'all' ? 1 : 0)
    + (categoryFilter !== 'all' ? 1 : 0)
    + (planFilter !== 'all' ? 1 : 0)
    + (groupByRider ? 1 : 0)
    + (!hideCancelled ? 1 : 0)
  );

  const resetFilters = () => {
    setLeadFilter('all');
    setRiderFilter('all');
    setAreaFilter('all');
    setCategoryFilter('all');
    setPlanFilter('all');
    setGroupByRider(false);
    setHideCancelled(true);
  };

  const activeFilterPills = [
    leadFilter !== 'all' && { id: 'lead', label: `Channel: ${leadLabels[leadFilter] || leadFilter}`, onClear: () => setLeadFilter('all') },
    riderFilter !== 'all' && { id: 'rider', label: `Rider: ${riderFilter === 'unassigned' ? 'Unassigned' : riderFilter}`, onClear: () => setRiderFilter('all') },
    areaFilter !== 'all' && { id: 'area', label: `Area: ${areaFilter === 'no_area' ? 'Unknown' : areaFilter}`, onClear: () => setAreaFilter('all') },
    categoryFilter !== 'all' && { id: 'cat', label: { wash_fold: 'Wash & Fold', wash_iron: 'Wash & Iron', dry_clean: 'Dry Clean', iron: 'Iron Only', shoes: 'Shoes & Bags' }[categoryFilter] || categoryFilter, onClear: () => setCategoryFilter('all') },
    planFilter !== 'all' && { id: 'plan', label: planFilter === 'pass' ? 'Andes Pass' : 'Monthly Plan', onClear: () => setPlanFilter('all') },
    groupByRider && { id: 'grp', label: 'Grouped by Rider', onClear: () => setGroupByRider(false) },
    !hideCancelled && { id: 'canc', label: 'Cancelled Included', onClear: () => setHideCancelled(true) },
  ].filter(Boolean);

  const groupedByRider = useMemo(() => {
    if (!groupByRider) return [];
    const groups = new Map();
    for (const r of list) {
      const key = String(r.pickupRider || r.riderName || '').trim() || 'Unassigned';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    return [...groups.entries()].sort((a, b) => {
      if (a[0] === 'Unassigned') return 1;
      if (b[0] === 'Unassigned') return -1;
      return b[1].length - a[1].length || a[0].localeCompare(b[0]);
    });
  }, [groupByRider, list]);

  // Keep the open sheets on live rows (across loaded + auto-searched full-DB results).
  const modalRows = allSearchRows;
  const liveEditing = editing && modalRows.find((r) => r.id === editing.id);
  const liveEditingPayment = editingPayment && modalRows.find((r) => r.id === editingPayment.id);
  const listWin = useRenderWindow(list, {
    initialCount: 60,
    step: 60,
    resetKey: `${stage}|${filter}|${leadFilter}|${riderFilter}|${areaFilter}|${categoryFilter}|${planFilter}|${hideCancelled}|${deferredSearch}`,
  });

  return (
    <div>
      {isSearching && (
        <div className="b2c-search-banner" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {dbSearch.loading ? <Loader2 size={14} className="spin" style={{ color: 'var(--ck-accent)' }} /> : <Search size={14} style={{ color: 'var(--ck-accent)' }} />}
            <span>
              <strong>{list.length}</strong> {list.length === 1 ? 'match' : 'matches'} for{' '}
              <span className="b2c-search-query-pill">“{deferredSearch.trim()}”</span>{' '}
              {dbSearch.loading ? '· Searching full database…' : 'across full database'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {hiddenCancelledMatches > 0 && (
              <button
                type="button"
                className="chip"
                onClick={() => setHideCancelled(false)}
                style={{ background: 'var(--ck-accent-soft)', borderColor: 'var(--ck-accent-border)', color: 'var(--ck-accent-2)', fontWeight: 700 }}
              >
                + {hiddenCancelledMatches} cancelled hidden · Show
              </button>
            )}
            {onClearSearch && (
              <button type="button" className="btn-ghost" style={{ minHeight: 30, padding: '0 10px', fontSize: 12 }} onClick={onClearSearch}>
                Clear search
              </button>
            )}
          </div>
        </div>
      )}

      {dbSearch.error && <div className="form-error" style={{ marginBottom: 10 }}>{dbSearch.error}</div>}

      {SHOW_DELAYED_BANNER && delayedCount > 0 && (
        <div className="delayed-banner">
          <div>
            <div className="delayed-banner-title">
              <AlertTriangle size={18} />
              <span>{delayedCount} Active Order{delayedCount === 1 ? '' : 's'} Delayed</span>
            </div>
            <div className="delayed-banner-sub">
              These orders from earlier dates have not been delivered yet.
            </div>
          </div>
        </div>
      )}

      {/* Simplified Single-Row Toolbar: Status Bar + Filters (N) + Cards/Table Switcher */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!isSearching && (
            <div
              style={{
                flex: '1 1 320px',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                overflowX: 'auto',
                padding: 3,
                borderRadius: 11,
                background: 'var(--ck-surface)',
                border: '1px solid var(--ck-border)',
              }}
            >
              {(isCollectedView ? B2C_STATUS_FILTERS.filter((f) => f.id === 'all') : B2C_STATUS_FILTERS).map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 10px',
                      borderRadius: 8,
                      border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                      background: active ? 'var(--ck-surface-2)' : 'transparent',
                      color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    <span>{f.label}</span>
                    <span className="tabular" style={{ fontSize: 11, color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)', fontWeight: 600 }}>
                      {counts[f.id] ?? 0}
                    </span>
                  </button>
                );
              })}
              {['awaiting', 'bagdiff', 'picked_only', 'at_store', 'out_for_delivery'].includes(filter) && (
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 9px', borderRadius: 8,
                    border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)',
                    fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                  }}
                >
                  {{
                    awaiting: 'Awaiting clothes/bill',
                    bagdiff: 'Bag/weight mismatch',
                    picked_only: 'Picked Up (Transit)',
                    at_store: 'At Store',
                    out_for_delivery: 'Out for Delivery',
                  }[filter]} <X size={11} />
                </button>
              )}
            </div>
          )}

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: isSearching ? 0 : 'auto' }}>
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              className={filtersOpen || activeExtraFilterCount > 0 ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ height: 36, padding: '0 12px', fontSize: 12 }}
              aria-expanded={filtersOpen}
            >
              <SlidersHorizontal size={13} />
              <span>Filters</span>
              {activeExtraFilterCount > 0 && (
                <span className="tabular" style={{ minWidth: 17, height: 17, padding: '0 4px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.22)', color: '#ffffff' }}>
                  {activeExtraFilterCount}
                </span>
              )}
            </button>

            <div
              style={{
                display: 'inline-flex',
                padding: 2,
                borderRadius: 9,
                border: '1px solid var(--ck-border)',
                background: 'var(--ck-surface)',
              }}
            >
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                title="Cards view"
                style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, borderRadius: 7,
                  border: 'none', cursor: 'pointer',
                  background: viewMode === 'cards' ? 'var(--ck-surface-2)' : 'transparent',
                  color: viewMode === 'cards' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
                }}
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                title="Compact table view"
                style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, borderRadius: 7,
                  border: 'none', cursor: 'pointer',
                  background: viewMode === 'table' ? 'var(--ck-surface-2)' : 'transparent',
                  color: viewMode === 'table' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
                }}
              >
                <Table2 size={14} />
              </button>
            </div>
          </div>
        </div>

        {filtersOpen && (
          <div
            className="ck-surface"
            style={{
              padding: '12px 14px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 8,
              alignItems: 'end',
              background: 'var(--ck-surface-2)',
              borderColor: 'var(--ck-border-strong)',
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Channel</span>
              <select className="ck-input" value={leadFilter} onChange={(e) => setLeadFilter(e.target.value)} style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}>
                {LEAD_SOURCE_TYPES.map((l) => (
                  <option key={l.id} value={l.id}>{l.label} ({leadCounts[l.id] ?? 0})</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Rider</span>
              <select className="ck-input" value={riderFilter} onChange={(e) => setRiderFilter(e.target.value)} style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}>
                <option value="all">All Riders</option>
                <option value="unassigned">Unassigned Only</option>
                {riderFilterOptions.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Area</span>
              <select className="ck-input" value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)} style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}>
                <option value="all">All Areas (19)</option>
                <option value="no_area">Unknown Area</option>
                {ALL_AREA_NAMES.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Category</span>
              <select className="ck-input" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}>
                <option value="all">All Categories</option>
                <option value="wash_fold">Wash &amp; Fold</option>
                <option value="wash_iron">Wash &amp; Iron</option>
                <option value="dry_clean">Dry Clean</option>
                <option value="iron">Iron Only</option>
                <option value="shoes">Shoes &amp; Bags</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
              <span>Plan / Perks</span>
              <select className="ck-input" value={planFilter} onChange={(e) => setPlanFilter(e.target.value)} style={{ height: 34, padding: '0 9px', fontSize: 12, background: 'var(--ck-surface)' }}>
                <option value="all">All Orders</option>
                <option value="subscription">Monthly Plan (Sub)</option>
                <option value="pass">Andes Pass Applied</option>
              </select>
            </label>
            <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', paddingTop: 6, borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" onClick={() => setGroupByRider((v) => !v)} className={groupByRider ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ height: 32, padding: '0 11px', fontSize: 12 }}>
                <Bike size={13} /> {groupByRider ? 'Grouped by Rider' : 'Group by Rider'}
              </button>
              <button type="button" onClick={() => setHideCancelled((v) => !v)} className={hideCancelled ? 'ck-btn-secondary' : 'ck-btn-primary'} style={{ height: 32, padding: '0 11px', fontSize: 12 }}>
                {hideCancelled ? 'Cancelled: Hidden' : 'Cancelled: Shown'}
              </button>
              {activeExtraFilterCount > 0 && (
                <button type="button" className="ck-btn-ghost" onClick={resetFilters} style={{ height: 32, padding: '0 10px', fontSize: 12, marginLeft: 'auto' }}>
                  <X size={13} /> Reset all
                </button>
              )}
            </div>
          </div>
        )}

        {activeFilterPills.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {activeFilterPills.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={p.onClear}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999,
                  border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)',
                  fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
                }}
              >
                <span>{p.label}</span>
                <X size={11} />
              </button>
            ))}
            {activeFilterPills.length > 1 && (
              <button type="button" className="ck-btn-ghost" onClick={resetFilters} style={{ fontSize: 11.5, padding: '3px 8px' }}>
                Clear all
              </button>
            )}
          </div>
        )}
      </div>

      {allSearchRows.length === 0 && !dbSearch.loading ? (
        <EmptyState
          title={isWalkInView ? 'No walk-in orders for these dates' : isCollectedView ? 'No delivered orders for these dates' : 'No orders for these dates'}
          sub={isWalkInView ? 'Counter walk-in orders for the selected dates show here.' : 'Orders show here by their pickup or delivery date.'}
        />
      ) : dbSearch.loading && list.length === 0 ? (
        <div className="loading-state"><Loader2 size={20} className="spin" /><span>Searching full database for “{trimmedSearch}”…</span></div>
      ) : list.length === 0 ? (
        <div style={{ textAlign: 'center' }}>
          <EmptyState
            title={
              isSearching
                ? `No orders matched “${deferredSearch.trim()}”`
                : filter === 'todo'
                ? 'All orders verified 🎉'
                : filter === 'delayed'
                ? 'No delayed orders 🎉'
                : filter === 'cancelled'
                ? 'No cancelled orders'
                : 'No matches'
            }
            sub={
              isSearching
                ? 'Searched across all loaded dates and the full database. Try clearing filters or another keyword.'
                : filter === 'cancelled'
                ? 'No cancelled orders for these dates.'
                : 'Try another filter or search.'
            }
          />
          {!isSearching && filter === 'todo' && counts.all > 0 && (
            <button
              type="button"
              className="btn-ghost"
              style={{ margin: '12px auto 0' }}
              onClick={() => setFilter('all')}
            >
              View all {counts.all} orders
            </button>
          )}
        </div>
      ) : viewMode === 'table' ? (
        <div className="ck-table-wrap">
          <table className="ck-table ck-table-compact" style={{ minWidth: 820, width: '100%' }}>
            <thead>
              <tr>
                <th>Order #</th>
                <th>Customer &amp; Area</th>
                <th style={{ textAlign: 'right' }}>Weight / Pcs</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>Payment</th>
                <th>Status</th>
                <th>Rider</th>
                <th className="ck-sticky-actions-th" style={{ textAlign: 'right', minWidth: 118 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {listWin.visible.map((r) => {
                const orderNum = r.globalOrderNumber ? `#${r.globalOrderNumber}` : `#${r.id.slice(-6).toUpperCase()}`;
                const area = getOrderCanonicalArea(r.order);
                const isSub = isSubscriptionRow(r);
                const amt = Math.round(Number(r.payment?.amount || 0));
                const hasPass = Boolean(r.order?.andesPassApplied || r.order?.passApplied || r.order?.passPlanId);
                const isCanc = r.status === 'cancelled' || isCancelledOrder(r.order || {});
                const prioMeta = getPriorityMeta(r);
                const pTone = isCanc ? 'danger' : (isSub && amt <= 0) || amt <= 0 ? 'violet' : r.payment?.status === 'paid' ? 'ok' : r.payment?.status === 'failed' ? 'danger' : 'warn';
                const pLbl = isCanc
                  ? 'Cancelled'
                  : isSub && amt <= 0
                    ? 'Plan Covered'
                    : amt <= 0
                      ? '₹0'
                      : r.payment?.status === 'paid'
                        ? `${r.payment.methodLabel || 'UPI'} Paid`
                        : r.payment?.status === 'failed'
                          ? 'Failed'
                          : `UPI Due ₹${amt.toLocaleString('en-IN')}`;
                const riderDisp = resolveOrderRiderDisplay(r.order);
                const expanded = expandedRowId === r.id;
                return (
                  <React.Fragment key={r.id}>
                    <tr onClick={() => openOrderDetails(r)} style={{ cursor: 'pointer' }}>
                      <td className="tabular" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                          <span>{orderNum}</span>
                          {prioMeta.active && <StatusPill tone="warn" size="xs" label={prioMeta.label} />}
                          {isTestOrderLike(r) && <StatusPill tone="warn" size="xs" label="Test" />}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>{r.customer || '—'}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{[area, r.phone ? maskPhone(r.phone, showRawPhone) : ''].filter(Boolean).join(' · ') || '—'}</div>
                      </td>
                      <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {r.kg > 0 ? fmtKg(r.kg) : (r.weightPending ? 'Pending' : '—')} · {formatPieces(r.clothes || 0)}
                      </td>
                      <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {r.weightPending ? 'Pending' : `₹${amt.toLocaleString('en-IN')}`}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                          <StatusPill tone={pTone} size="xs" label={pLbl} />
                          {hasPass && <StatusPill tone="blue" size="xs" label="Andes Pass" />}
                          {isSub && amt > 0 && <StatusPill tone="violet" size="xs" label="Plan" />}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <StatusPill status={r.orderStatus || r.status} label={formatStatusLabel(r.orderStatus || r.status)} size="xs" />
                      </td>
                      <td style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{riderDisp.label || riderDisp.name || 'Unassigned'}</td>
                      <td className="ck-sticky-actions-td" style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', gap: 5 }}>
                          <button type="button" className="ck-btn-secondary" style={{ padding: '4px 9px', fontSize: 11.5 }} onClick={() => openOrderDetails(r)}>Details</button>
                          {!isViewer && onOpenOrderEditor && (
                            <button type="button" className="ck-btn-ghost" style={{ padding: '4px 8px', fontSize: 11.5 }} onClick={() => onOpenOrderEditor(r.id)}>Edit</button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={8} style={{ padding: 10, background: 'var(--ck-canvas)' }}>
                          <OrderRow
                            row={r}
                            showRawPhone={showRawPhone}
                            highlight={r.id === focusId}
                            isJustEdited={r.id === lastEditedId}
                            searchMatch={isSearching ? matchMap.get(r.id) : null}
                            searchTokens={isSearching ? searchTokens : null}
                            onOpenCustomer={openCustomer}
                            onEdit={setEditing}
                            onCancel={setCancelling}
                            onEditPayment={setEditingPayment}
                            onUpgrade={(row, upgrade) => setUpgrading({ id: row.id, upgrade })}
                            onReschedule={setRescheduling}
                            onDelay={setDelaying}
                            onAssign={setAssigning}
                            onEditDetails={setEditingDetails}
                            onChangeStatus={setChangingStatus}
                            onToggleTestOrder={isViewer ? undefined : setTogglingTest}
                            onManageBags={onManageBags}
                            onOpenOrderEditor={onOpenOrderEditor}
                          />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : groupByRider ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {groupedByRider.map(([riderName, groupRows]) => (
            <div key={riderName} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '9px 14px',
                  borderRadius: 12,
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border-strong)',
                  color: 'var(--ck-text)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 13 }}>
                  <Bike size={14} color="var(--ck-accent-2)" /> {riderName}
                </span>
                <span style={{ borderRadius: 999, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', padding: '2px 9px', fontSize: 11, fontWeight: 800 }}>
                  {groupRows.length} order{groupRows.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="ops-cards">
                {groupRows.map((r) => (
                  <OrderRow
                    key={r.id}
                    row={r}
                    showRawPhone={showRawPhone}
                    isViewer={isViewer}
                    highlight={r.id === focusId}
                    isJustEdited={r.id === lastEditedId}
                    searchMatch={isSearching ? matchMap.get(r.id) : null}
                    searchTokens={isSearching ? searchTokens : null}
                    onOpenCustomer={openCustomer}
                    onOpenDetails={(row) => openOrderDetails(row)}
                    onEdit={isViewer ? undefined : setEditing}
                    onCancel={isViewer ? undefined : setCancelling}
                    onEditPayment={isViewer ? undefined : setEditingPayment}
                    onUpgrade={isViewer ? undefined : (row, upgrade) => setUpgrading({ id: row.id, upgrade })}
                    onReschedule={isViewer ? undefined : setRescheduling}
                    onDelay={isViewer ? undefined : setDelaying}
                    onAssign={isViewer ? undefined : setAssigning}
                    onEditDetails={isViewer ? undefined : setEditingDetails}
                    onChangeStatus={isViewer ? undefined : setChangingStatus}
                    onToggleTestOrder={isViewer ? undefined : setTogglingTest}
                    onManageBags={onManageBags}
                    onOpenOrderEditor={onOpenOrderEditor}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="ops-cards">
          {listWin.visible.map((r) => (
            <OrderRow
              key={r.id}
              row={r}
              showRawPhone={showRawPhone}
              isViewer={isViewer}
              highlight={r.id === focusId}
              isJustEdited={r.id === lastEditedId}
              searchMatch={isSearching ? matchMap.get(r.id) : null}
              searchTokens={isSearching ? searchTokens : null}
              onOpenCustomer={openCustomer}
              onOpenDetails={(row) => openOrderDetails(row)}
              onEdit={isViewer ? undefined : setEditing}
              onCancel={isViewer ? undefined : setCancelling}
              onEditPayment={isViewer ? undefined : setEditingPayment}
              onUpgrade={isViewer ? undefined : (row, upgrade) => setUpgrading({ id: row.id, upgrade })}
              onReschedule={isViewer ? undefined : setRescheduling}
              onDelay={isViewer ? undefined : setDelaying}
              onAssign={isViewer ? undefined : setAssigning}
              onEditDetails={isViewer ? undefined : setEditingDetails}
              onChangeStatus={isViewer ? undefined : setChangingStatus}
              onToggleTestOrder={isViewer ? undefined : setTogglingTest}
              onManageBags={onManageBags}
              onOpenOrderEditor={onOpenOrderEditor}
            />
          ))}
        </div>
      )}

      {!groupByRider && listWin.hasMore && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '14px 0 4px' }}>
          <div ref={listWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
          <button
            type="button"
            className="ck-btn-secondary"
            onClick={listWin.showMore}
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            Show more ({listWin.visible.length} of {listWin.total})
          </button>
        </div>
      )}

      {liveEditing && (
        <EditSheet
          row={liveEditing}
          pricesCatalog={pricesCatalog}
          onSaved={(id) => setLastEditedId(id)}
          onClose={() => setEditing(null)}
        />
      )}
      {upgrading && modalRows.find((r) => r.id === upgrading.id) && (
        <UpgradeSheet
          row={modalRows.find((r) => r.id === upgrading.id)}
          editing={upgrading.upgrade}
          pricesCatalog={pricesCatalog}
          onClose={() => setUpgrading(null)}
        />
      )}
      {liveEditingPayment && <EditPaymentSheet row={liveEditingPayment} onClose={() => setEditingPayment(null)} />}
      {rescheduling && modalRows.find((r) => r.id === rescheduling.id) && (
        <RescheduleSheet row={modalRows.find((r) => r.id === rescheduling.id)} onClose={() => setRescheduling(null)} />
      )}
      {changingStatus && modalRows.find((r) => r.id === changingStatus.id) && (
        <StatusSheet row={modalRows.find((r) => r.id === changingStatus.id)} onClose={() => setChangingStatus(null)} />
      )}
      {assigning && modalRows.find((r) => r.id === assigning.id) && (
        <AssignRiderSheet row={modalRows.find((r) => r.id === assigning.id)} onClose={() => setAssigning(null)} />
      )}
      {editingDetails && modalRows.find((r) => r.id === editingDetails.id) && (
        <EditDetailsSheet row={modalRows.find((r) => r.id === editingDetails.id)} onClose={() => setEditingDetails(null)} />
      )}
      {delaying && modalRows.find((r) => r.id === delaying.id) && (
        <DelaySheet row={modalRows.find((r) => r.id === delaying.id)} onClose={() => setDelaying(null)} />
      )}
      {togglingTest && modalRows.find((r) => r.id === togglingTest.id) && (
        <TestOrderConfirmSheet row={modalRows.find((r) => r.id === togglingTest.id)} onClose={() => setTogglingTest(null)} />
      )}
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails', { isAdmin, isDeveloper })}
        />
      )}
    </div>
  );
}
