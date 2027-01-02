import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOrderActivityTimeline,
  buildOrderBagLifecycleSummary,
  classifyOrderCoverage,
  computeCanonicalOrderBill,
  extractExtraServicesSummary,
  getCanonicalPaymentPill,
  humanizeAuditSummary,
  isEmployeeBenefitOrder,
} from '../orders.js';
import {
  computeManualDeliveryPaymentPatch,
  getManualDeliveryDueState,
  validateManualDeliveryPaymentChoice,
} from '../manualDeliveryPayment.js';
import { buildAdminSubscriberUrl, getAdminPortalOrigin } from '../portalEnv.js';

test('Aryan Gupta #283169: Employee Benefit is distinguished from paid Plan Covered', () => {
  const row = {
    id: 'manual_user_app_1798653737446_8jttb',
    globalOrderNumber: '283169',
    customer: 'Aryan Gupta',
    payment: { status: 'paid', isPaid: true, amount: 0, methodLabel: 'UPI' },
    lines: [{ name: 'Apron', group: 'dry_clean', qty: 1, amount: 49 }, { name: 'Bathrobe', group: 'dry_clean', qty: 1, amount: 99 }],
    order: {
      subscriptionOrder: true,
      usesSubscription: true,
      totalCost: 0,
      subscriptionCover: { planId: 'soc_employee_benefit', discount: 148, label: 'Employee Benefit', unlimited: true },
      breakdown: { perPiece: { subtotal: 148 }, subscription: { employeeBenefit: true, discount: 148, unlimited: true }, total: 0 },
    },
  };

  assert.equal(isEmployeeBenefitOrder(row), true);
  const pill = getCanonicalPaymentPill(row);
  assert.equal(pill.label, 'Employee Benefit');
  assert.equal(pill.tone, 'blue');
  assert.notEqual(pill.label, 'Plan Covered');
  const bill = computeCanonicalOrderBill(row);
  assert.equal(bill.isEmployeeBenefit, true);
  assert.equal(bill.planDiscount, 148);
  assert.equal(bill.hasSubtotalMismatch, false);
});

test('Andes Pass badge surfaces inside Payments column even when stacked with subscription', () => {
  const regularPassRow = {
    id: 'pass_1',
    payment: { status: 'paid', isPaid: true, amount: 210, methodLabel: 'UPI' },
    order: {
      passApplied: true,
      passPlanId: 'andes_pass_49',
      passSteamIroningDiscount: 20,
      deliveryFee: 0,
      totalCost: 210,
    },
  };
  const pill1 = getCanonicalPaymentPill(regularPassRow);
  assert.equal(pill1.label, 'UPI Paid');
  assert.ok(pill1.passBadge);
  assert.equal(pill1.passBadge.label, 'Andes Pass');
  assert.match(pill1.passBadge.detail, /149/);

  const stackedRow = {
    id: 'stacked_1',
    payment: { status: 'pending', isPaid: false, amount: 90, methodLabel: 'UPI' },
    order: {
      subscriptionOrder: true,
      usesSubscription: true,
      passApplied: true,
      totalCost: 90,
      subscriptionCover: { discount: 150 },
    },
  };
  const pill2 = getCanonicalPaymentPill(stackedRow);
  assert.equal(pill2.label, 'Plan + Due ₹90');
  assert.ok(pill2.passBadge);
  assert.equal(pill2.passBadge.label, 'Andes Pass');
});

test('Ajit #3826: subscriptionOrder without usesSubscription clearly explains why ₹200 is due', () => {
  const row = {
    id: '3LTfx2PQgX4VFhNAG1Qr',
    globalOrderNumber: '3826',
    customer: 'Ajit',
    payment: { status: 'pending', isPaid: false, amount: 200, methodLabel: 'UPI' },
    lines: [{ name: 'Only Iron', group: 'iron', qty: 20, amount: 200 }],
    order: {
      subscriptionOrder: true,
      totalCost: 200,
      deliveryFee: 0,
      breakdown: { perPiece: { subtotal: 200 }, subscription: null, total: 200 },
    },
  };

  const cov = classifyOrderCoverage(row, { due: 200, itemsSubtotal: 200 });
  assert.equal(cov.kind, 'subscriber_regular');
  assert.equal(cov.isPlanApplied, false);
  assert.match(cov.dueReason, /plan cover was not applied/i);
  const pill = getCanonicalPaymentPill(row);
  assert.equal(pill.label, 'Sub · Due ₹200');
  assert.equal(pill.tone, 'warn');
});

