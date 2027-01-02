import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { arrayRemove, doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  auth,
  cancelOrderAsManager,
  db,
  fetchOrderAuditEvents,
  fetchPricesCatalog,
  fetchServiceCategories,
  saveB2cVerification,
  subscribeSingleB2cOrder,
} from '../../firebase';
import { buildB2cRow } from '../../lib/orders';
import { logManagerActivity } from '../../lib/staffActivityLog';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import OrderDetailsDrawer from './OrderDetailsDrawer';
import ManualDeliveryPaymentModal from './ManualDeliveryPaymentModal';
import { computeManualDeliveryPaymentPatch, getManualDeliveryDueState } from '../../lib/manualDeliveryPayment';
import { downloadCustomerBillPdf } from '../../lib/customerBillPdf';
import { CockpitSkeleton, SlideOverDrawer } from '../ui';
import { ReasonSheet } from './shared';
import { subscribeSharedRiders } from '../../lib/liveCollections';

const AssignRiderSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.AssignRiderSheet })));
const DelaySheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.DelaySheet })));
const EditDetailsSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.EditDetailsSheet })));
const EditPaymentSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.EditPaymentSheet })));
const EditSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.EditSheet })));
const PriorityConfirmSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.PriorityConfirmSheet })));
const RescheduleSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.RescheduleSheet })));
const StatusSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.StatusSheet })));
const TestOrderConfirmSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.TestOrderConfirmSheet })));
const UpgradeSheet = lazyWithRetry(() => import('./OrderActionSheets').then((m) => ({ default: m.UpgradeSheet })));

/**
 * Single global live-updating Order Details drawer + action sheets.
 * Guarantees uniform OrderDetailsDrawer UX across All Orders, Placed, Picked Up,
 * Delivered, Walk-Ins, Subscriptions, Dispatch, Delays & Holds, and Customer Drawer.
 */
