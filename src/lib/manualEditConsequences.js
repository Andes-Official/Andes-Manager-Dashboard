const fmtInr = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return '₹0';
  return `₹${Math.round(num * 100) / 100}`;
};

const normStatus = (v) => String(v || '').trim().toLowerCase().replace(/_/g, ' ');
const fmtStatus = (v) => {
  const s = normStatus(v);
  if (!s) return '—';
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
};

const isPaidStatus = (v) => ['paid', 'completed', 'success', 'captured'].includes(normStatus(v));
const isDeliveredStatus = (v) => ['delivered', 'delivered at next door', 'completed'].includes(normStatus(v));
const isCancelledStatus = (v) => normStatus(v).includes('cancel');

const STAGE_ORDER = {
  pending: 0,
  confirmed: 1,
  'pickup partner on the way': 2,
  'order picked up': 3,
  'reached laundry facility': 4,
  'in progress': 4,
  washing: 4,
  ironing: 4,
  'ready for delivery': 5,
  ready: 5,
  'delivery partner on the way': 6,
  'out for delivery': 6,
  delivered: 7,
  'delivered at next door': 7,
  completed: 7,
};

function severityOf(consequences) {
  if (consequences.some((c) => c.tone === 'danger')) return 'danger';
  if (consequences.some((c) => c.tone === 'warn')) return 'warn';
  return 'info';
}

function pushDiff(diffs, label, from, to) {
  const f = from === undefined || from === null || from === '' ? '—' : String(from);
  const t = to === undefined || to === null || to === '' ? '—' : String(to);
  if (f === t) return;
  diffs.push({ label, from: f, to: t });
}

