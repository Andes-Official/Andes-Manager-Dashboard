import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Loader2, CheckCircle2, X, Plus, Trash2, Zap, FlaskConical, ArrowUpCircle, Pencil,
} from 'lucide-react';
import {
  saveB2cVerification, updateB2cPayment, setOrderTestFlag, upgradeB2cOrder, canUpgradeOrder,
  setB2cPriority, rescheduleB2cOrder, rescheduleLegFor, setB2cDelay, saveStoreReceipt,
  updateOrderServicesAndItems, assignRiderToOrder, unassignRiderFromOrder, editOrderDetails,
  fetchActiveRiders, fetchOpenRiderOrderCounts, subscribeStoreConfig,
  changeOrderStatus, MANUAL_STATUSES,
} from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { formatStatusLabel } from '../ui';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  resolveOrderRiderDisplay, SERVICE_GROUPS, getPriorityMeta,
  calculateB2cPrice, formatRescheduleCurrentSlot, num, diffLines,
  groupOf, isTestOrderLike,
} from '../../lib/orders';
import { CANONICAL_SLOT_24H } from '../../lib/timeFormat';
import { directActivatedMatch, extractOrderCoordinates, normalizeAreaKey, resolveActivatedArea } from '../../lib/puneAreas';
import { formatActionableError } from '../../lib/errorGuidance';
import {
  DELIVERY_PAYMENT_OUTCOMES,
  STILL_DUE_REASON_PRESETS,
  computeManualDeliveryPaymentPatch,
  getManualDeliveryDueState,
  validateManualDeliveryPaymentChoice,
} from '../../lib/manualDeliveryPayment';
import { serverTimestamp } from 'firebase/firestore';
import { auth } from '../../firebase';
import { fmtInrPlain, getOrderPartialMeta, previewEditedTotalDue } from '../../lib/partialDelivery';
import { analyzeOrderManualEditConsequences } from '../../lib/manualEditConsequences';
import ManualEditConfirmModal from './ManualEditConfirmModal';
import { fmtKg, Sheet } from './shared';

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));

export function getOrderCanonicalArea(order) {
  if (!order) return '';
  const addr = String(
    order?.location?.userEnteredAddress ||
    order?.location?.address ||
    (typeof order?.deliveryAddress === 'string' ? order.deliveryAddress : order?.deliveryAddress?.address || order?.deliveryAddress?.addressLine) ||
    order?.address ||
    order?.formattedAddress ||
    order?.pickupAddress ||
    order?.customerAddress ||
    ''
  ).trim();
  const coords = extractOrderCoordinates(order, null);
  return (
    resolveActivatedArea({
      areaKey: order?.areaKey || order?.area || '',
      text: addr,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    }) || String(order?.area || '').trim()
  );
}

export function getOrderFullAddr(row) {
  const o = row?.order || {};
  return String(
    row?.address ||
    o?.location?.userEnteredAddress ||
    o?.location?.address ||
    (typeof o?.deliveryAddress === 'string' ? o.deliveryAddress : o?.deliveryAddress?.address || o?.deliveryAddress?.addressLine) ||
    o?.address ||
    o?.formattedAddress ||
    o?.pickupAddress ||
    o?.customerAddress ||
    ''
  ).trim();
}