export default function GlobalOrderDetailsHost({
  target = null, // { id, row? }
  onClose,
  onManageBags,
  onOpenCustomer,
  onOpenRider,
  onOpenBag,
  onOpenOrderEditor,
  showRawPhone = false,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
}) {
  const { notify } = useConsoleNotice();
  const orderId = String(target?.id || target?.row?.id || '').trim();
  const initialRow = target?.row || null;

  const [liveOrder, setLiveOrder] = useState(null);
  const [liveVer, setLiveVer] = useState(undefined);
  const [loadingOrder, setLoadingOrder] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [categoriesMap, setCategoriesMap] = useState({});
  const [pricesCatalog, setPricesCatalog] = useState({});
  const [ridersByKey, setRidersByKey] = useState({});
  const [auditEvents, setAuditEvents] = useState({ bagEvents: [], staffEvents: [] });
  const [loadingAudit, setLoadingAudit] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [collectingWalkIn, setCollectingWalkIn] = useState(false);
  const [walkInPayModal, setWalkInPayModal] = useState(null); // { row, dueState }
  const [editing, setEditing] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const [upgrading, setUpgrading] = useState(null);
  const [rescheduling, setRescheduling] = useState(null);
  const [delaying, setDelaying] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [editingDetails, setEditingDetails] = useState(null);
  const [changingStatus, setChangingStatus] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [togglingPriority, setTogglingPriority] = useState(null);
  const [togglingTest, setTogglingTest] = useState(null);

  useEffect(() => {
    let alive = true;
    fetchServiceCategories().then((c) => { if (alive) setCategoriesMap(c || {}); }).catch(() => {});
    fetchPricesCatalog().then((p) => { if (alive) setPricesCatalog(p || {}); }).catch(() => {});
    const unsubRiders = subscribeSharedRiders(
      (payload) => { if (alive) setRidersByKey(payload?.byKey || {}); },
      () => {},
    );
    return () => { alive = false; unsubRiders(); };
  }, []);

  useEffect(() => {
    setEditing(null);
    setEditingPayment(null);
    setUpgrading(null);
    setRescheduling(null);
    setDelaying(null);
    setAssigning(null);
    setEditingDetails(null);
    setChangingStatus(null);
    setCancelling(null);
    setTogglingPriority(null);
    setTogglingTest(null);

    if (!orderId) {
      setLiveOrder(null);
      setLiveVer(undefined);
      setLoadingOrder(false);
      setLoadError('');
      setAuditEvents({ bagEvents: [], staffEvents: [] });
      setLoadingAudit(false);
      return undefined;
    }
    setLiveOrder(null);
    setLiveVer(undefined);
    setLoadingOrder(true);
    setLoadError('');
    let alive = true;
    const unsub = subscribeSingleB2cOrder(orderId, {
      onOrder: (ord) => {
        if (!alive) return;
        setLiveOrder(ord);
        setLoadingOrder(false);
        if (!ord) setLoadError('Order not found or may have been deleted.');
      },
      onVerification: (ver) => { if (alive) setLiveVer(ver); },
      onError: (err) => {
        if (!alive) return;
        setLoadingOrder(false);
        setLoadError(err?.message || 'Could not load order details.');
      },
    });
    setLoadingAudit(true);
    fetchOrderAuditEvents(orderId)
      .then((res) => { if (alive) setAuditEvents(res || { bagEvents: [], staffEvents: [] }); })
      .catch(() => { if (alive) setAuditEvents({ bagEvents: [], staffEvents: [] }); })
      .finally(() => { if (alive) setLoadingAudit(false); });
    return () => {
      alive = false;
      try { unsub?.(); } catch { /* ignore */ }
    };
  }, [orderId]);

  const row = useMemo(() => {
    if (!orderId) return null;
    if (liveOrder) {
      return buildB2cRow(
        liveOrder,
        liveVer !== undefined ? liveVer : initialRow?.verification,
        categoriesMap,
      );
    }
    return initialRow || null;
  }, [orderId, liveOrder, liveVer, initialRow, categoriesMap]);

  if (!orderId) return null;

  if (!row) {
    return (
      <SlideOverDrawer
        open={true}
        onClose={onClose}
        title={loadingOrder ? 'Loading order…' : 'Order unavailable'}
        subtitle={`ID: ${orderId}`}
        widthClass="max-w-[640px]"
        zIndex={9400}
      >
        {loadingOrder ? (
          <CockpitSkeleton variant="cards" rows={4} />
        ) : (
          <div style={{ padding: '24px 8px', color: 'var(--ck-text-dim)', fontSize: 13 }}>
            {loadError || 'This order could not be loaded.'}
          </div>
        )}
      </SlideOverDrawer>
    );
  }

  const handleVerify = async (r) => {
    if (isViewer || verifying) return;
    setVerifying(true);
    try {
      await saveB2cVerification(r, 'verify', { lines: r.lines, pricesCatalog, preservePricing: true });
      notify.success('Order verified');
    } catch (err) {
      notify.error(err, { title: 'Could not verify order', action: 'GlobalOrderDetailsHost.verify' });
    } finally {
      setVerifying(false);
    }
  };

  const executeMarkWalkInCollected = async (r, paymentChoice = null) => {
    if (isViewer || collectingWalkIn || !r?.id) return;
    setCollectingWalkIn(true);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const actorName = auth.currentUser?.displayName || actorEmail;
      const actorUid = auth.currentUser?.uid || '';
      const actorRole = isDeveloper ? 'developer' : isAdmin ? 'admin' : 'manager';
      const batch = writeBatch(db);
      const rawBags = Array.isArray(r.order?.bags) ? r.order.bags : [];
      const deliveredIds = [...new Set([
        ...(Array.isArray(r.order?.deliveredJuteBagIds) ? r.order.deliveredJuteBagIds : []),
        ...(Array.isArray(r.order?.juteBagIds) ? r.order.juteBagIds : []),
        ...(Array.isArray(r.order?.deliveryJuteBagIds) ? r.order.deliveryJuteBagIds : []),
        ...(Array.isArray(r.order?.readyBagIds) ? r.order.readyBagIds : []),
        ...rawBags.map((b) => (typeof b === 'string' ? b : (b?.id || b?.bagId || b?.bag_id))).filter(Boolean),
      ].map((x) => String(x).trim()).filter(Boolean))];

      const slotRmMap = new Map();
      const validBids = deliveredIds.filter((bid) => !bid.includes('/'));
      const bagSnaps = await Promise.all(
        validBids.map((bid) => getDoc(doc(db, 'jute_bags', bid)).catch(() => null)),
      );
      validBids.forEach((bid, idx) => {
        const bagRef = doc(db, 'jute_bags', bid);
        const snap = bagSnaps[idx];
        const bData = snap?.exists() ? snap.data() : {};
        const aliases = [bid, bData?.short_code, bData?.pending_short_code]
          .map((x) => String(x || '').trim())
          .filter(Boolean);
        for (const sField of [bData?.slot_id, bData?.conflict_slot_id]) {
          const sid = String(sField || '').trim();
          if (sid && !sid.includes('/')) {
            if (!slotRmMap.has(sid)) slotRmMap.set(sid, new Set());
            aliases.forEach((a) => slotRmMap.get(sid).add(a));
          }
        }
        batch.set(bagRef, {
          status: 'unassigned',
          bag_stage: null,
          slot_id: null,
          current_order_id: null,
          current_collection: null,
          current_customer_name: null,
          current_customer_phone: null,
          order_global_number: null,
          order_number: null,
          globalOrderNumber: null,
          current_service: null,
          service_lane: null,
          cloth_count: null,
          cloth_count_verified: false,
          verified_cloth_count: null,
          weight_kg: null,
          order_items_summary: null,
          order_total_pieces: null,
          order_total_kg: null,
          service_breakdown: null,
          bag_notes: null,
          latest_bag_note: null,
          area_zone: null,
          conflict_flag: false,
          conflict_reason: null,
          conflict_slot_id: null,
          awaiting_crate_return: false,
          delivery_rack_override: null,
          delivery_rack_override_by: null,
          lane_overridden_by_manager: false,
          updated_at: serverTimestamp(),
          updated_by: actorEmail,
        }, { merge: true });
      });
      const slotEntries = [...slotRmMap.entries()];
      const slotSnaps = await Promise.all(
        slotEntries.map(([sid]) => getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null)),
      );
      slotEntries.forEach(([sid, aliasSet], idx) => {
        const sRef = doc(db, 'dark_store_slots', sid);
        const sSnap = slotSnaps[idx];
        if (sSnap?.exists()) {
          const cur = Array.isArray(sSnap.data()?.bagIds) ? sSnap.data().bagIds : [];
          const next = cur.filter((id) => !aliasSet.has(String(id || '').trim()));
          batch.set(sRef, {
            bagIds: next,
            usedUnits: next.length,
            updatedAt: serverTimestamp(),
          }, { merge: true });
        } else {
          batch.set(sRef, {
            bagIds: arrayRemove(...aliasSet),
            updatedAt: serverTimestamp(),
          }, { merge: true });
        }
      });
      const payPatch = computeManualDeliveryPaymentPatch(
        r.order || {},
        paymentChoice || {},
        { email: actorEmail, name: actorName, uid: actorUid, role: actorRole },
        { source: 'manager_dashboard', timestampFactory: () => serverTimestamp() },
      );
      batch.set(doc(db, 'cartdetails', r.id), {
        status: 'delivered',
        zoneStatus: 'delivered',
        deliveredAt: serverTimestamp(),
        deliveredMarkedAt: serverTimestamp(),
        deliveryCompletedAt: serverTimestamp(),
        deliveredReason: 'walkin_collected',
        updatedAt: serverTimestamp(),
        deliveredBy: actorEmail,
        juteBagIds: [],
        deliveryJuteBagIds: [],
        readyBagIds: [],
        pendingJuteBagIds: [],
        partialDeliveryReady: false,
        bags: [],
        ...(deliveredIds.length > 0 ? { deliveredJuteBagIds: deliveredIds } : {}),
        ...payPatch,
      }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'walkin_collected',
        details: `Marked walk-in order #${r.globalOrderNumber || r.id.slice(-6)} collected${paymentChoice?.outcome ? ` · Payment: ${paymentChoice.outcome}${paymentChoice.dueReason ? ` (${paymentChoice.dueReason})` : ''}` : ''}`,
        metadata: { orderId: r.id, paymentOutcome: paymentChoice?.outcome || null },
      });
      setWalkInPayModal(null);
      notify.success('Walk-in marked collected');
    } catch (err) {
      notify.error(err, { title: 'Could not mark walk-in collected', action: 'GlobalOrderDetailsHost.walkInCollected' });
    } finally {
      setCollectingWalkIn(false);
    }
  };

  const handleMarkWalkInCollected = async (r) => {
    if (isViewer || collectingWalkIn || !r?.id) return;
    const dueState = getManualDeliveryDueState(r.order || {}, r.verification);
    if (dueState.requiresPaymentPrompt) {
      setWalkInPayModal({ row: r, dueState });
      return;
    }
    await executeMarkWalkInCollected(r, null);
  };

  return (
    <>
      <OrderDetailsDrawer
        row={row}
        ridersByKey={ridersByKey}
        bagEvents={auditEvents.bagEvents}
        staffEvents={auditEvents.staffEvents}
        loadingAudit={loadingAudit}
        showRawPhone={showRawPhone}
        isAdmin={isAdmin}
        isDeveloper={isDeveloper}
        isViewer={isViewer}
        onClose={onClose}
        onVerify={handleVerify}
        verifying={verifying}
        onMarkWalkInCollected={handleMarkWalkInCollected}
        collectingWalkIn={collectingWalkIn}
        onEdit={(r) => setEditing(r)}
        onEditPayment={(r) => setEditingPayment(r)}
        onEditDetails={(r) => setEditingDetails(r)}
        onAssign={(r) => setAssigning(r)}
        onManageBags={onManageBags ? (r) => { onClose?.(); onManageBags(r); } : undefined}
        onReschedule={(r) => setRescheduling(r)}
        onChangeStatus={(r) => setChangingStatus(r)}
        onDelay={(r) => setDelaying(r)}
        onUpgrade={(r, upgrade) => setUpgrading({ id: r.id, upgrade })}
        onTogglePriority={(r) => setTogglingPriority(r)}
        onToggleTestOrder={(r) => setTogglingTest(r)}
        onCancel={(r) => setCancelling(r)}
        onOpenCustomer={(cust) => {
          onClose?.();
          onOpenCustomer?.(cust);
        }}
        onOpenRider={(rider) => {
          onClose?.();
          onOpenRider?.(rider);
        }}
        onOpenBag={(bag) => {
          onClose?.();
          onOpenBag?.(bag);
        }}
        onOpenOrderEditor={(r) => {
          onClose?.();
          onOpenOrderEditor?.(r?.id || r);
        }}
        onGenerateBill={async (r) => {
          try {
            const res = await downloadCustomerBillPdf(r);
            notify.success(`Bill PDF downloaded (${res?.filename || 'invoice.pdf'})`);
          } catch (err) {
            notify.error(err, { title: 'Could not generate bill PDF', action: 'GlobalOrderDetailsHost.generateBill' });
          }
        }}
      />

      <Suspense fallback={null}>
        {editing && (
          <EditSheet
            row={row}
            pricesCatalog={pricesCatalog}
            onClose={() => setEditing(null)}
          />
        )}
        {upgrading && (
          <UpgradeSheet
            row={row}
            editing={upgrading.upgrade}
            pricesCatalog={pricesCatalog}
            onClose={() => setUpgrading(null)}
          />
        )}
        {editingPayment && (
          <EditPaymentSheet row={row} onClose={() => setEditingPayment(null)} />
        )}
        {rescheduling && (
          <RescheduleSheet row={row} onClose={() => setRescheduling(null)} />
        )}
        {changingStatus && (
          <StatusSheet row={row} onClose={() => setChangingStatus(null)} />
        )}
        {assigning && (
          <AssignRiderSheet row={row} onClose={() => setAssigning(null)} />
        )}
        {editingDetails && (
          <EditDetailsSheet row={row} onClose={() => setEditingDetails(null)} />
        )}
        {delaying && (
          <DelaySheet row={row} onClose={() => setDelaying(null)} />
        )}
        {togglingPriority && (
          <PriorityConfirmSheet row={row} onClose={() => setTogglingPriority(null)} />
        )}
        {togglingTest && (
          <TestOrderConfirmSheet row={row} onClose={() => setTogglingTest(null)} />
        )}
      </Suspense>
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails', { isAdmin, isDeveloper })}
        />
      )}
      <ManualDeliveryPaymentModal
        open={Boolean(walkInPayModal)}
        orderLabel={`#${walkInPayModal?.row?.globalOrderNumber || String(walkInPayModal?.row?.id || '').slice(-6).toUpperCase()}`}
        customerName={walkInPayModal?.row?.customer || ''}
        dueState={walkInPayModal?.dueState || null}
        defaultOutcome="upi"
        submitting={collectingWalkIn}
        title="Confirm walk-in payment before marking collected"
        confirmLabel="Confirm & Mark Collected"
        onClose={() => setWalkInPayModal(null)}
        onConfirm={(choice) => executeMarkWalkInCollected(walkInPayModal.row, choice)}
      />
    </>
  );
}
