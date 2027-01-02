import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { jsPDF } from 'jspdf';
import { buildCustomerBillModel, renderCustomerBillPdf } from '../customerBillPdf.js';

const FIXED_NOW = Date.parse('2026-12-20T19:30:00+05:30');

test('Manager customerBillPdf handles buildB2cRow paid multi-service order', async () => {
  const row = {
    id: 'Qm3kT8sLwP2vX9aRb7Hc',
    customer: 'Priya Sharma',
    phone: '9876543210',
    orderStatus: 'Out for Delivery',
    payment: { isPaid: true, status: 'paid', methodLabel: 'Online', walletUsed: 50, amount: 970.5 },
    lines: [
      { name: 'Wash & Iron', group: 'wash_iron', isKg: true, kg: 4.5, rate: 89, amount: 400.5 },
      { name: 'Wash & Fold', group: 'wash_fold', isKg: true, kg: 2.0, rate: 59, amount: 118 },
      { name: 'Iron Saree', group: 'iron', isKg: false, qty: 2, rate: 49, amount: 98 },
    ],
    order: {
      id: 'Qm3kT8sLwP2vX9aRb7Hc',
      globalOrderNumber: 10461,
      createdAt: '2026-12-19T11:35:00+05:30',
      convenienceFee: 10,
      deliveryFee: 30,
      riderTip: 20,
      couponCode: 'SAVE75',
      couponDiscount: 75,
      walletAmountUsed: 50,
      totalCost: 970.5,
      winterOffer: { name: 'Winter offer', savedAmount: 59 },
      breakdown: {
        perKg: {
          items: [
            { name: 'Wash & Iron', weight: 4.5, rate: 89, amount: 400.5 },
            { name: 'Wash & Fold', weight: 2.0, rate: 59, amount: 118 },
            { name: 'Wash & Fold (Winter offer)', weight: 1.0, rate: 0, amount: 0, isFree: true },
          ],
        },
        perPiece: {
          items: [
            { name: 'Iron Saree', quantity: 2, rate: 49, amount: 98 },
            { name: 'Shirt (Instant)', quantity: 3, rate: 40, amount: 120 },
            { name: 'Blanket (Double)', quantity: 1, rate: 299, amount: 299 },
          ],
        },
      },
    },
  };
  const model = buildCustomerBillModel(row, { nowMs: FIXED_NOW });
  assert.equal(model.invoiceNo, '#X9ARB7HC');
  assert.equal(model.orderNo, '10461');
  assert.equal(model.paymentBadge.label, 'PAID');
  assert.equal(model.totalPayable, 970.5);
  assert.equal(model.washItems.length, 3);
  assert.equal(model.washItems[2].isFree, true);
  assert.equal(model.pieceItems.length, 3);

  const doc = await renderCustomerBillPdf(model, { jsPDFClass: jsPDF });
  const header = new TextDecoder().decode(new Uint8Array(doc.output('arraybuffer')).slice(0, 8));
  assert.ok(header.startsWith('%PDF-'));
});

test('Manager customerBillPdf handles plan-covered and employee-benefit orders', () => {
  const planModel = buildCustomerBillModel({
    id: 'u9bZVxLpRXWI7nyaruJ0',
    customer: 'Andes Test',
    phone: '8626076578',
    orderStatus: 'Delivered',
    payment: { isPaid: true, status: 'paid', methodLabel: 'Plan', amount: 0 },
    lines: [{ name: 'Saree', group: 'dry_clean', qty: 1, rate: 149, amount: 149 }],
    order: {
      id: 'u9bZVxLpRXWI7nyaruJ0',
      globalOrderNumber: 10452,
      createdAt: '2026-12-20T18:45:00+05:30',
      totalCost: 0,
      subscriptionOrder: true,
      subscriptionCover: { planName: 'Plus Pass', dryCleanPieces: 3, discount: 597 },
      breakdown: {
        perPiece: {
          items: [
            { name: 'Saree - Embroidery', quantity: 1, rate: 399, amount: 399 },
            { name: 'Top', quantity: 1, rate: 49, amount: 49 },
            { name: 'Saree', quantity: 1, rate: 149, amount: 149 },
          ],
        },
      },
    },
  }, { nowMs: FIXED_NOW });
  assert.equal(planModel.paymentBadge.label, 'NO AMOUNT DUE');
  assert.equal(planModel.totalPayable, 0);
  assert.equal(planModel.planLabel, 'Covered by your plan (Plus Pass): Dry cleaning x3:');

  const empModel = buildCustomerBillModel({
    id: 'empOrder9988',
    customer: 'Staff Member',
    orderStatus: 'Delivered',
    order: {
      id: 'empOrder9988',
      globalOrderNumber: 3901,
      isEmployeeBenefit: true,
      totalCost: 0,
      breakdown: { perKg: { items: [{ name: 'Wash & Fold', weight: 3, rate: 59, amount: 177 }] } },
    },
  }, { nowMs: FIXED_NOW });
  assert.equal(empModel.planLabel, 'Covered by Employee Benefit:');
  assert.equal(empModel.totalPayable, 0);
});

test('Manager customerBillPdf handles partial-paid split due and walk-in orders', () => {
  const partialModel = buildCustomerBillModel({
    id: 'walkin_555666',
    customer: 'Tanishq Sir',
    phone: '8626076578',
    orderStatus: 'Reached Laundry Facility',
    order: {
      id: 'walkin_555666',
      globalOrderNumber: 663701,
      totalCost: 500,
      amountPaid: 200,
      amountDue: 300,
      partialDeliveries: [{ bagIds: ['Q73W'], amountPaid: 200, amountLeft: 300 }],
      breakdown: { perKg: { items: [{ name: 'Wash & Iron', weight: 3, rate: 89, amount: 267 }] } },
    },
  }, { nowMs: FIXED_NOW });
  assert.equal(partialModel.paymentBadge.label, 'PARTIAL PAID');
  assert.equal(partialModel.isPartPaid, true);
});

test('OrderDetailsDrawer exposes Generate Bill (PDF) inside More menu for all roles', () => {
  const src = fs.readFileSync(path.resolve('src/components/Ops/OrderDetailsDrawer.jsx'), 'utf8');
  assert.ok(src.includes('Generate Bill (PDF)'));
  assert.ok(src.includes('downloadCustomerBillPdf'));
  const moreIdx = src.indexOf('ariaLabel="More order actions"');
  const billIdx = src.indexOf('Generate Bill (PDF)');
  assert.ok(moreIdx > -1 && billIdx > moreIdx);
});