export function canonicalAreasList(rawList) {
  const out = [];
  const seen = new Set();
  for (const a of rawList || []) {
    const c = directActivatedMatch(a);
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

export function EditPaymentSheet({ row, onClose }) {
  const normalizeEditMethod = (rawVal) => {
    const raw = String(rawVal || '').toLowerCase().trim();
    if (!raw || ['pending', 'unpaid', 'none', 'cash', 'cod'].includes(raw)) return 'upi';
    if (raw.includes('wallet')) return 'wallet';
    if (
      !raw.includes('on delivery')
      && (raw.includes('online') || raw.includes('zoho') || raw.includes('card') || raw.includes('netbanking') || raw.includes('prepaid'))
    ) {
      return 'online';
    }
    return 'upi';
  };
  const pMeta = useMemo(() => getOrderPartialMeta(row.order, { verification: row.verification }), [row.order, row.verification]);
  const [status, setStatus] = useState(row.payment?.status === 'paid' && !pMeta.hasExplicitSplitDue ? 'paid' : 'unpaid');
  const [method, setMethod] = useState(() => normalizeEditMethod(row.payment?.method));
  const [amount, setAmount] = useState(row.payment?.amount ?? 0);
  const [notes, setNotes] = useState(row.payment?.notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingPayImpact, setPendingPayImpact] = useState(null);
  const editPreview = useMemo(() => previewEditedTotalDue(row.order, Number(amount), row.verification), [row.order, amount, row.verification]);

  const executeSettleRemaining = async () => {
    setSaving(true);
    setError('');
    try {
      await updateB2cPayment(row.id, {
        status: 'paid',
        method,
        settleDueOnly: true,
        notes: String(notes || '').trim() || `Settled remaining ₹${fmtInrPlain(pMeta.amountDue)} (${method})`,
      });
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Settle remaining balance'));
      setSaving(false);
    }
  };

  const handleSettleRemaining = () => {
    const impact = analyzeOrderManualEditConsequences({
      beforeOrder: row.order || {},
      draft: {
        settleDueOnly: true,
        dueAmount: pMeta.amountDue,
        paymentMethod: method,
        paymentStatus: 'paid',
      },
      context: 'payment',
    });
    setPendingPayImpact({ action: 'settle', impact });
  };

  const executePaymentSubmit = async () => {
    const numericAmt = Number(amount);
    setSaving(true);
    setError('');
    try {
      const settleOnly = status === 'paid' && pMeta.hasExplicitSplitDue && Math.abs(numericAmt - Number(row.payment?.amount ?? 0)) < 0.01;
      await updateB2cPayment(row.id, {
        status,
        method,
        amount: settleOnly ? undefined : numericAmt,
        settleDueOnly: settleOnly,
        notes: String(notes || '').trim(),
      });
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Update payment'));
      setSaving(false);
    }
  };

  const submit = (e) => {
    e.preventDefault();
    const numericAmt = Number(amount);
    if (!Number.isFinite(numericAmt) || numericAmt < 0) {
      setError('Enter a valid non-negative amount.');
      return;
    }
    const settleOnly = status === 'paid' && pMeta.hasExplicitSplitDue && Math.abs(numericAmt - Number(row.payment?.amount ?? 0)) < 0.01;
    const impact = analyzeOrderManualEditConsequences({
      beforeOrder: row.order || {},
      draft: {
        paymentStatus: status,
        paymentMethod: method,
        ...(settleOnly
          ? { settleDueOnly: true, dueAmount: pMeta.amountDue }
          : {
              totalCost: numericAmt,
              manualAmountOverride: Math.abs(numericAmt - Number(row.payment?.amount ?? 0)) >= 0.01 ? true : undefined,
            }),
      },
      context: 'payment',
    });
    if (impact.hasChanges) {
      setPendingPayImpact({ action: 'submit', impact });
      return;
    }
    executePaymentSubmit();
  };

  const METHODS = [
    { id: 'upi', label: 'UPI', hint: 'QR / GPay / PhonePe' },
    { id: 'online', label: 'Online', hint: 'App / Website' },
    { id: 'wallet', label: 'Wallet', hint: 'Andes Wallet' },
  ];

  return (
    <Sheet title={`Edit Payment — ${row.customer}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div style={{ marginBottom: 14 }}>
          <div className="ops-muted">Order ID: #{row.id.slice(-6).toUpperCase()} · Current Status: {formatStatusLabel(row.orderStatus || 'pending')}</div>
          {pMeta.hasExplicitSplitDue && (
            <div
              style={{
                marginTop: 8,
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid var(--ck-warn-border)',
                background: 'var(--ck-warn-soft)',
                color: 'var(--ck-warn)',
                fontSize: 12.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div>
                <strong>Part paid:</strong> {pMeta.moneySplitLabel}
                <div style={{ fontSize: 11.5, marginTop: 2, opacity: 0.9 }}>
                  Use &quot;Mark remaining paid&quot; to record only ₹{fmtInrPlain(pMeta.amountDue)} without changing the order total.
                </div>
              </div>
              <button
                type="button"
                className="ck-btn-primary"
                disabled={saving}
                onClick={handleSettleRemaining}
                style={{ alignSelf: 'flex-start', padding: '6px 12px', fontSize: 12 }}
              >
                {saving ? <Loader2 size={13} className="spin" /> : <CheckCircle2 size={13} />} Mark remaining ₹{fmtInrPlain(pMeta.amountDue)} paid
              </button>
            </div>
          )}
        </div>

        <div className="form-row">
          <label className="form-label">Payment Status</label>
          <div className="toggle-seg" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
            <button
              type="button"
              className={status === 'paid' ? 'on-yes' : ''}
              onClick={() => setStatus('paid')}
            >
              <CheckCircle2 size={15} /> Paid
            </button>
            <button
              type="button"
              className={status === 'unpaid' ? 'on-no' : ''}
              onClick={() => setStatus('unpaid')}
            >
              <X size={15} /> Unpaid / Pending
            </button>
          </div>
        </div>

        <div className="form-row">
          <label className="form-label">Payment Method</label>
          <div
            role="radiogroup"
            aria-label="Payment method"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}
          >
            {METHODS.map((m) => {
              const active = method === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setMethod(m.id)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 2,
                    padding: '10px 8px',
                    borderRadius: 10,
                    cursor: 'pointer',
                    border: `1.5px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                    background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                    color: active ? 'var(--ck-accent-2)' : 'var(--ck-text)',
                    transition: 'background-color 120ms ease, border-color 120ms ease, color 120ms ease',
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>{m.label}</span>
                  <span style={{ fontSize: 10.5, opacity: 0.72, whiteSpace: 'nowrap' }}>{m.hint}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="form-row">
          <label className="form-label">Total Amount (₹)</label>
          <input
            className="form-input"
            type="number"
            step="0.01"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
          />
          {editPreview.hasPartialPayment && Math.abs(editPreview.newTotal - pMeta.total) >= 0.01 && (
            <div
              style={{
                marginTop: 6,
                padding: '8px 10px',
                borderRadius: 8,
                fontSize: 11.5,
                fontWeight: 600,
                background: editPreview.needsRefund ? 'var(--ck-danger-soft)' : 'var(--ck-warn-soft)',
                border: `1px solid ${editPreview.needsRefund ? 'var(--ck-danger-border)' : 'var(--ck-warn-border)'}`,
                color: editPreview.needsRefund ? 'var(--ck-danger)' : 'var(--ck-warn)',
              }}
            >
              Already paid ₹{fmtInrPlain(editPreview.alreadyPaid)} ·{' '}
              {editPreview.needsRefund
                ? `Overpaid by ₹${fmtInrPlain(editPreview.overpaidBy)} (manual refund required)`
                : `New due will be ₹${fmtInrPlain(editPreview.newDue)}`}
            </div>
          )}
        </div>

        <div className="form-row">
          <label className="form-label">Notes (optional)</label>
          <input
            className="form-input"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Paid cash at store counter / Verified via GPay"
          />
        </div>

        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Save Payment Details
        </button>
      </form>
      <ManualEditConfirmModal
        open={Boolean(pendingPayImpact?.impact)}
        impact={pendingPayImpact?.impact}
        saving={saving}
        onCancel={() => setPendingPayImpact(null)}
        onConfirm={() => {
          const action = pendingPayImpact?.action;
          setPendingPayImpact(null);
          if (action === 'settle') executeSettleRemaining();
          else executePaymentSubmit();
        }}
      />
    </Sheet>
  );
}

const toIsoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Reschedule an order's pickup (before pickup) or delivery (after pickup). */
/** Assign or reassign the order to any active rider (with area match, daily cap, and styled bluish confirm). */
export function AssignRiderSheet({ row, onClose }) {
  const [riders, setRiders] = useState(null);
  const [openCounts, setOpenCounts] = useState({});
  const [cap, setCap] = useState(20);
  const [riderId, setRiderId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const activeLegRider = resolveOrderRiderDisplay(row.order);
  const currentId = activeLegRider.phase === 'delivery'
    ? (row.order?.deliveryRiderId || row.order?.riderId || '')
    : (row.order?.pickupRiderId || row.order?.riderId || '');
  const orderArea = useMemo(() => getOrderCanonicalArea(row.order), [row.order]);
  const orderNum = row.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${row.id.slice(-6).toUpperCase()}`;
  const assignPartialMeta = useMemo(() => getOrderPartialMeta(row.order, { verification: row.verification }), [row.order, row.verification]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetchActiveRiders().catch(() => []),
      fetchOpenRiderOrderCounts().catch(() => ({})),
    ]).then(([rList, countsMap]) => {
      if (!alive) return;
      setRiders(rList || []);
      setOpenCounts(countsMap || {});
    });
    const unsubCfg = subscribeStoreConfig(
      (cfg) => { if (alive) setCap(cfg?.riderDailyOrderCap || 20); },
      () => {},
    );
    return () => {
      alive = false;
      unsubCfg();
    };
  }, []);

  const enrichedRiders = useMemo(() => {
    return (riders || [])
      .map((r) => {
        const areas = canonicalAreasList(r.assignedAreas);
        const areaMatch = Boolean(
          orderArea && areas.some((a) => normalizeAreaKey(a) === normalizeAreaKey(orderArea)),
        );
        const load = Math.max(Number(openCounts[r.id] || 0), Number(r.activeCount) || 0);
        const isFull = load >= cap;
        const isCurrent = r.id === currentId;
        return { ...r, areas, areaMatch, load, isFull, isCurrent };
      })
      .sort((a, b) => {
        if (a.areaMatch !== b.areaMatch) return a.areaMatch ? -1 : 1;
        if (a.onDuty !== b.onDuty) return a.onDuty ? -1 : 1;
        if (a.isFull !== b.isFull) return a.isFull ? 1 : -1;
        return a.load - b.load || a.name.localeCompare(b.name);
      });
  }, [riders, openCounts, cap, currentId, orderArea]);

  const selectedRider = enrichedRiders.find((r) => r.id === riderId) || null;

  const requestSave = () => {
    if (!selectedRider) { setError('Pick a rider.'); return; }
    if (selectedRider.isFull) {
      setError(`${selectedRider.name} is already at the daily cap (${selectedRider.load}/${cap}). Pick another rider.`);
      return;
    }
    setError('');
    setConfirmOpen(true);
  };

  const executeAssign = async () => {
    if (!selectedRider) return;
    setSaving(true);
    setError('');
    try {
      await assignRiderToOrder(row.id, selectedRider.id, selectedRider.name, 'cartdetails');
      setConfirmOpen(false);
      onClose();
    } catch (err) {
      console.error(err);
      setConfirmOpen(false);
      setError(formatActionableError(err, 'Assign rider'));
      setSaving(false);
    }
  };

  return (
    <Sheet title={`${currentId ? 'Reassign' : 'Assign'} rider — ${row.customer}`} onClose={onClose}>
      <div style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div className="ops-muted">
          Order {orderNum} · Status: {assignPartialMeta.isPartReady ? assignPartialMeta.partReadyLabel : (row.orderStatus || '—')} · Cap: <strong>{cap}/rider</strong>
        </div>
        {assignPartialMeta.restAssignBanner && (
          <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', fontSize: 12, fontWeight: 700 }}>
            {assignPartialMeta.restAssignBanner}
          </div>
        )}
        {!assignPartialMeta.hadPartialDeliveries && assignPartialMeta.isPartReady && (
          <div style={{ padding: '8px 10px', borderRadius: 9, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 700 }}>
            Part delivery · {assignPartialMeta.partReadyLabel}
          </div>
        )}
        <div className="ops-muted" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>
            Now with:{' '}
            <strong>
              {activeLegRider.phase === 'delivery'
                ? (activeLegRider.name || 'Not assigned')
                : (activeLegRider.name || (typeof row.pickupRider === 'string' ? row.pickupRider : typeof row.riderName === 'string' ? row.riderName : 'Not assigned'))}
            </strong>
          </span>
          {orderArea && (
            <span style={{ borderRadius: 6, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', padding: '1px 7px', fontSize: 11, fontWeight: 800 }}>
              Area: {orderArea}
            </span>
          )}
        </div>
      </div>

      <div className="form-row">
        <label className="form-label">Select Rider (Area Matches Shown First)</label>
        {riders === null ? (
          <div className="ops-muted"><Loader2 size={14} className="spin" /> Loading riders…</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 280, overflowY: 'auto', paddingRight: 2 }}>
            {enrichedRiders.map((r) => {
              const disabled = r.isCurrent || r.isFull;
              const selected = riderId === r.id;
              const rType = String(r.riderType || 'b2c').toLowerCase();
              return (
                <button
                  key={r.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => { setRiderId(r.id); setError(''); }}
                  style={{
                    textAlign: 'left',
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 11,
                    border: selected ? '1.5px solid var(--ck-accent)' : r.isFull ? '1px solid var(--ck-danger-border)' : r.areaMatch ? '1px solid var(--ck-accent-border)' : '1px solid var(--ck-border-strong)',
                    background: selected ? 'var(--ck-accent-soft)' : r.isFull ? 'var(--ck-danger-soft)' : 'var(--ck-surface-2)',
                    opacity: disabled ? 0.65 : 1,
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13, color: 'var(--ck-text)' }}>{r.name}</strong>
                      <span style={{ borderRadius: 999, padding: '1px 7px', fontSize: 10, fontWeight: 800, background: r.onDuty ? 'var(--ck-accent-soft)' : 'var(--ck-surface)', border: `1px solid ${r.onDuty ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`, color: r.onDuty ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }}>
                        {r.onDuty ? 'On Duty' : 'Off Duty'}
                      </span>
                      {(rType === 'b2b' || rType === 'both') && (
                        <span style={{ borderRadius: 6, padding: '1px 6px', fontSize: 9.5, fontWeight: 800, background: 'var(--ck-violet-soft)', border: '1px solid var(--ck-violet-border)', color: 'var(--ck-violet)', textTransform: 'uppercase' }}>
                          {rType === 'both' ? 'B2C+B2B' : 'B2B'}
                        </span>
                      )}
                      {r.areaMatch && (
                        <span style={{ borderRadius: 6, padding: '1px 6px', fontSize: 10, fontWeight: 900, background: 'var(--ck-accent)', color: '#ffffff' }}>
                          AREA MATCH
                        </span>
                      )}
                      {r.isCurrent && (
                        <span style={{ borderRadius: 6, padding: '1px 6px', fontSize: 10, fontWeight: 800, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', color: 'var(--ck-text-dim)' }}>
                          Current
                        </span>
                      )}
                    </div>
                    <span className="tabular" style={{ borderRadius: 7, padding: '2px 8px', fontSize: 10.5, fontWeight: 900, background: r.isFull ? 'var(--ck-danger-solid)' : r.load >= cap * 0.8 ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', border: r.isFull ? '1px solid transparent' : `1px solid ${r.load >= cap * 0.8 ? 'var(--ck-warn-border)' : 'var(--ck-accent-border)'}`, color: r.isFull ? '#ffffff' : r.load >= cap * 0.8 ? 'var(--ck-warn)' : 'var(--ck-accent-2)' }}>
                      {r.load} / {cap} today{r.isFull ? ' · FULL' : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {r.areas.length > 0 ? (
                      r.areas.map((a) => (
                        <span key={a} style={{ borderRadius: 5, padding: '1px 6px', fontSize: 10, fontWeight: 700, background: orderArea && normalizeAreaKey(a) === normalizeAreaKey(orderArea) ? 'var(--ck-accent-soft)' : 'var(--ck-surface)', border: `1px solid ${orderArea && normalizeAreaKey(a) === normalizeAreaKey(orderArea) ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`, color: orderArea && normalizeAreaKey(a) === normalizeAreaKey(orderArea) ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)' }}>
                          {a}
                        </span>
                      ))
                    ) : (
                      <span style={{ fontSize: 10.5, color: 'var(--ck-warn)', fontWeight: 700 }}>No assigned areas</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {confirmOpen && selectedRider && (
        <div style={{ marginBottom: 12, borderRadius: 12, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--ck-text)' }}>
            {currentId ? 'Confirm Reassignment' : 'Confirm Assignment'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--ck-accent-2)', lineHeight: 1.4 }}>
            {currentId
              ? `Reassign Order ${orderNum} (${row.customer}) to ${selectedRider.name}${selectedRider.onDuty ? '' : ' (currently off duty)'}? The previous rider will be notified.`
              : `Assign Order ${orderNum} (${row.customer}) to ${selectedRider.name}${selectedRider.onDuty ? '' : ' (currently off duty)'}?`}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn-ghost" disabled={saving} onClick={() => setConfirmOpen(false)}>Back</button>
            <button type="button" className="btn-primary" disabled={saving} onClick={executeAssign}>
              {saving ? <Loader2 size={14} className="spin" /> : null} Confirm &amp; Notify
            </button>
          </div>
        </div>
      )}

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
      {!confirmOpen && (
        <button className="btn-primary" type="button" disabled={saving || riders === null || !riderId} style={{ width: '100%' }} onClick={requestSave}>
          {saving ? <Loader2 size={16} className="spin" /> : null} {currentId ? 'Reassign rider' : 'Assign rider'}
        </button>
      )}
    </Sheet>
  );
}

/** Set the order's status by hand, for when the rider can't or the app is stuck. */
export function StatusSheet({ row, onClose }) {
  const current = String(row.orderStatus || '').toLowerCase().trim().replace(/_/g, ' ');
  const [status, setStatus] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmMsg, setConfirmMsg] = useState('');
  const [payOutcome, setPayOutcome] = useState('');
  const [dueReason, setDueReason] = useState('');
  const dueState = useMemo(() => getManualDeliveryDueState(row?.order || {}, row?.verification), [row]);
  const needsPayGate = status === 'delivered' && dueState.requiresPaymentPrompt;
  const statusImpact = useMemo(
    () => (status ? analyzeOrderManualEditConsequences({
      beforeOrder: row?.order || { status: current },
      draft: { status, paymentStatus: needsPayGate && payOutcome && payOutcome !== 'still_due' ? 'paid' : undefined },
      context: 'status',
    }) : null),
    [row?.order, current, status, needsPayGate, payOutcome],
  );

  const executeSave = async () => {
    if (needsPayGate) {
      const check = validateManualDeliveryPaymentChoice({ outcome: payOutcome, dueReason }, dueState);
      if (!check.ok) {
        setError(check.error);
        return;
      }
    }
    setConfirmMsg('');
    setSaving(true); setError('');
    try {
      const curEmail = auth?.currentUser?.email || 'manager';
      const curName = auth?.currentUser?.displayName || curEmail;
      const curUid = auth?.currentUser?.uid || '';
      let extraMeta = null;
      if (status === 'delivered') {
        const orderPatch = needsPayGate
          ? computeManualDeliveryPaymentPatch(
              row.order || {},
              { outcome: payOutcome, dueReason: dueReason.trim() },
              { email: curEmail, name: curName, uid: curUid, role: 'manager' },
              { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
            )
          : computeManualDeliveryPaymentPatch(
              row.order || {},
              {},
              { email: curEmail, name: curName, uid: curUid, role: 'manager' },
              { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
            );
        const outcomeInfo = DELIVERY_PAYMENT_OUTCOMES.find((o) => o.id === payOutcome);
        extraMeta = {
          deliveredReason: 'manual_status_change',
          orderPatch,
          paymentOutcome: payOutcome || undefined,
          paymentOutcomeLabel: outcomeInfo
            ? (payOutcome === 'still_due' ? `${outcomeInfo.label} (${dueReason.trim()})` : outcomeInfo.label)
            : undefined,
        };
      }
      await changeOrderStatus(row.id, status, reason.trim(), extraMeta);
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Change order status'));
      setSaving(false);
    }
  };

  const save = async () => {
    if (!status) { setError('Pick the new status.'); return; }
    if (/cancel/.test(current)) {
      setConfirmMsg('This order is cancelled. Changing the status will not undo any refund. Continue?');
      return;
    }
    if (status === 'delivered') {
      setConfirmMsg(
        needsPayGate
          ? `Payment of ₹${dueState.due.toLocaleString('en-IN')} is still unpaid. Confirm how payment was handled before marking this order delivered.`
          : 'Mark this order as delivered? The rider is told it was completed.',
      );
      return;
    }
    setConfirmMsg(`Change status from "${statusLabel || 'pending'}" to "${status}"? Review the consequences below before confirming.`);
    return;
  };

  const orderLabel = row.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${String(row.id || '').slice(-6).toUpperCase()}`;
  const customerLabel = typeof row.customer === 'string' ? row.customer : String(row.customer || 'Customer');
  const statusLabel = typeof row.orderStatus === 'string' ? row.orderStatus : 'pending';
  return (
    <Sheet title={`Change status — ${customerLabel}`} onClose={onClose}>
      <div style={{ marginBottom: 14 }}>
        <div className="ops-muted">Order {orderLabel} · Now: {statusLabel || '—'}</div>
        <div className="ops-muted">The customer sees the new status in their app. To cancel an order use Cancel.</div>
      </div>
      <div className="form-row">
        <label className="form-label">New status</label>
        <select className="form-input" value={status} onChange={(e) => { setStatus(e.target.value); setConfirmMsg(''); setPayOutcome(''); setDueReason(''); setError(''); }}>
          <option value="">Select a status</option>
          {MANUAL_STATUSES.map((s) => (
            <option key={s} value={s} disabled={s === current}>{s}{s === current ? ' (current)' : ''}</option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="form-label">Reason (optional)</label>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Rider app was stuck" />
      </div>
      {confirmMsg && (
        <div style={{ marginBottom: 12, borderRadius: 12, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-warn)', lineHeight: 1.45 }}>{confirmMsg}</div>
          {statusImpact?.consequences?.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, lineHeight: 1.45, color: 'var(--ck-text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {statusImpact.consequences.map((c, idx) => (
                <li key={idx}>
                  <strong style={{ color: c.tone === 'danger' ? 'var(--ck-danger)' : 'var(--ck-text)' }}>{c.title}:</strong> {c.detail}
                </li>
              ))}
            </ul>
          )}
          {needsPayGate && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 6 }}>
                {DELIVERY_PAYMENT_OUTCOMES.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => { setPayOutcome(opt.id); setError(''); }}
                    className={payOutcome === opt.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ fontSize: 11.5, padding: '6px 9px', justifyContent: 'flex-start' }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {payOutcome === 'still_due' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {STILL_DUE_REASON_PRESETS.map((p) => (
                      <button key={p} type="button" onClick={() => setDueReason(p)} className={dueReason === p ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ fontSize: 10.5, padding: '3px 8px', borderRadius: 999 }}>
                        {p}
                      </button>
                    ))}
                  </div>
                  <input className="form-input" value={dueReason} onChange={(e) => setDueReason(e.target.value)} placeholder="Why is this order delivered unpaid? (required)" />
                </div>
              )}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="ck-btn-secondary" disabled={saving} onClick={() => setConfirmMsg('')}>Back</button>
            <button
              type="button"
              className="ck-btn-primary"
              disabled={saving || (needsPayGate && (!payOutcome || (payOutcome === 'still_due' && dueReason.trim().length < 3)))}
              onClick={executeSave}
            >
              {saving ? <Loader2 size={14} className="spin" /> : null} Confirm Manual Override
            </button>
          </div>
        </div>
      )}
      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
      {!confirmMsg && (
        <button className="btn-primary" type="button" disabled={saving} style={{ width: '100%' }} onClick={save}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Change status
        </button>
      )}
    </Sheet>
  );
}

/** Change the pickup / delivery dates and time windows of an open order, with no limits. */
export function EditDetailsSheet({ row, onClose }) {
  const safeRow = row || null;
  const existingPickupSlot = formatRescheduleCurrentSlot({ pickupSlot: safeRow?.pickupSlot, order: { pickupSlot: safeRow?.order?.pickupSlot } }, 'pickup') || CANONICAL_SLOT_24H;
  const existingDropSlot = formatRescheduleCurrentSlot({ dropSlot: safeRow?.dropSlot, order: { dropSlot: safeRow?.order?.dropSlot || safeRow?.order?.deliverySlot } }, 'delivery') || CANONICAL_SLOT_24H;
  const customerLabel = typeof safeRow?.customer === 'string' ? safeRow.customer : String(safeRow?.customer || 'Customer');
  const orderLabel = safeRow?.globalOrderNumber ? `#${safeRow.globalOrderNumber}` : `#${String(safeRow?.id || '').slice(-6).toUpperCase()}`;
  const statusLabel = typeof safeRow?.orderStatus === 'string' ? safeRow.orderStatus : '—';
  const [pickupDate, setPickupDate] = useState(safeRow?.pickupDay || '');
  const [dropDate, setDropDate] = useState(safeRow?.dropDay || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingDetailsImpact, setPendingDetailsImpact] = useState(null);

  if (!safeRow) return null;

  const executeDetailsSave = async () => {
    const patch = {};
    const parts = [];
    if (pickupDate && pickupDate !== safeRow.pickupDay) {
      patch.pickupDate = pickupDate;
      patch.pickupSlot = existingPickupSlot;
      parts.push(`pickup ${safeRow.pickupDay || '—'} → ${pickupDate} (${existingPickupSlot})`);
    }
    if (dropDate && dropDate !== safeRow.dropDay) {
      patch.dropDate = dropDate;
      patch.dropSlot = existingDropSlot;
      parts.push(`delivery ${safeRow.dropDay || '—'} → ${dropDate} (${existingDropSlot})`);
    }
    setSaving(true); setError('');
    try {
      await editOrderDetails(safeRow.id, patch, `Edited: ${parts.join(', ')}`);
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Save changes'));
      setSaving(false);
    }
  };

  const save = (e) => {
    e.preventDefault();
    const changed = (pickupDate && pickupDate !== safeRow.pickupDay) || (dropDate && dropDate !== safeRow.dropDay);
    if (!changed) { setError('Change pickup or delivery date.'); return; }
    const impact = analyzeOrderManualEditConsequences({
      beforeOrder: { pickupDate: safeRow.pickupDay || '', dropDate: safeRow.dropDay || '' },
      draft: {
        pickupDate: pickupDate || safeRow.pickupDay || '',
        dropDate: dropDate || safeRow.dropDay || '',
      },
      context: 'schedule',
    });
    setPendingDetailsImpact(impact);
  };

  return (
    <Sheet title={`Edit order — ${customerLabel}`} onClose={onClose}>
      <form onSubmit={save}>
        <div style={{ marginBottom: 14 }}>
          <div className="ops-muted">Order {orderLabel} · Status: {statusLabel || '—'}</div>
          <div className="ops-muted">Existing slot windows are preserved. To change amount use Edit Payment; to change items use Edit.</div>
        </div>
        <div className="form-row two-col">
          <div>
            <label className="form-label">Pickup date</label>
            <input className="form-input" type="date" value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
          </div>
          <div>
            <label className="form-label">Pickup time</label>
            <input className="form-input" value={existingPickupSlot} readOnly style={{ background: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)' }} />
          </div>
        </div>
        <div className="form-row two-col">
          <div>
            <label className="form-label">Delivery date</label>
            <input className="form-input" type="date" value={dropDate} onChange={(e) => setDropDate(e.target.value)} />
          </div>
          <div>
            <label className="form-label">Delivery time</label>
            <input className="form-input" value={existingDropSlot} readOnly style={{ background: 'var(--ck-surface-2)', color: 'var(--ck-text-dim)' }} />
          </div>
        </div>
        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Save changes
        </button>
      </form>
      <ManualEditConfirmModal
        open={Boolean(pendingDetailsImpact)}
        impact={pendingDetailsImpact}
        saving={saving}
        onCancel={() => setPendingDetailsImpact(null)}
        onConfirm={() => {
          setPendingDetailsImpact(null);
          executeDetailsSave();
        }}
      />
    </Sheet>
  );
}

/** "Is this order delayed?" then "when will it be delivered?". Shows a Delayed tag with that date on the card. */
export function DelaySheet({ row, onClose }) {
  const existing = row.managerDelay?.deliveryDate || '';
  const today = toIsoDay(new Date());
  const [date, setDate] = useState(existing);
  const [reason, setReason] = useState(row.managerDelay?.reason || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async (clear) => {
    if (!clear && !date) { setError('Enter the date it will be delivered.'); return; }
    setSaving(true);
    setError('');
    try {
      await setB2cDelay(row.id, clear ? '' : date, reason.trim());
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Save delay'));
      setSaving(false);
    }
  };

  return (
    <Sheet title={`Delayed order — ${row.customer}`} onClose={onClose}>
      <div style={{ marginBottom: 14 }}>
        <div className="ops-muted">Order #{row.globalOrderNumber || row.id.slice(-6).toUpperCase()} · Status: {row.orderStatus || '—'}</div>
        <div className="ops-muted">This is a note for the team. The customer's order and the rider are not changed.</div>
      </div>
      <div className="form-row">
        <label className="form-label">Is this order delayed? When will it be delivered?</label>
        <input className="form-input" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="form-row">
        <label className="form-label">Reason (optional)</label>
        <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Machine breakdown" />
      </div>
      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
      <button className="btn-primary" type="button" disabled={saving} style={{ width: '100%' }} onClick={() => save(false)}>
        {saving ? <Loader2 size={16} className="spin" /> : null} Mark as delayed
      </button>
      {existing && (
        <button className="btn-ghost" type="button" disabled={saving} style={{ width: '100%', marginTop: 8 }} onClick={() => save(true)}>
          Remove delay
        </button>
      )}
    </Sheet>
  );
}

export function RescheduleSheet({ row, onClose }) {
  const safeRow = row || null;
  const statusStr = typeof safeRow?.orderStatus === 'string' ? safeRow.orderStatus : '';
  const leg = rescheduleLegFor(statusStr) || (safeRow?.pickedUp ? 'delivery' : 'pickup');
  const isDelivery = leg === 'delivery';
  const current = safeRow ? formatRescheduleCurrentSlot(safeRow, leg) : '';
  const customerLabel = typeof safeRow?.customer === 'string' ? safeRow.customer : String(safeRow?.customer || 'Customer');
  const orderNumLabel = safeRow?.globalOrderNumber ? `#${safeRow.globalOrderNumber}` : `#${String(safeRow?.id || '').slice(-6).toUpperCase()}`;
  const today = toIsoDay(new Date());
  const max = toIsoDay(new Date(Date.now() + 14 * 86400000));
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!safeRow) return null;

  const submit = async (e) => {
    e.preventDefault();
    if (!date) { setError('Pick the new date.'); return; }
    setSaving(true);
    setError('');
    try {
      await rescheduleB2cOrder(safeRow.id, { leg, date, time: time.trim(), reason: reason.trim() });
      onClose();
    } catch (err) {
      console.error(err);
      setError(formatActionableError(err, 'Reschedule order'));
      setSaving(false);
    }
  };

  return (
    <Sheet title={`Reschedule ${isDelivery ? 'delivery' : 'pickup'} — ${customerLabel}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div style={{ marginBottom: 14 }}>
          <div className="ops-muted">Order {orderNumLabel} · Status: {statusStr || '—'}</div>
          <div className="ops-muted">Current {isDelivery ? 'delivery' : 'pickup'}: {current || '—'}</div>
          {!isDelivery && <div className="ops-muted">The delivery moves by the same number of days.</div>}
        </div>

        <div className="form-row">
          <label className="form-label">New date</label>
          <input className="form-input" type="date" min={today} max={max} value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>

        <div className="form-row">
          <label className="form-label">Time (optional)</label>
          <input
            className="form-input"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            placeholder="Leave empty to keep the current time window"
          />
        </div>

        <div className="form-row">
          <label className="form-label">Reason (optional)</label>
          <input
            className="form-input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer not available"
          />
        </div>

        <div className="ops-muted" style={{ marginBottom: 12 }}>
          The customer is asked to confirm the new {isDelivery ? 'delivery' : 'pickup'} time on WhatsApp.
        </div>

        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Reschedule {isDelivery ? 'delivery' : 'pickup'}
        </button>
      </form>
    </Sheet>
  );
}

export function PriorityConfirmSheet({ row, onClose, onDone }) {
  const prioMeta = getPriorityMeta(row);
  const isOn = prioMeta.isPriority;
  const orderNum = row?.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${String(row?.id || '').slice(-6).toUpperCase()}`;
  const customerLabel = typeof row?.customer === 'string' ? row.customer : String(row?.customer || 'Customer');
  const [targetTime, setTargetTime] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!row) return null;

  const confirm = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      let pickupByMs = null;
      if (!isOn && targetTime && /^\d{2}:\d{2}$/.test(targetTime)) {
        const [hh, mm] = targetTime.split(':').map(Number);
        const nowIst = new Date(Date.now() + 5.5 * 3600e3);
        const yyyy = nowIst.getUTCFullYear();
        const mon = String(nowIst.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(nowIst.getUTCDate()).padStart(2, '0');
        const parsed = Date.parse(`${yyyy}-${mon}-${dd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`);
        if (Number.isFinite(parsed) && parsed > Date.now()) pickupByMs = parsed;
      }
      await setB2cPriority(row.id, !isOn, pickupByMs ? { pickupByMs } : {});
      if (onDone) onDone(row.id, !isOn);
      onClose();
    } catch (err) {
      setError(formatActionableError(err, 'Update priority'));
      setSaving(false);
    }
  };

  const legLabel = prioMeta.stage === 'delivery' ? 'delivery' : 'pickup';

  return (
    <Sheet title={isOn ? `Remove Priority from ${orderNum}?` : `Mark ${orderNum} as Priority?`} onClose={onClose}>
      <form onSubmit={confirm}>
        <div style={{ marginBottom: 12, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
          {isOn ? (
            <>Removes the priority flag from <strong style={{ color: 'var(--ck-text)' }}>{orderNum} ({customerLabel})</strong> across Manager, Store App, linked bags, and Rider routes.</>
          ) : (
            <>Marks <strong style={{ color: 'var(--ck-text)' }}>{orderNum} ({customerLabel})</strong> as priority <strong style={{ color: 'var(--ck-text)' }}>{legLabel}</strong>. Linked dark-store bags are pinned, the rider route bumps it to the top, and the customer &amp; rider are notified.</>
          )}
        </div>
        {!isOn && (
          <div className="form-row">
            <label className="form-label">Target {legLabel} time today (optional, 24h IST)</label>
            <input
              type="time"
              className="form-input tabular"
              value={targetTime}
              onChange={(e) => setTargetTime(e.target.value)}
            />
          </div>
        )}
        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="ck-btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : <Zap size={14} />}
            <span>{isOn ? 'Remove Priority' : `Mark ${legLabel === 'delivery' ? 'Delivery ' : ''}Priority`}</span>
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function TestOrderConfirmSheet({ row, onClose, onDone }) {
  const isCurrentlyTest = isTestOrderLike(row);
  const orderNum = row?.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${String(row?.id || '').slice(-6).toUpperCase()}`;
  const customerLabel = typeof row?.customer === 'string' ? row.customer : String(row?.customer || 'Customer');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!row) return null;

  const confirm = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await setOrderTestFlag(row.id, !isCurrentlyTest, note.trim());
      if (onDone) onDone(row.id, !isCurrentlyTest);
      onClose();
    } catch (err) {
      setError(formatActionableError(err, isCurrentlyTest ? 'Restore order' : 'Mark as test order'));
      setSaving(false);
    }
  };

  return (
    <Sheet title={isCurrentlyTest ? `Remove Test Order Flag?` : `Mark ${orderNum} as a Test Order?`} onClose={onClose}>
      <form onSubmit={confirm}>
        <div style={{ marginBottom: 12, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
          {isCurrentlyTest ? (
            <>Restores <strong style={{ color: 'var(--ck-text)' }}>{orderNum} ({customerLabel})</strong> back into live revenue, UPI &amp; Payments, KPI counts, and reports.</>
          ) : (
            <>This order (<strong style={{ color: 'var(--ck-text)' }}>{orderNum} · {customerLabel}</strong>) was a test order. It will be excluded from revenue, UPI &amp; Payments, KPI counts, dispatch stats, delays, and reports across Manager and Admin. You can switch it back anytime.</>
          )}
        </div>
        <div className="form-row">
          <label className="form-label">Note (optional)</label>
          <input
            className="form-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={isCurrentlyTest ? 'e.g. Real customer order' : 'e.g. Internal checkout test'}
          />
        </div>
        {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : <FlaskConical size={14} />}
            <span>{isCurrentlyTest ? 'Restore to Real Orders' : 'Mark as Test Order'}</span>
          </button>
        </div>
      </form>
    </Sheet>
  );
}

// Price-list categories a manager can add services from, in the order shown.
const CATEGORY_LABELS = {
  general: 'General',
  'dry cleaning': 'Dry Cleaning',
  household: 'Household',
  shoes: 'Footwear',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS);
const catKey = (c) => String(c || '').trim().toLowerCase();
const isKgService = (p) => (p?.pricePerKg > 0 && !(p?.price > 0)) || String(p?.unit || '').toLowerCase().includes('kg');

/** Pick a quick preset, catalog service, or custom service and add it to the order. */
function AddServicePicker({ pricesCatalog, existing, onAdd }) {
  const services = useMemo(() => Object.values(pricesCatalog).filter((p) => p.name && p.active !== false && CATEGORY_LABELS[catKey(p.category)]), [pricesCatalog]);
  const categories = useMemo(() => {
    const present = new Set(services.map((p) => catKey(p.category)));
    return CATEGORY_ORDER.filter((c) => present.has(c));
  }, [services]);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('');
  const [name, setName] = useState('');
  const [customName, setCustomName] = useState('');
  const [customUnit, setCustomUnit] = useState('pc');
  const [customRate, setCustomRate] = useState('');

  const quickPresets = useMemo(() => {
    const defs = [
      { name: 'Wash & Fold', group: 'wash_fold', isKg: true, fb: 59 },
      { name: 'Wash & Iron', group: 'wash_iron', isKg: true, fb: 89 },
      { name: 'Iron Only', group: 'iron', isKg: false, fb: 15 },
      { name: 'Dry Clean', group: 'dry_clean', isKg: false, fb: 150 },
      { name: 'Shoes & Bags', group: 'shoes', isKg: false, fb: 199 },
    ];
    return defs.map((d) => {
      const catDoc = pricesCatalog[d.name.toLowerCase()];
      const r = d.isKg
        ? (Number(catDoc?.pricePerKg ?? catDoc?.rate ?? 0) || d.fb)
        : (Number(catDoc?.price ?? catDoc?.rate ?? 0) || d.fb);
      return { ...d, rate: r };
    });
  }, [pricesCatalog]);

  if (!open) {
    return (
      <button type="button" className="chip" style={{ marginBottom: 14, background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', borderColor: 'var(--ck-accent-border)', fontWeight: 700 }} onClick={() => { setOpen(true); setCategory(categories[0] || ''); }}>
        + Add service
      </button>
    );
  }
  const options = services.filter((p) => catKey(p.category) === category).sort((a, b) => a.name.localeCompare(b.name));
  const picked = options.find((p) => p.name === name);
  const pickedGroup = picked ? groupOf(picked.name, { [picked.name.toLowerCase()]: picked.category }) : null;
  const duplicate = picked && existing.some((l) => l.name.toLowerCase() === picked.name.toLowerCase());
  return (
    <div style={{ marginBottom: 14, padding: 12, borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-surface-2)', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-accent-2)', textTransform: 'uppercase' }}>Quick add:</span>
        {quickPresets.map((preset) => {
          const already = existing.some((l) => String(l.name || '').toLowerCase() === preset.name.toLowerCase());
          if (already) return null;
          return (
            <button
              key={preset.name}
              type="button"
              onClick={() => {
                onAdd({ name: preset.name, group: preset.group, kg: preset.isKg ? 1 : '', qty: 1, rate: preset.rate, isNew: true, isKg: preset.isKg });
                setOpen(false);
              }}
              style={{
                padding: '4px 9px',
                borderRadius: 999,
                border: '1px solid var(--ck-accent-border)',
                background: 'var(--ck-accent-soft)',
                color: 'var(--ck-accent-2)',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              + {preset.name} · ₹{preset.rate}/{preset.isKg ? 'kg' : 'pc'}
            </button>
          );
        })}
      </div>
      <div className="form-row two-col" style={{ margin: 0, alignItems: 'end' }}>
        <div>
          <label className="form-label">Category</label>
          <select className="form-input" value={category} onChange={(e) => { setCategory(e.target.value); setName(''); }}>
            {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
        </div>
        <div>
          <label className="form-label">Service</label>
          <select className="form-input" value={name} onChange={(e) => setName(e.target.value)}>
            <option value="">Select a service</option>
            {options.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} · ₹{isKgService(p) ? `${p.pricePerKg}/kg` : p.price}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn-action-primary"
          disabled={!picked || duplicate}
          onClick={() => {
            onAdd({
              name: picked.name,
              group: pickedGroup,
              kg: isKgService(picked) ? 1 : '',
              qty: 1,
              rate: isKgService(picked) ? (Number(picked.pricePerKg) || 0) : (Number(picked.price) || 0),
              isNew: true,
              isKg: isKgService(picked),
            });
            setName('');
            setOpen(false);
          }}
        >
          Add to order
        </button>
        <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
        {duplicate && <span className="ops-muted">Already on this order. Change its count above.</span>}
      </div>
      <div style={{ borderTop: '1px solid var(--ck-border)', paddingTop: 8, display: 'grid', gridTemplateColumns: '1fr auto auto auto', gap: 6, alignItems: 'end' }}>
        <input className="form-input" value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder="Custom service name" />
        <select className="form-input" value={customUnit} onChange={(e) => setCustomUnit(e.target.value)} style={{ width: 88 }}>
          <option value="pc">Per pc</option>
          <option value="kg">Per kg</option>
        </select>
        <input className="form-input" type="number" min="0" value={customRate} onChange={(e) => setCustomRate(e.target.value)} placeholder="₹ rate" style={{ width: 84 }} />
        <button
          type="button"
          disabled={!customName.trim()}
          onClick={() => {
            const nm = customName.trim();
            if (!nm) return;
            const isKg = customUnit === 'kg';
            const grp = groupOf(nm);
            onAdd({
              name: nm,
              group: isKg && grp !== 'wash_iron' && grp !== 'wash_fold' ? (nm.toLowerCase().includes('iron') ? 'wash_iron' : 'wash_fold') : grp,
              kg: isKg ? 1 : '',
              qty: 1,
              rate: Number(customRate) || 0,
              isNew: true,
              isKg,
            });
            setCustomName('');
            setCustomRate('');
            setOpen(false);
          }}
          style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid transparent', background: 'var(--ck-accent)', color: '#ffffff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
        >
          Add custom
        </button>
      </div>
    </div>
  );
}

export function EditSheet({ row, onClose, pricesCatalog = {}, onSaved }) {
  const [lines, setLines] = useState(() => {
    if (Array.isArray(row.lines) && row.lines.length > 0) {
      return row.lines.map((l) => ({ ...l }));
    }
    const initialKg = Number(row.kg) || Number(row.order?.clothesWeightKg) || Number(row.order?.riderRecordedWeightKg) || 0;
    const initialQty = Number(row.clothes) || Number(row.order?.clothesCount) || 1;
    const fallbackName = row.order?.service || 'Wash & Fold';
    const fallbackGroup = groupOf(fallbackName);
    return [{ name: fallbackName, group: fallbackGroup === 'other' ? 'wash_fold' : fallbackGroup, kg: initialKg, qty: initialQty }];
  });
  const [changingIdx, setChangingIdx] = useState(null);
  const [customTotal, setCustomTotal] = useState('');
  const [notesInput, setNotesInput] = useState(() => String(row.order?.notes || row.order?.specialInstructions || row.order?.managerNote || ''));
  const [reason, setReason] = useState('Re-weighed at store counter');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [unassigningRider, setUnassigningRider] = useState(false);
  const [pendingEditImpact, setPendingEditImpact] = useState(null);
  const set = (i, field, value) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [field]: value } : l)));
  const changeServiceOptions = useMemo(() => {
    const seen = new Set();
    const out = [];
    const push = (nm, group, isKg, rate) => {
      const clean = String(nm || '').trim();
      if (!clean || seen.has(clean.toLowerCase())) return;
      seen.add(clean.toLowerCase());
      out.push({ name: clean, group, isKg: Boolean(isKg), rate: Number(rate) || 0 });
    };
    [
      ['Wash & Fold', 'wash_fold', true, 59],
      ['Wash & Iron', 'wash_iron', true, 89],
      ['Iron Only', 'iron', false, 15],
      ['Dry Clean', 'dry_clean', false, 150],
      ['Shoes & Bags', 'shoes', false, 199],
    ].forEach(([nm, grp, kg, fb]) => {
      const docObj = pricesCatalog[nm.toLowerCase()];
      const r = kg ? (Number(docObj?.pricePerKg ?? docObj?.rate ?? 0) || fb) : (Number(docObj?.price ?? docObj?.rate ?? 0) || fb);
      push(nm, grp, kg, r);
    });
    Object.values(pricesCatalog).forEach((p) => {
      if (!p?.name || p.active === false) return;
      const kg = isKgService(p);
      const grp = groupOf(p.name, { [p.name.toLowerCase()]: p.category });
      push(p.name, grp, kg, kg ? (p.pricePerKg ?? p.rate ?? 0) : (p.price ?? p.rate ?? 0));
    });
    return out;
  }, [pricesCatalog]);
  const changeLineService = (idx, chosenName) => {
    const opt = changeServiceOptions.find((o) => o.name === chosenName);
    if (!opt) return;
    setLines((ls) => ls.map((l, j) => {
      if (j !== idx) return l;
      return {
        ...l,
        name: opt.name,
        rawKey: opt.name,
        group: opt.group,
        isKg: opt.isKg,
        rate: opt.rate,
        kg: opt.isKg ? (Number(l.kg) > 0 ? l.kg : 1) : 0,
        qty: Math.max(1, Number(l.qty) || 1),
      };
    }));
    setChangingIdx(null);
  };
  const swapWashLine = (idx, targetGroup) => {
    const targetName = targetGroup === 'wash_iron' ? 'Wash & Iron' : 'Wash & Fold';
    const catDoc = pricesCatalog[targetName.toLowerCase()];
    const targetRate = Number(catDoc?.pricePerKg ?? catDoc?.rate ?? 0) || (targetGroup === 'wash_iron' ? 89 : 59);
    setLines((ls) => ls.map((l, j) => (j === idx ? { ...l, name: targetName, rawKey: targetName, group: targetGroup, isKg: true, rate: targetRate } : l)));
  };

  // Live recalculate price based on edited lines
  const priceInfo = useMemo(() => {
    return calculateB2cPrice(row.order, lines, pricesCatalog);
  }, [row.order, lines, pricesCatalog]);

  const finalPrice = customTotal !== '' && !isNaN(Number(customTotal)) ? Number(customTotal) : priceInfo.total;

  const hasKgLines = (priceInfo.perKgItems?.length || 0) > 0;
  const totalKg = Math.round(
    lines.reduce((s, l, idx) => {
      const ci = priceInfo.items?.[idx];
      const lineIsKg = ci ? Boolean(ci.isKg) : Boolean(l.isKg === true || l.group === 'wash_fold' || l.group === 'wash_iron');
      return s + (lineIsKg ? (Number(l.kg) || 0) : 0);
    }, 0) * 100,
  ) / 100;
  const totalClothes = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  const executeItemsSave = async () => {
    const withNums = lines.map((l, idx) => {
      const pi = priceInfo.items?.[idx];
      const lineIsKg = pi ? Boolean(pi.isKg) : Boolean(l.isKg === true || l.group === 'wash_fold' || l.group === 'wash_iron');
      return {
        ...l,
        kg: lineIsKg ? Math.round((Number(l.kg) || 0) * 100) / 100 : 0,
        qty: num(l.qty),
        rate: Number(pi?.rate ?? l.rate) || 0,
        isKg: lineIsKg,
      };
    });
    const addServices = withNums.filter((l) => l.isNew).map((l) => ({ name: l.name, qty: l.qty, kg: l.kg, isKg: !!l.isKg }));
    const clean = withNums.map(({ isNew: _isNew, ...rest }) => rest);
    const changes = diffLines(row.lines || [], clean);
    setSaving(true);
    try {
      await updateOrderServicesAndItems(row.id, {
        lines: clean,
        notes: notesInput.trim(),
        pricesCatalog,
        calculatedTotal: finalPrice,
      });
      await saveB2cVerification(row, 'edit', {
        lines: clean,
        addServices,
        reason: reason.trim() || 'Re-weighed and verified at store counter',
        changes,
        calculatedTotal: finalPrice,
        pricesCatalog,
      });
      if (onSaved) onSaved(row.id);
      onClose();
    } catch (err) { setError(err.message); setSaving(false); }
  };

  const submit = (e) => {
    e.preventDefault();
    const isManualCustomTotal = customTotal !== '' && !Number.isNaN(Number(customTotal));
    const impact = analyzeOrderManualEditConsequences({
      beforeOrder: row.order || {},
      draft: {
        totalCost: finalPrice,
        manualAmountOverride: isManualCustomTotal ? true : undefined,
        weight: hasKgLines ? totalKg : undefined,
        items: totalClothes,
        itemsChanged: true,
      },
      context: 'items',
    });
    setPendingEditImpact(impact);
  };

  return (
    <Sheet title={`Edit ${row.customer}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="ops-hint">
          Updating weight and clothes will automatically recalculate the order bill and update it across all dashboards.
        </p>

        {/* Total Summary Strip */}
        <div className="b2c-metrics-grid" style={{ marginBottom: 14, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', padding: 10, borderRadius: 10 }}>
          <div className="b2c-metric-cell">
            <span className="b2c-metric-val">{hasKgLines ? (totalKg > 0 ? fmtKg(totalKg) : '0 kg') : '—'}</span>
            <span className="b2c-metric-lbl">{hasKgLines ? 'Total Weight' : 'Per-Piece Order'}</span>
          </div>
          <div className="b2c-metric-cell">
            <span className="b2c-metric-val">{totalClothes} pcs</span>
            <span className="b2c-metric-lbl">Total Clothes</span>
          </div>
          <div className="b2c-metric-cell">
            <span className="b2c-metric-val b2c-price-highlight">₹{finalPrice}</span>
            <span className="b2c-metric-lbl">New Price</span>
          </div>
        </div>

        {lines.map((l, i) => {
          const calcItem = priceInfo.items?.[i];
          const isBulkWash = l.group === 'wash_fold' || l.group === 'wash_iron';
          const pieceOnly = calcItem ? !calcItem.isKg : !isBulkWash;
          const unitRate = Number(calcItem?.rate ?? l.rate) || 0;
          const lineAmt = Number(calcItem?.amount) || 0;
          return (
            <div key={i} style={{ marginBottom: 10, padding: 10, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--ck-text)' }}>
                  {l.name} <span className="ops-muted" style={{ fontWeight: 600 }}>({groupLabel[l.group] || l.group}) · ₹{unitRate}/{pieceOnly ? 'pc' : 'kg'} = ₹{lineAmt}</span>
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {isBulkWash && (
                    <button
                      type="button"
                      onClick={() => swapWashLine(i, l.group === 'wash_iron' ? 'wash_fold' : 'wash_iron')}
                      style={{
                        padding: '2px 7px',
                        borderRadius: 6,
                        border: '1px solid var(--ck-accent-border)',
                        background: 'var(--ck-accent-soft)',
                        color: 'var(--ck-accent-2)',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Switch to {l.group === 'wash_iron' ? 'Wash & Fold' : 'Wash & Iron'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setChangingIdx(changingIdx === i ? null : i)}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 6,
                      border: '1px solid var(--ck-accent-border)',
                      background: 'var(--ck-accent-soft)',
                      color: 'var(--ck-accent-2)',
                      fontSize: 10.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {changingIdx === i ? 'Done' : 'Change'}
                  </button>
                  {lines.length > 1 && (
                    <button type="button" className="icon-btn" title="Remove this service" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                      <X size={14} />
                    </button>
                  )}
                </div>
              </div>
              {changingIdx === i && (
                <select
                  className="form-input"
                  value=""
                  onChange={(e) => { if (e.target.value) changeLineService(i, e.target.value); }}
                >
                  <option value="">Pick replacement service…</option>
                  {changeServiceOptions.map((opt) => (
                    <option key={opt.name} value={opt.name}>
                      {opt.name} · ₹{opt.rate}/{opt.isKg ? 'kg' : 'pc'}
                    </option>
                  ))}
                </select>
              )}
              <div className="form-row two-col" style={{ margin: 0, gridTemplateColumns: pieceOnly ? '1fr 1fr' : '1fr 1fr 1fr' }}>
                {!pieceOnly && (
                  <div>
                    <label className="form-label">Weight (kg)</label>
                    <input className="form-input" type="number" step="any" min="0" inputMode="decimal"
                      value={l.kg} onChange={(e) => set(i, 'kg', e.target.value)} placeholder="Weight in KG" />
                  </div>
                )}
                <div>
                  <label className="form-label">Pieces (pcs)</label>
                  <input className="form-input" type="number" min="0" inputMode="numeric"
                    value={l.qty} onChange={(e) => set(i, 'qty', e.target.value)} placeholder="Clothes qty" />
                </div>
                <div>
                  <label className="form-label">Rate (₹/{pieceOnly ? 'pc' : 'kg'})</label>
                  <input className="form-input" type="number" step="any" min="0" inputMode="decimal"
                    value={l.rate !== undefined && l.rate !== '' ? l.rate : unitRate}
                    onChange={(e) => set(i, 'rate', e.target.value)} placeholder="Rate" />
                </div>
              </div>
            </div>
          );
        })}

        <AddServicePicker pricesCatalog={pricesCatalog} existing={lines} onAdd={(line) => setLines((ls) => [...ls, line])} />

        {/* Live calculated price box */}
        <div className="b2c-price-calc-box">
          <div className="b2c-price-calc-row">
            <span>{hasKgLines ? 'Rate Applied:' : 'Billing Mode:'}</span>
            <strong>
              {hasKgLines
                ? priceInfo.perKgItems.map((it) => `${it.name} ₹${it.rate}/kg`).join(', ')
                : `Per-piece (${priceInfo.perPieceItems?.length || lines.length} service${(priceInfo.perPieceItems?.length || lines.length) === 1 ? '' : 's'})`}
            </strong>
          </div>
          <div className="b2c-price-calc-row">
            <span>Items Subtotal:</span>
            <span>₹{priceInfo.subtotal}</span>
          </div>
          {priceInfo.campaignDiscount > 0 && (
            <div className="b2c-price-calc-row" style={{ color: 'var(--ck-warn)' }}>
              <span>{priceInfo.campaignLabel} (free units, already ₹0 above):</span>
              <span>₹{priceInfo.campaignDiscount}</span>
            </div>
          )}
          {(priceInfo.deliveryCharge > 0 || priceInfo.convenienceFee > 0) && (
            <div className="b2c-price-calc-row">
              <span>Delivery & Fees:</span>
              <span>+₹{priceInfo.deliveryCharge + priceInfo.convenienceFee}</span>
            </div>
          )}
          {priceInfo.discounts > 0 && (
            <div className="b2c-price-calc-row" style={{ color: 'var(--ck-accent-2)' }}>
              <span>Discounts Applied:</span>
              <span>-₹{priceInfo.discounts}</span>
            </div>
          )}
          {priceInfo.subscriptionDiscount > 0 && (
            <div className="b2c-price-calc-row" style={{ color: 'var(--ck-violet)' }}>
              <span>Subscription plan covers:</span>
              <span>-₹{priceInfo.subscriptionDiscount}</span>
            </div>
          )}
          <div className="b2c-price-calc-total">
            <span>Calculated Total:</span>
            <span className="tabular" style={{ fontSize: 17, color: 'var(--ck-accent-2)' }}>
              ₹{priceInfo.total} <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--ck-text-muted)' }}>(was ₹{row.payment.amount})</span>
            </span>
          </div>
        </div>

        <div className="form-row">
          <label className="form-label">Custom Price Override <span className="ops-muted">(Optional — leave blank to use calculated ₹{priceInfo.total})</span></label>
          <input
            className="form-input"
            type="number"
            min="0"
            step="1"
            value={customTotal}
            onChange={(e) => setCustomTotal(e.target.value)}
            placeholder={`Auto: ₹${priceInfo.total}`}
          />
          {(() => {
            const pPrev = previewEditedTotalDue(row.order, finalPrice, row.verification);
            if (!pPrev.hasPartialPayment) return null;
            return (
              <div
                style={{
                  marginTop: 6,
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: pPrev.needsRefund ? 'var(--ck-danger-soft)' : 'var(--ck-warn-soft)',
                  border: `1px solid ${pPrev.needsRefund ? 'var(--ck-danger-border)' : 'var(--ck-warn-border)'}`,
                  color: pPrev.needsRefund ? 'var(--ck-danger)' : 'var(--ck-warn)',
                }}
              >
                Already paid ₹{fmtInrPlain(pPrev.alreadyPaid)} on part delivery ·{' '}
                {pPrev.needsRefund
                  ? `Overpaid by ₹${fmtInrPlain(pPrev.overpaidBy)} (manual refund required)`
                  : `New due will be ₹${fmtInrPlain(pPrev.newDue)}`}
              </div>
            );
          })()}
        </div>

        <div className="form-row">
          <label className="form-label">Order Notes</label>
          <input className="form-input" value={notesInput} onChange={(e) => setNotesInput(e.target.value)} placeholder="Customer / store instructions" />
        </div>

        {(row.order?.riderId || row.order?.pickupRiderId || row.order?.deliveryRiderId) && (
          <div className="form-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
              {resolveOrderRiderDisplay(row.order).label}
            </span>
            <button
              type="button"
              className="btn-ghost"
              disabled={unassigningRider}
              onClick={async () => {
                setUnassigningRider(true);
                try {
                  await unassignRiderFromOrder(row.id, 'Unassigned from Edit Order', 'cartdetails');
                } catch (err) {
                  setError(err?.message || 'Could not unassign rider.');
                } finally {
                  setUnassigningRider(false);
                }
              }}
            >
              {unassigningRider ? 'Unassigning…' : 'Unassign Rider'}
            </button>
          </div>
        )}

        <div className="form-row">
          <label className="form-label">Reason for correction</label>
          <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Re-weighed at store counter" />
        </div>

        {error && <div className="form-error">{error}</div>}

        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%', marginTop: 8 }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Save Changes & Update Bill (₹{finalPrice})
        </button>
      </form>
      <ManualEditConfirmModal
        open={Boolean(pendingEditImpact)}
        impact={pendingEditImpact}
        saving={saving}
        onCancel={() => setPendingEditImpact(null)}
        onConfirm={() => {
          setPendingEditImpact(null);
          executeItemsSave();
        }}
      />
    </Sheet>
  );
}

export function RewashStrip({ rewash }) {
  return (
    <div className="b2c-rewash-strip">
      <strong>Free rewash</strong>
      {rewash.reason ? <span> · {rewash.reason}</span> : <span className="ops-muted"> · details recorded at pickup</span>}
      {rewash.garments != null && <span> · {rewash.garments} garments</span>}
      {rewash.note && <div className="ops-muted">{rewash.note}</div>}
      {rewash.photos.length > 0 && (
        <div className="b2c-rewash-photos">
          {rewash.photos.map((url) => (
            <a key={url} href={url} target="_blank" rel="noreferrer">
              <img src={url} alt="Rewash issue" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

// Free service upgrade: some clothes of the order move to a better service
// (e.g. Wash & Fold → Dry Clean) at no cost to the customer.
export function UpgradeSheet({ row, editing, onClose, pricesCatalog = {} }) {
  const fromOptions = [...new Set((row.lines || []).map((l) => l.name).filter(Boolean))];
  const toOptions = useMemo(
    () => Object.values(pricesCatalog).map((p) => p.name).filter(Boolean).sort(),
    [pricesCatalog]
  );
  const maxCount = Math.max(1, num(row.clothes) || num(row.order?.clothesCount) || 1);
  const [fromService, setFrom] = useState(editing?.fromService || fromOptions[0] || '');
  const [toService, setTo] = useState(editing?.toService || '');
  const [count, setCount] = useState(editing?.count ?? 1);
  const [itemType, setItemType] = useState(editing?.itemType || '');
  const [note, setNote] = useState(editing?.note || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const n = Math.floor(num(count));
    if (!fromService || !toService) return setError('Pick both services.');
    if (fromService === toService) return setError('Pick a different service to upgrade to.');
    if (n < 1 || n > maxCount) return setError(`Clothes must be between 1 and ${maxCount}.`);
    setSaving(true);
    setError('');
    try {
      await upgradeB2cOrder(row.id, editing ? 'edit' : 'add', {
        id: editing?.id,
        upgrade: { count: n, fromService, toService, itemType: itemType.trim(), note: note.trim() },
      });
      onClose();
    } catch (err) {
      setError(formatActionableError(err, 'Save upgrade'));
      setSaving(false);
    }
  };

  return (
    <Sheet title={editing ? 'Edit upgrade' : 'Upgrade services (free)'} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-row">
          <label className="form-label">From service</label>
          <input className="form-input" list="upgrade-from" value={fromService} onChange={(e) => setFrom(e.target.value)} placeholder="e.g. Wash & Fold" />
          <datalist id="upgrade-from">{fromOptions.map((n) => <option key={n} value={n} />)}</datalist>
        </div>
        <div className="form-row">
          <label className="form-label">Upgrade to</label>
          <input className="form-input" list="upgrade-to" value={toService} onChange={(e) => setTo(e.target.value)} placeholder="e.g. Dry Cleaning" />
          <datalist id="upgrade-to">
            {['Wash & Iron', 'Dry Cleaning', ...toOptions].filter((v, i, a) => a.indexOf(v) === i).map((n) => <option key={n} value={n} />)}
          </datalist>
        </div>
        <div className="form-row">
          <label className="form-label">How many clothes <span className="ops-muted">(order has {maxCount})</span></label>
          <input className="form-input" type="number" min="1" max={maxCount} step="1" value={count} onChange={(e) => setCount(e.target.value)} />
        </div>
        <div className="form-row">
          <label className="form-label">Item type <span className="ops-muted">(optional, e.g. Shirts)</span></label>
          <input className="form-input" value={itemType} onChange={(e) => setItemType(e.target.value)} />
        </div>
        <div className="form-row">
          <label className="form-label">Note to customer <span className="ops-muted">(optional)</span></label>
          <input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Delicate fabric, upgraded on us" />
        </div>
        <div className="ops-muted" style={{ marginBottom: 12 }}>
          The bill does not change. The customer gets a notification and a pop-up in the app.
        </div>
        {error && <div className="form-error">{error}</div>}
        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : <ArrowUpCircle size={16} />} {editing ? 'Save upgrade' : 'Upgrade for free'}
        </button>
      </form>
    </Sheet>
  );
}

// Upgrades given on this order, with edit / remove while still allowed.
export function UpgradeList({ row, onUpgrade }) {
  const { notify } = useConsoleNotice();
  const upgrades = Array.isArray(row.order?.upgrades) ? row.order.upgrades : [];
  const allowed = canUpgradeOrder(row.orderStatus) && Boolean(onUpgrade);
  const [busyId, setBusyId] = useState(null);
  const [pendingRemove, setPendingRemove] = useState(null);
  useOverlayEscape(Boolean(pendingRemove), () => setPendingRemove(null));
  if (upgrades.length === 0 && !allowed) return null;

  const remove = (u) => {
    setPendingRemove(u);
  };

  const executeRemove = async () => {
    if (!pendingRemove) return;
    const u = pendingRemove;
    setPendingRemove(null);
    setBusyId(u.id);
    try {
      await upgradeB2cOrder(row.id, 'remove', { id: u.id });
    } catch (err) {
      notify.error(err, { title: 'Could not remove upgrade', action: 'B2CTab.UpgradeList.remove' });
    }
    setBusyId(null);
  };

  return (
    <div
      className="ops-upgrades"
      style={{
        margin: '8px 0',
        padding: '10px 12px',
        borderRadius: 10,
        background: 'var(--ck-surface-2)',
        border: '1px solid var(--ck-border)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ color: 'var(--ck-text)', display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5 }}>
          <span className="ck-dot ck-dot-violet" />
          <ArrowUpCircle size={14} style={{ color: 'var(--ck-violet)' }} /> Upgrades {upgrades.length > 0 && `(${upgrades.length})`}
        </strong>
        {allowed ? (
          <button type="button" className="chip" onClick={() => onUpgrade(row, null)}>
            <Plus size={12} /> Upgrade services
          </button>
        ) : (
          <span className="ops-muted" style={{ fontSize: 12 }}>Allowed only after pickup, before processing</span>
        )}
      </div>
      {upgrades.map((u) => (
        <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 13, color: 'var(--ck-text)' }}>
          <span style={{ flex: 1 }}>
            <strong>{u.count}{u.itemType ? ` ${u.itemType}` : ' clothes'}</strong>: {u.fromService} → <strong>{u.toService}</strong>
            {u.note && <span className="ops-muted"> · {u.note}</span>}
            <span className="ops-muted"> · {u.seenByUser ? 'seen' : 'not seen yet'}</span>
          </span>
          {allowed && (
            <>
              <button type="button" className="ck-icon-btn" title="Edit" onClick={() => onUpgrade(row, u)}><Pencil size={13} /></button>
              <button type="button" className="ck-icon-btn" title="Remove" disabled={busyId === u.id} onClick={() => remove(u)}>
                {busyId === u.id ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
              </button>
            </>
          )}
        </div>
      ))}
      {pendingRemove && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9720 }}>
          <div className="ck-overlay" onClick={() => setPendingRemove(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              Remove free upgrade?
            </div>
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                Remove upgrade “<strong style={{ color: 'var(--ck-text)' }}>{pendingRemove.count} → {pendingRemove.toService}</strong>”?
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setPendingRemove(null)}>Cancel</button>
                <button type="button" className="ck-btn-danger" onClick={executeRemove}>Remove</button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Which tab a B2C order sits in (imported from src/lib/orders.js). */

export const isClosedOrder = (status) => /deliver|complete|cancel/i.test(String(status || ''));

// Priority: rider app serves it first; the customer sees a pop-up and badge.
/** Rider's bag count against the store's, with one button to confirm receipt. */
export function ReceiptStrip({ row }) {
  const [open, setOpen] = useState(false);
  const [bags, setBags] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!row.pickedUp || row.isDelivered || isClosedOrder(row.orderStatus)) return null;

  const stateText = {
    pending: 'Picked up · Store confirmation pending',
    ok: 'Received at store',
    short: `${Math.abs(row.bagDiff)} bag${Math.abs(row.bagDiff) === 1 ? '' : 's'} missing`,
    extra: `${row.bagDiff} extra bag${row.bagDiff === 1 ? '' : 's'} at store`,
  }[row.receiptState];
  const tone = row.receiptState === 'ok' ? 'badge-sky' : row.receiptState === 'pending' ? 'badge-amber' : 'badge-red';
  const changing = !!row.receipt;

  const start = () => { setBags(row.receipt ? String(row.receipt.bags) : String(row.pickedBags || '')); setReason(''); setError(''); setOpen(true); };
  const save = async () => {
    setBusy(true); setError('');
    try { await saveStoreReceipt(row, bags, reason); setOpen(false); } catch (err) { setError(err.message); }
    setBusy(false);
  };

  return (
    <div className="ops-receipt">
      <div className="ops-receipt-line">
        <span className={`badge ${tone}`}>{stateText}</span>
        <span className="ops-muted">
          Rider: <strong>{row.pickedBags || '—'}</strong> bag{row.pickedBags === 1 ? '' : 's'}
          {row.receipt && <> · Store: <strong>{row.receipt.bags}</strong></>}
          {row.receipt?.by && <> · confirmed by {row.receipt.by}</>}
        </span>
        {!open && (
          <button type="button" className="btn-ghost" style={{ marginLeft: 'auto' }} onClick={start}>
            {changing ? 'Change count' : 'Confirm received'}
          </button>
        )}
      </div>
      {open && (
        <div className="ops-receipt-form">
          <label className="ops-muted" style={{ fontSize: 12 }}>Bags received at the store</label>
          <input className="form-input" type="number" min="0" max="50" value={bags} onChange={(e) => setBags(e.target.value)} style={{ width: 100 }} />
          {changing && (
            <input className="form-input" placeholder="Why is the count changing?" value={reason} onChange={(e) => setReason(e.target.value)} />
          )}
          {error && <div className="form-error">{error}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-action-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Confirm received'}</button>
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

