import React, { useEffect, useMemo, useState } from 'react';
import { arrayRemove, collection, doc, getDoc, getDocs, limit, query, serverTimestamp, writeBatch } from 'firebase/firestore';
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
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import OrderDetailsDrawer from './OrderDetailsDrawer';
import { CockpitSkeleton, SlideOverDrawer } from '../ui';
import { ReasonSheet } from './shared';
import {
  AssignRiderSheet,
  DelaySheet,
  EditDetailsSheet,
  EditPaymentSheet,
  EditSheet,
  PriorityConfirmSheet,
  RescheduleSheet,
  StatusSheet,
  TestOrderConfirmSheet,
  UpgradeSheet,
} from './B2CTab';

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
    getDocs(query(collection(db, 'riders'), limit(200)))
      .then((snap) => {
        if (!alive) return;
        const map = {};
        snap.docs.forEach((d) => {
          const data = d.data() || {};
          const entry = { id: d.id, name: data.name || data.fullName || data.displayName || '' };
          map[d.id] = entry;
          if (data.uid) map[String(data.uid)] = entry;
          if (data.riderId) map[String(data.riderId)] = entry;
        });
        setRidersByKey(map);
      })
      .catch(() => {});
    return () => { alive = false; };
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

  const handleMarkWalkInCollected = async (r) => {
    if (isViewer || collectingWalkIn || !r?.id) return;
    setCollectingWalkIn(true);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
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
      for (const bid of deliveredIds) {
        if (bid.includes('/')) continue;
        const bagRef = doc(db, 'jute_bags', bid);
        const snap = await getDoc(bagRef).catch(() => null);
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
      }
      for (const [sid, aliasSet] of slotRmMap.entries()) {
        const sRef = doc(db, 'dark_store_slots', sid);
        const sSnap = await getDoc(sRef).catch(() => null);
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
      }
      const walkInDue = Number(r.order?.amountDue || r.amountDue || 0);
      const walkInTotal = Number(r.order?.totalCost ?? r.order?.totalAmount ?? r.payment?.amount ?? 0);
      batch.set(doc(db, 'cartdetails', r.id), {
        status: 'delivered',
        zoneStatus: 'delivered',
        deliveredAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        deliveredBy: actorEmail,
        juteBagIds: [],
        deliveryJuteBagIds: [],
        readyBagIds: [],
        pendingJuteBagIds: [],
        partialDeliveryReady: false,
        bags: [],
        ...(deliveredIds.length > 0 ? { deliveredJuteBagIds: deliveredIds } : {}),
        ...(walkInDue > 0 ? {
          paymentStatus: 'completed',
          paymentDoneOnDelivery: true,
          isPaid: true,
          amountPaid: Math.round(walkInTotal * 100) / 100,
          amountDue: 0,
          ...(r.order?.partialBill && typeof r.order.partialBill === 'object' ? { 'partialBill.laterPaidAt': serverTimestamp() } : {}),
        } : {}),
      }, { merge: true });
      await batch.commit();
      logManagerActivity(db, auth, {
        action: 'walkin_collected',
        details: `Marked walk-in order #${r.globalOrderNumber || r.id.slice(-6)} collected`,
        metadata: { orderId: r.id },
      });
      notify.success('Walk-in marked collected');
    } catch (err) {
      notify.error(err, { title: 'Could not mark walk-in collected', action: 'GlobalOrderDetailsHost.walkInCollected' });
    } finally {
      setCollectingWalkIn(false);
    }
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
      />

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
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails', { isAdmin, isDeveloper })}
        />
      )}
    </>
  );
}