test('Geetanjali #3788: surfaces post-booking rider extraServices and suppresses false mismatch warning', () => {
  const row = {
    id: 'manual_user_app_1798631208196_wzbds',
    globalOrderNumber: '3788',
    customer: 'Geetanjali Hattiangadi',
    payment: { status: 'pending', isPaid: false, amount: 85, methodLabel: 'UPI' },
    lines: [
      { name: 'Only Iron', group: 'iron', qty: 1, amount: 10 },
      { name: 'Dry Cleaning', group: 'dry_clean', qty: 1, amount: 49 },
    ],
    order: {
      subscriptionOrder: true,
      usesSubscription: true,
      totalCost: 85,
      totalAmount: 0,
      deliveryFee: 0,
      breakdown: { perPiece: { subtotal: 59 }, total: 0, calculatedAt: 1798639530 },
      extraServices: [
        { name: 'Door Mat_regular', qty: 1, price: 85, amount: 85, addedAt: 1798639580 },
        { name: 'Iron_regular', qty: 21, price: 10, amount: 0, addedAt: 1798639658 },
      ],
    },
  };

  const extras = extractExtraServicesSummary(row.order);
  assert.equal(extras.length, 2);
  assert.equal(extras[0].name, 'Door Mat');
  assert.equal(extras[0].amount, 85);

  const bill = computeCanonicalOrderBill(row);
  assert.equal(bill.hasSubtotalMismatch, false);
  assert.match(bill.dueReason, /Door Mat/i);
  const pill = getCanonicalPaymentPill(row);
  assert.equal(pill.label, 'Plan + Due ₹85');
});

test('Haresh Sabnani #3769: explains delivery-only charge on subscriber order without false mismatch', () => {
  const row = {
    id: 'qfspv7Su93evcPpqoO8j',
    globalOrderNumber: '3769',
    customer: 'Haresh Sabnani',
    payment: { status: 'pending', isPaid: false, amount: 30, methodLabel: 'UPI' },
    lines: [{ name: 'Shirt/Pant', group: 'dry_clean', qty: 4, amount: 236 }],
    order: {
      subscriptionOrder: true,
      deliveryFee: 30,
      totalAmount: 30,
      totalCost: 30,
      breakdown: { perPiece: { subtotal: 879 }, total: 909, subscription: null },
    },
  };

  const bill = computeCanonicalOrderBill(row);
  assert.equal(bill.deliveryFee, 30);
  assert.equal(bill.hasSubtotalMismatch, false);
  assert.match(bill.dueReason, /₹30 delivery fee/i);
  assert.match(bill.deliveryFeeReason, /₹30 delivery fee/i);
});

test('Rohan #3747: partial plan cover reconciles discount and remaining due', () => {
  const row = {
    id: 'rohan_3747',
    payment: { status: 'pending', isPaid: false, amount: 521, methodLabel: 'UPI' },
    order: {
      subscriptionOrder: true,
      usesSubscription: true,
      totalCost: 521,
      subscriptionCover: { discount: 275, piecesLeft: { dry_cleaning: 5, iron: 32 } },
      breakdown: { perPiece: { subtotal: 796 }, subscription: { discount: 275 }, total: 521 },
    },
  };
  const bill = computeCanonicalOrderBill(row);
  assert.equal(bill.planDiscount, 275);
  assert.match(bill.dueReason, /Plan covered ₹275/i);
  assert.deepEqual(bill.coverage.piecesLeft, { dry_cleaning: 5, iron: 32 });
});

