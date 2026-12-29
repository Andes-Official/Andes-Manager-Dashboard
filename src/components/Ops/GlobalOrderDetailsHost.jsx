import React, { useEffect, useMemo, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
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
import { ReasonSheet } from './shared';
import {
  AssignRiderSheet,
  DelaySheet,
  EditDetailsSheet,
  EditPaymentSheet,
  EditSheet,
  RescheduleSheet,
  StatusSheet,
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
  isViewer = false,
}) {
  const { notify } = useConsoleNotice();
  const orderId = String(target?.id || target?.row?.id || '').trim();
  const initialRow = target?.row || null;

  const [liveOrder, setLiveOrder] = useState(null);
  const [liveVer, setLiveVer] = useState(undefined);
  const [categoriesMap, setCategoriesMap] = useState({});
  const [pricesCatalog, setPricesCatalog] = useState({});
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

  useEffect(() => {
    fetchServiceCategories().then((c) => setCategoriesMap(c || {})).catch(() => {});
    fetchPricesCatalog().then((p) => setPricesCatalog(p || {})).catch(() => {});
  }, []);

  useEffect(() => {
    if (!orderId) {
      setLiveOrder(null);
      setLiveVer(undefined);
      setAuditEvents({ bagEvents: [], staffEvents: [] });
      setLoadingAudit(false);
      return undefined;
    }
    setLiveOrder(null);
    setLiveVer(undefined);
    let alive = true;
    const unsub = subscribeSingleB2cOrder(orderId, {
      onOrder: (ord) => { if (alive) setLiveOrder(ord); },
      onVerification: (ver) => { if (alive) setLiveVer(ver); },
      onError: () => {},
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

  if (!orderId || !row) return null;

  const handleVerify = async (r) => {
    if (verifying) return;
    setVerifying(true);
    try {
      await saveB2cVerification(r, 'verify', { lines: r.lines });
      notify.success('Order verified');
    } catch (err) {
      notify.error(err, { title: 'Could not verify order', action: 'GlobalOrderDetailsHost.verify' });
    } finally {
      setVerifying(false);
    }
  };

  const handleMarkWalkInCollected = async (r) => {
    if (collectingWalkIn || !r?.id) return;
    setCollectingWalkIn(true);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const batch = writeBatch(db);
      const rawBags = Array.isArray(r.order?.bags) ? r.order.bags : [];
      const deliveredIds = [...new Set([
        ...(Array.isArray(r.order?.deliveredJuteBagIds) ? r.order.deliveredJuteBagIds : []),
        ...(Array.isArray(r.order?.juteBagIds) ? r.order.juteBagIds : []),
        ...rawBags.map((b) => b?.id || b?.bagId).filter(Boolean),
      ])];
      for (const bid of deliveredIds) {
        batch.set(doc(db, 'jute_bags', String(bid)), {
          status: 'unassigned',
          bag_stage: '',
          slot_id: null,
          current_order_id: null,
          current_collection: null,
          current_customer_name: null,
          updated_at: serverTimestamp(),
          updated_by: actorEmail,
        }, { merge: true });
      }
      batch.set(doc(db, 'cartdetails', r.id), {
        status: 'delivered',
        zoneStatus: 'delivered',
        deliveredAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        deliveredBy: actorEmail,
        ...(deliveredIds.length > 0 ? { deliveredJuteBagIds: deliveredIds } : {}),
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
        onManageBags={onManageBags ? (r) => onManageBags(r) : undefined}
        onReschedule={(r) => setRescheduling(r)}
        onChangeStatus={(r) => setChangingStatus(r)}
        onDelay={(r) => setDelaying(r)}
        onUpgrade={(r, upgrade) => setUpgrading({ id: r.id, upgrade })}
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
      {cancelling && (
        <ReasonSheet
          title={`Cancel ${cancelling.customer}'s order`}
          confirmLabel="Cancel order"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => cancelOrderAsManager(cancelling.id, reason, 'cartdetails', { isAdmin })}
        />
      )}
    </>
  );
}