export function analyzeOrderManualEditConsequences({
  beforeOrder = {},
  draft = {},
  context = 'order',
} = {}) {
  const b = beforeOrder || {};
  const d = draft || {};
  const diffs = [];
  const consequences = [];

  const beforeAmt = Number(b.totalCost ?? b.totalAmount ?? b.amount ?? b.finalAmount ?? 0) || 0;
  const hasDraftAmt = d.amount !== undefined || d.totalCost !== undefined || d.totalAmount !== undefined;
  const afterAmt = hasDraftAmt
    ? Number(d.totalCost ?? d.totalAmount ?? d.amount ?? beforeAmt) || 0
    : beforeAmt;
  const amtChanged = hasDraftAmt && Math.abs(afterAmt - beforeAmt) >= 0.01;
  const manualTotalOn = d.manualAmountOverride === true || (d.manualAmountOverride !== false && b.manualAmountOverride === true);
  const enablingManualTotal = d.manualAmountOverride === true && b.manualAmountOverride !== true;

  if (amtChanged || enablingManualTotal) {
    if (amtChanged) pushDiff(diffs, 'Order Total', fmtInr(beforeAmt), fmtInr(afterAmt));
    if (enablingManualTotal) pushDiff(diffs, 'Total Override', 'Auto-calculated', 'Manual lock');
    consequences.push({
      tone: afterAmt === 0 || enablingManualTotal ? 'danger' : 'warn',
      title: manualTotalOn || enablingManualTotal
        ? 'Bill total gets locked by manual override'
        : 'Order total changes immediately across portals',
      detail: manualTotalOn || enablingManualTotal
        ? `Automatic item/weight recalculations will not overwrite ${fmtInr(afterAmt)} until the override is turned off. Revenue, reconciliation, and what the customer/rider sees as due update right away.`
        : `Updates revenue reports, reconciliation, and the payable amount shown to the rider and customer to ${fmtInr(afterAmt)}.`,
    });
  }

  const beforeDelFee = Number(b.deliveryFee ?? b.deliveryCharge ?? 0) || 0;
  const hasDraftDelFee = d.deliveryFee !== undefined;
  const afterDelFee = hasDraftDelFee ? Number(d.deliveryFee) || 0 : beforeDelFee;
  const delFeeChanged = hasDraftDelFee && Math.abs(afterDelFee - beforeDelFee) >= 0.01;
  const enablingManualDel = d.deliveryFeeManuallyOverridden === true && b.deliveryFeeManuallyOverridden !== true;
  if (delFeeChanged || enablingManualDel) {
    if (delFeeChanged) pushDiff(diffs, 'Delivery Fee', fmtInr(beforeDelFee), fmtInr(afterDelFee));
    if (enablingManualDel) pushDiff(diffs, 'Delivery Fee Override', 'Policy-driven', 'Manual lock');
    consequences.push({
      tone: 'warn',
      title: 'Bypasses dynamic delivery fee policy',
      detail: `Locks delivery fee at ${fmtInr(afterDelFee)} for this order, ignoring the standard free-delivery thresholds (₹300 regular / ₹149 Andes Pass).`,
    });
  }

  const beforePayStatus = normStatus(b.paymentStatus || (b.isPaid || b.paymentDoneOnDelivery ? 'paid' : 'pending'));
  const hasDraftPayStatus = d.paymentStatus !== undefined;
  const afterPayStatus = hasDraftPayStatus ? normStatus(d.paymentStatus) : beforePayStatus;
  const wasPaid = isPaidStatus(beforePayStatus);
  const willBePaid = isPaidStatus(afterPayStatus);
  const payStatusChanged = hasDraftPayStatus && wasPaid !== willBePaid;

  if (payStatusChanged && willBePaid) {
    const gatewayId = String(d.paymentId ?? b.paymentId ?? '').trim();
    pushDiff(diffs, 'Payment Status', fmtStatus(beforePayStatus), fmtStatus(afterPayStatus));
    consequences.push({
      tone: gatewayId ? 'warn' : 'danger',
      title: 'Marks order paid and stops collection',
      detail: gatewayId
        ? 'Sets collectible due to ₹0, counts this order as collected in Revenue & Reconciliation, and stops the rider from asking for payment.'
        : 'No gateway payment ID is attached, so this records a manual settlement with no automated PhonePe/Zoho receipt. Due becomes ₹0 and the rider will not collect on delivery.',
    });
  } else if (payStatusChanged && wasPaid && !willBePaid) {
    pushDiff(diffs, 'Payment Status', fmtStatus(beforePayStatus), fmtStatus(afterPayStatus));
    consequences.push({
      tone: 'danger',
      title: 'Reopens order as unpaid due',
      detail: 'Removes this order from collected revenue, puts the balance back into due reconciliation, and prompts the rider/store to collect payment again.',
    });
  }

  const beforeMethod = normStatus(b.paymentMethodOnDelivery || b.paymentMethod || '');
  const hasDraftMethod = d.paymentMethod !== undefined;
  const afterMethod = hasDraftMethod ? normStatus(d.paymentMethod) : beforeMethod;
  if (hasDraftMethod && afterMethod && beforeMethod !== afterMethod) {
    pushDiff(diffs, 'Payment Method', fmtStatus(beforeMethod), fmtStatus(afterMethod));
    consequences.push({
      tone: 'info',
      title: 'Shifts settlement ledger bucket only',
      detail: `Reclassifies payment tracking from ${fmtStatus(beforeMethod)} to ${fmtStatus(afterMethod)}. This does not automatically debit or refund any customer wallet or payment gateway.`,
    });
  }

  const itemsChanged = Boolean(d.itemsChanged);
  const beforeWeight = Number(b.clothesWeightKg ?? b.weight ?? 0) || 0;
  const afterWeight = d.weight !== undefined ? Number(d.weight) || 0 : beforeWeight;
  const weightChanged = d.weight !== undefined && Math.abs(afterWeight - beforeWeight) >= 0.01;
  const beforePieces = Number(b.clothesCount ?? b.clothes ?? b.totalPieces ?? b.items ?? 0) || 0;
  const afterPieces = d.items !== undefined ? Number(d.items) || 0 : beforePieces;
  const piecesChanged = d.items !== undefined && afterPieces !== beforePieces;

  if (itemsChanged || weightChanged || piecesChanged) {
    if (weightChanged) pushDiff(diffs, 'Weight', `${beforeWeight} kg`, `${afterWeight} kg`);
    if (piecesChanged) pushDiff(diffs, 'Pieces', `${beforePieces} pcs`, `${afterPieces} pcs`);
    if (itemsChanged && !weightChanged && !piecesChanged) pushDiff(diffs, 'Order Items', 'Previous items', 'Edited items');

    consequences.push({
      tone: manualTotalOn && !amtChanged ? 'danger' : 'warn',
      title: manualTotalOn && !amtChanged
        ? 'Manual total lock will keep the old bill'
        : 'Updates items across all apps and bags',
      detail: manualTotalOn && !amtChanged
        ? `Items/weight will sync to Manager, Store, Rider, and Customer apps, but the locked manual total (${fmtInr(afterAmt)}) will not auto-recalculate unless you turn off manual override.`
        : 'Syncs updated lines and piece/weight counts across Manager, Store, Rider, and Customer apps, refreshes linked jute bags, and may change free-delivery threshold or plan quota usage.',
    });
  }

  const beforeStatus = normStatus(b.status || b.orderStatus || 'pending');
  const hasDraftStatus = d.status !== undefined;
  const afterStatus = hasDraftStatus ? normStatus(d.status) : beforeStatus;
  if (hasDraftStatus && afterStatus && beforeStatus !== afterStatus) {
    pushDiff(diffs, 'Order Status', fmtStatus(beforeStatus), fmtStatus(afterStatus));
    if (isDeliveredStatus(afterStatus) && !isDeliveredStatus(beforeStatus)) {
      const stillUnpaid = !willBePaid && afterAmt > 0;
      consequences.push({
        tone: 'danger',
        title: stillUnpaid ? 'Bypasses OTP delivery and stays unpaid' : 'Bypasses rider OTP/proof delivery',
        detail: stillUnpaid
          ? `Marks delivered without rider OTP/proof, releases linked jute bags back to Unassigned, and leaves ${fmtInr(afterAmt)} in Delivered-but-Unpaid reconciliation.`
          : 'Marks delivered without rider OTP/proof and releases linked jute bags back to Unassigned.',
      });
    } else if (isCancelledStatus(afterStatus) && !isCancelledStatus(beforeStatus)) {
      consequences.push({
        tone: 'danger',
        title: 'Stops dispatch without auto-refund',
        detail: 'Stops pickup/delivery dispatch and releases linked bags. Any gateway or wallet refund must be issued separately.',
      });
    } else if (isCancelledStatus(beforeStatus) && !isCancelledStatus(afterStatus)) {
      consequences.push({
        tone: 'danger',
        title: 'Reopens a cancelled order',
        detail: 'Brings the order back into active queues without reversing any refund that was already issued.',
      });
    } else {
      const prevRank = STAGE_ORDER[beforeStatus];
      const nextRank = STAGE_ORDER[afterStatus];
      if (prevRank !== undefined && nextRank !== undefined && nextRank < prevRank) {
        consequences.push({
          tone: 'warn',
          title: 'Moves customer tracking backward',
          detail: 'The customer app stepper moves back to an earlier stage, and linked bags or rider assignments may need manual review.',
        });
      } else {
        consequences.push({
          tone: 'info',
          title: 'Updates live tracking immediately',
          detail: `Changes the status visible to customers, riders, and store staff to ${fmtStatus(afterStatus)}.`,
        });
      }
    }
  }

  const pickupDateChanged = d.pickupDate !== undefined && String(d.pickupDate || '') !== String(b.pickupDate || '');
  const dropDateChanged = d.dropDate !== undefined && String(d.dropDate || '') !== String(b.dropDate || '');
  if (pickupDateChanged || dropDateChanged) {
    if (pickupDateChanged) pushDiff(diffs, 'Pickup Date', b.pickupDate || '—', d.pickupDate || '—');
    if (dropDateChanged) pushDiff(diffs, 'Delivery Date', b.dropDate || '—', d.dropDate || '—');
    consequences.push({
      tone: 'warn',
      title: 'Moves active stop on rider routes',
      detail: 'Updates customer pickup/delivery dates and shifts the active task on assigned riders’ route lists immediately.',
    });
  }

  if (d.settleDueOnly && Number(d.dueAmount) > 0) {
    pushDiff(diffs, 'Remaining Due', fmtInr(d.dueAmount), '₹0 (Paid)');
    consequences.push({
      tone: 'warn',
      title: 'Settles remaining split balance',
      detail: `Records ${fmtInr(d.dueAmount)} as collected via ${fmtStatus(d.paymentMethod || 'upi')} without altering the order total, and clears due from reconciliation.`,
    });
  }

  const hasChanges = diffs.length > 0 || consequences.length > 0;
  const severity = severityOf(consequences);
  const titleMap = {
    payment: 'Confirm Manual Payment Override',
    status: 'Confirm Manual Status Override',
    items: 'Confirm Manual Items & Bill Override',
    schedule: 'Confirm Manual Schedule Change',
    order: 'Confirm Manual Override',
  };
  return {
    hasChanges,
    severity,
    title: titleMap[context] || 'Confirm Manual Override',
    headline: hasChanges
      ? `Review what these ${diffs.length || 1} manual change${diffs.length === 1 ? '' : 's'} will affect before saving.`
      : 'No manual changes detected.',
    diffs,
    consequences,
  };
}