test('Shaurya Phade #3775 regression: manual_rack_inspection blames Manager, fixes stale rider audit, humanizes JSON, tracks bags & status', () => {
  const row = {
    id: 'shaurya_3775',
    globalOrderNumber: '3775',
    customer: 'Shaurya Phade',
    isDelivered: true,
    orderStatus: 'delivered',
    payment: { status: 'pending', isPaid: false, amount: 384, methodLabel: 'UPI' },
    order: {
      createdAt: 1798500000000,
      pickedUpAt: 1798503600000,
      reachedStoreAt: 1798507200000,
      deliveredAt: 1798600000000,
      deliveredMarkedBy: 'Prathmesh Birajdar',
      deliveredReason: 'manual_rack_inspection',
      deliveryRiderName: 'Neeraj Kanojiya',
      pickupRiderName: 'Neeraj Kanojiya',
      juteBagIds: [],
      deliveredJuteBagIds: ['BAG1', 'BAG2'],
      receivedJuteBagIds: ['BAG1', 'BAG2', 'BAG3'],
    },
  };

  const bagEvents = [
    { id: 'b1', event: 'bag_assigned', bag_code: 'BAG1', slot_id: 'R1', timestamp: 1798507500000 },
    { id: 'b2', event: 'bag_assigned', bag_code: 'BAG2', slot_id: 'R2', timestamp: 1798507600000 },
    { id: 'b3', event: 'bag_released', bag_code: 'BAG3', reason: 'Moved bag', timestamp: 1798510000000 },
    { id: 'b4', event: 'marked_delivered_from_rack', bag_code: 'BAG1', timestamp: 1798600001000 },
  ];
  const staffEvents = [
    {
      id: 'st_real',
      action: 'dark_store_order_marked_delivered',
      details: 'Marked Order #3775 delivered from rack inspection',
      byName: 'Prathmesh Birajdar',
      byRole: 'manager',
      atMs: 1798600000000,
    },
    {
      id: 'st_stale_rider',
      action: 'order_edited',
      details: 'status: ready -> delivered · Service Breakdown (— -> {"dry_clean":{"kg":0,"qty":0},"iron":{"kg":0,"qty":11}})',
      byName: 'Neeraj Kanojiya',
      byRole: 'rider',
      atMs: 1798600004000, // 4s later, stale rider attribution!
    },
  ];

  const lifecycle = buildOrderBagLifecycleSummary(row, bagEvents);
  assert.equal(lifecycle.totalEverAssigned, 3);
  assert.equal(lifecycle.activeCount, 0);
  assert.equal(lifecycle.releasedCount, 3);

  const timeline = buildOrderActivityTimeline(row, { bagEvents, staffEvents });
  const deliveredEv = timeline.find((ev) => ev.id === 'milestone_delivered');
  assert.ok(deliveredEv);
  assert.equal(deliveredEv.actorRole, 'Manager');
  assert.equal(deliveredEv.actorLabel, 'Prathmesh Birajdar');
  assert.match(deliveredEv.detail, /rack release/i);
  assert.equal(deliveredEv.statusAtEvent, 'Delivered');
  assert.equal(deliveredEv.activeBagsCount, 0);

  // Stale rider order_edited colliding within ±15s with delivery must NOT appear as Rider!
  const staleRiderEv = timeline.find((ev) => ev.id === 'st_stale_rider' || (ev.actorRole === 'Rider' && /delivered/i.test(ev.detail)));
  assert.equal(staleRiderEv, undefined);

  // Every event carries statusAtEvent and activeBagsCount
  for (const ev of timeline) {
    assert.ok(typeof ev.statusAtEvent === 'string' && ev.statusAtEvent.length > 0);
    assert.ok(typeof ev.activeBagsCount === 'number' && ev.activeBagsCount >= 0);
  }
});

test('humanizeAuditSummary strips raw JSON blobs, truncated Unicode diffs, and camelCase fields', () => {
  const out = humanizeAuditSummary(
    'zoneStatus updated · Service Breakdown (— -> {"dry_clean":{"kg":0,"qty":0},"wash_fold":{"kg":3.5,"qty":8}}) · manual_rack_inspection',
  );
  assert.doesNotMatch(out, /\{|\}/);
  assert.match(out, /Wash & Fold 3\.5 kg, 8 pcs/i);
  assert.match(out, /Manual rack release/i);
  assert.match(out, /Zone status/i);

  const trunc = humanizeAuditSummary(
    'Edited #3775: Service Breakdown (— → {"dry_clean":updated,"only_iron":{"kg":…)',
  );
  assert.doesNotMatch(trunc, /\{|\}|"only_iron"/);
  assert.match(trunc, /Service breakdown updated/i);

  const perKg = humanizeAuditSummary(
    'Edited #3775: Per-Kg Details (— → {"Wash & Fold":{"count":19,"weight":6.5}}), Weight (kg) (— → 6.5)',
  );
  assert.doesNotMatch(perKg, /\{|\}/);
  assert.match(perKg, /Per-kg details: Wash & Fold 6\.5 kg, 19 pcs/i);
});

