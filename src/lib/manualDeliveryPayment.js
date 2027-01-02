/**
 * Pure helpers for the mandatory manual "Mark Delivered" payment confirmation gate.
 * Ensures every manual delivery write stamps accurate actor metadata so backend
 * order_audit triggers never misattribute manager edits to a stale rider.
 */

export const DELIVERY_PAYMENT_OUTCOMES = [
  { id: 'upi', label: 'Collected via UPI', tone: 'ok', short: 'UPI paid' },
  { id: 'online', label: 'Collected via Online', tone: 'ok', short: 'Online paid' },
  { id: 'wallet', label: 'Collected via Wallet', tone: 'ok', short: 'Wallet paid' },
  { id: 'plan_covered', label: 'Covered by Plan / Pass', tone: 'violet', short: 'Plan covered' },
  { id: 'employee_benefit', label: 'Employee Benefit', tone: 'blue', short: 'Employee Benefit' },
  { id: 'still_due', label: 'Still Due (Pay Later)', tone: 'warn', short: 'Delivered unpaid' },
];

export const STILL_DUE_REASON_PRESETS = [
  'Customer will pay later on UPI',
  'Pay-later / credit approved',
  'Billing mismatch under review',
  'Part-delivered earlier, settling after check',
];

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Computes whether a manual delivery action must pause and ask staff how payment was handled.
 */
export function getManualDeliveryDueState(order = {}, verification = null) {
  if (!order || typeof order !== 'object') {
    return { requiresPaymentPrompt: false, total: 0, paid: 0, due: 0, isPaid: false, isCovered: false, isSubOrPass: false };
  }
  const isEmployeeBenefit = Boolean(
    order.isEmployeeBenefit === true
    || order.employeeBenefit === true
    || order.isUnlimitedBenefit === true
    || order.subscriptionCover?.isEmployeeBenefit === true
    || order.subscriptionCover?.unlimited === true
    || order.breakdown?.subscription?.employeeBenefit === true
    || order.breakdown?.subscription?.unlimited === true
    || String(order.subscriptionPlanId || order.subscriptionCover?.planId || '').toLowerCase() === 'soc_employee_benefit'
    || String(order.subscriptionPlanId || order.subscriptionCover?.planId || '').toLowerCase().startsWith('emp_'),
  );
  const isSubApplied = Boolean(
    order.usesSubscription === true
    || safeNum(order.subscriptionCover?.discount) > 0
    || safeNum(order.breakdown?.subscription?.discount) > 0
    || order.source === 'subscription_form'
    || String(order.type || '').toLowerCase() === 'subscription',
  );
  const isSubOrder = isSubApplied || order.subscriptionOrder === true || order.isSubscriptionOrder === true;
  const hasPass = Boolean(
    order.passApplied
    || order.andesPassApplied
    || order.hasAndesPass
    || order.passPlanId
    || safeNum(order.passSteamIroningDiscount) > 0,
  );

  const payStatus = String(verification?.payment?.status ?? order.paymentStatus ?? '').toLowerCase().trim();
  const isMarkedPaid = Boolean(
    order.isPaid === true
    || verification?.payment?.isPaid === true
    || payStatus === 'paid'
    || payStatus === 'completed'
    || payStatus === 'success',
  );

  const totalRaw = Math.max(
    safeNum(verification?.payment?.amount),
    safeNum(order.totalCost),
    safeNum(order.totalAmount),
    safeNum(order.payableAmount),
    safeNum(order.finalAmount),
    safeNum(order.breakdown?.total),
  );
  const total = Math.round(totalRaw);
  const partialBill = order.partialBill && typeof order.partialBill === 'object' ? order.partialBill : null;
  const explicitDue = safeNum(
    order.amountDue
    ?? order.remainingDueAmount
    ?? partialBill?.laterAmount
    ?? verification?.payment?.amountDue,
  );
  const paidRaw = safeNum(
    order.manualPaidAmount > 0
      ? order.manualPaidAmount
      : (order.amountPaid ?? partialBill?.paidAmount ?? verification?.payment?.amountPaid ?? (isMarkedPaid ? total : 0)),
  );
  const paid = Math.round(Math.max(0, paidRaw));
  const computedDue = explicitDue > 0
    ? Math.round(explicitDue)
    : (isMarkedPaid ? 0 : Math.max(0, total - paid));

  const isCovered = (isEmployeeBenefit || isSubApplied) && computedDue <= 0;
  const requiresPaymentPrompt = computedDue > 0 && !isCovered;

  return {
    requiresPaymentPrompt,
    total,
    paid,
    due: computedDue,
    isPaid: isMarkedPaid && computedDue <= 0,
    isCovered,
    isEmployeeBenefit,
    isSubOrPass: isSubOrder || hasPass,
    isSubApplied,
    hasPass,
  };
}