test('timeline transitions Status (order picked up → reached laundry facility) and hides raw 28-char UIDs', () => {
  const row = {
    id: 'shaurya_uid_test',
    globalOrderNumber: '3775',
    isDelivered: true,
    orderStatus: 'delivered',
    order: {
      createdAt: 1798500000000,
      pickedUpAt: 1798503600000,
      deliveredAt: 1798600000000,
      deliveredMarkedBy: 'Prathmesh Birajdar',
      deliveredReason: 'manual_rack_inspection',
      pickupRiderId: 'jDUhVNatnVX0wIFZDyeAtW9Hdjf1',
      pickupRiderName: 'Neeraj Kanojiya',
    },
  };
  const bagEvents = [
    { id: 'bg1', event: 'marked_delivered_from_rack', bag_code: '3KCY', actor_id: 'Of1v4eR95FPRZ6PUENIoYDwPlHp2', timestamp: 1798600001000 },
    { id: 'bg2', event: 'dropped_at_store', bag_code: '3KCY', actor_id: 'jDUhVNatnVX0wIFZDyeAtW9Hdjf1', timestamp: 1798507000000 },
    { id: 'bg3', event: 'delivery_rack_corrected', bag_code: '3KCY', actor_id: 'gPb4aPN4SLhXlq0alCostLd6C0h2', timestamp: 1798510000000 },
  ];
  const staffEvents = [
    {
      id: 'st_store',
      action: 'order_edited',
      details: 'Edited #3775: Status (order picked up → reached laundry facility)',
      byName: 'Neeraj Kanojiya',
      byRole: 'rider',
      atMs: 1798507200000,
    },
  ];
  const tl = buildOrderActivityTimeline(row, { bagEvents, staffEvents });
  const atStoreEv = tl.find((e) => e.id === 'staff_st_store');
  assert.equal(atStoreEv?.statusAtEvent, 'At Store');
  assert.equal(atStoreEv?.statusTransition, 'Picked Up → At Store');

  const delBag = tl.find((e) => e.id === 'bag_bg1');
  assert.equal(delBag?.actorLabel, 'Prathmesh Birajdar');
  const dropBag = tl.find((e) => e.id === 'bag_bg2');
  assert.equal(dropBag?.actorLabel, 'Neeraj Kanojiya');
  const corrBag = tl.find((e) => e.id === 'bag_bg3');
  assert.equal(corrBag?.actorLabel, 'Store floor');
});

test('manual delivery payment gate enforces unpaid confirmation and always stamps lastEditedBy*', () => {
  const unpaidOrder = { totalCost: 384, isPaid: false, paymentStatus: 'pending' };
  const dueState = getManualDeliveryDueState(unpaidOrder);
  assert.equal(dueState.requiresPaymentPrompt, true);
  assert.equal(dueState.due, 384);

  // Validation blocks missing outcome or short still_due reason
  assert.equal(validateManualDeliveryPaymentChoice({}, dueState).ok, false);
  assert.equal(validateManualDeliveryPaymentChoice({ outcome: 'still_due', dueReason: 'no' }, dueState).ok, false);
  assert.equal(validateManualDeliveryPaymentChoice({ outcome: 'still_due', dueReason: 'Customer will pay later on UPI' }, dueState).ok, true);

  const actor = { email: 'prathmesh@andes.co.in', name: 'Prathmesh Birajdar', uid: 'u1', role: 'manager' };

  const upiPatch = computeManualDeliveryPaymentPatch(unpaidOrder, { outcome: 'upi' }, actor);
  assert.equal(upiPatch.isPaid, true);
  assert.equal(upiPatch.paymentMethod, 'upi');
  assert.equal(upiPatch.amountDue, 0);
  assert.equal(upiPatch.amountPaid, 384);
  assert.equal(upiPatch.lastEditedBy, 'prathmesh@andes.co.in');
  assert.equal(upiPatch.lastEditedByName, 'Prathmesh Birajdar');
  assert.equal(upiPatch.lastEditedByRole, 'manager');
  assert.equal(upiPatch.lastEditedVia, 'manager_dashboard');

  const empPatch = computeManualDeliveryPaymentPatch(unpaidOrder, { outcome: 'employee_benefit' }, actor);
  assert.equal(empPatch.isEmployeeBenefit, true);
  assert.equal(empPatch.totalCost, 0);
  assert.equal(empPatch.amountDue, 0);

  const duePatch = computeManualDeliveryPaymentPatch(unpaidOrder, { outcome: 'still_due', dueReason: 'Pay-later approved' }, actor);
  assert.equal(duePatch.isPaid, false);
  assert.equal(duePatch.deliveredUnpaidConfirmed, true);
  assert.equal(duePatch.deliveredUnpaidReason, 'Pay-later approved');
  assert.equal(duePatch.lastEditedBy, 'prathmesh@andes.co.in');
});

test('portalEnv resolves preview vs production Admin backlink URLs', () => {
  assert.equal(getAdminPortalOrigin('preview.manager.andes.co.in'), 'https://preview.admin.andes.co.in');
  assert.equal(getAdminPortalOrigin('manager.andes.co.in'), 'https://admin.andes.co.in');
  assert.equal(
    buildAdminSubscriberUrl({ uid: 'u123' }, 'preview.manager.andes.co.in'),
    'https://preview.admin.andes.co.in/admin/subscriptions?section=subscribers&customer=u123',
  );
  assert.equal(
    buildAdminSubscriberUrl({ uid: 'u456', isPass: true }, 'manager.andes.co.in'),
    'https://admin.andes.co.in/admin/analytics?tab=memberships&customer=u456',
  );
});