/**
 * Validates the staff payment confirmation selection before writing to Firestore.
 */
export function validateManualDeliveryPaymentChoice(choice = {}, dueState = null) {
  const outcome = String(choice?.outcome || '').trim().toLowerCase();
  const valid = DELIVERY_PAYMENT_OUTCOMES.some((o) => o.id === outcome);
  if (!valid) {
    return { ok: false, error: 'Select how payment was handled before marking delivered.' };
  }
  const dueReason = String(choice?.dueReason || '').trim();
  if (outcome === 'still_due' && dueReason.length < 3) {
    return { ok: false, error: 'Enter or select a short reason why this order is delivered unpaid.' };
  }
  if (outcome === 'still_due' && dueState && safeNum(dueState.due) <= 0) {
    return { ok: false, error: 'No unpaid balance found to keep due.' };
  }
  return { ok: true, error: '' };
}

/**
 * Builds the canonical Firestore patch for manual delivery payment + actor attribution.
 * Note: callers supply `timestampFactory` (defaulting to ISO string for pure tests, or
 * Firestore `serverTimestamp()` at runtime).
 */
export function computeManualDeliveryPaymentPatch(
  order = {},
  choice = {},
  actor = {},
  { source = 'manager_dashboard', timestampFactory = () => new Date().toISOString() } = {},
) {
  const actorEmail = String(actor?.email || actor?.name || 'staff').trim();
  const actorName = String(actor?.name || actor?.displayName || actor?.email || 'Store staff').trim();
  const actorUid = String(actor?.uid || '').trim();
  const actorRole = String(actor?.role || 'manager').trim().toLowerCase();

  const dueState = getManualDeliveryDueState(order);
  const outcome = String(choice?.outcome || '').trim().toLowerCase();
  const note = String(choice?.note || '').trim();
  const dueReason = String(choice?.dueReason || note || '').trim();
  const nowVal = timestampFactory();

  const actorPatch = {
    lastEditedBy: actorEmail,
    lastEditedByName: actorName,
    lastEditedByRole: actorRole,
    lastEditedVia: source,
    lastEditedAt: nowVal,
    deliveredMarkedBy: actorName,
    deliveredMarkedByEmail: actorEmail,
    deliveredMarkedByUid: actorUid,
    deliveredMarkedByRole: actorRole,
    updatedBy: actorEmail,
  };

  if (!outcome) {
    return actorPatch;
  }

  const labelInfo = DELIVERY_PAYMENT_OUTCOMES.find((o) => o.id === outcome);
  const outcomeLabel = labelInfo?.label || outcome;

  if (outcome === 'upi' || outcome === 'online' || outcome === 'wallet') {
    const settledTotal = dueState.total > 0 ? dueState.total : dueState.due;
    return {
      ...actorPatch,
      paymentStatus: 'completed',
      isPaid: true,
      paymentDoneOnDelivery: true,
      paymentMethod: outcome,
      amountPaid: settledTotal,
      amountDue: 0,
      remainingDueAmount: 0,
      paymentCollectedBy: actorEmail,
      paymentCollectedByName: actorName,
      paymentCollectedAt: nowVal,
      paymentResolution: outcome,
      paymentResolutionNote: note || `${outcomeLabel} (confirmed on manual delivery by ${actorName})`,
      deliveredUnpaidConfirmed: false,
      ...(order?.partialBill && typeof order.partialBill === 'object'
        ? {
            partialBill: {
              ...order.partialBill,
              laterAmount: 0,
              laterPaidAt: nowVal,
            },
          }
        : {}),
    };
  }

  if (outcome === 'plan_covered' || outcome === 'employee_benefit') {
    const isEmp = outcome === 'employee_benefit';
    return {
      ...actorPatch,
      paymentStatus: 'completed',
      isPaid: true,
      usesSubscription: true,
      subscriptionOrder: true,
      ...(isEmp ? { isEmployeeBenefit: true, employeeBenefit: true } : {}),
      amountPaid: 0,
      amountDue: 0,
      remainingDueAmount: 0,
      totalAmount: 0,
      totalCost: 0,
      paymentMethod: outcome,
      paymentResolution: outcome,
      paymentResolutionNote: note || `${outcomeLabel} (confirmed on manual delivery by ${actorName})`,
      deliveredUnpaidConfirmed: false,
    };
  }

  if (outcome === 'still_due') {
    return {
      ...actorPatch,
      paymentStatus: 'pending',
      isPaid: false,
      deliveredUnpaidConfirmed: true,
      deliveredUnpaidConfirmedBy: actorEmail,
      deliveredUnpaidConfirmedByName: actorName,
      deliveredUnpaidConfirmedAt: nowVal,
      deliveredUnpaidReason: dueReason,
      paymentResolution: 'still_due',
      paymentResolutionNote: `Delivered unpaid: ${dueReason}`,
    };
  }

  return actorPatch;
}
