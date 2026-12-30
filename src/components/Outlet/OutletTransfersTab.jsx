import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  Hammer,
  Lock,
  PackagePlus,
  Plus,
  QrCode,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import {
  createStoreTransferBatch,
  db,
  subscribeOutletShelf,
  subscribeStoreTransfers,
  updateStoreTransferBatch,
} from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { parseBagCode } from '../../lib/darkStore';
import { formatIst24h, formatIstTime24h } from '../../lib/timeFormat';
import { CockpitSkeleton, SlideOverDrawer, SlidingTabs, StatusPill } from '../ui';
import {
  generateNextTransferId,
  getOrderAmount,
  getOrderBagCodes,
  getOrderCustomerName,
  getOrderNumberLabel,
  logOutletActivity,
  normalizeTransferBags,
  resolveOrderPaymentMeta,
  subscribeOutletOrders,
} from './outletHelpers';

const RESPONSIVE_CSS = `
.ol-tr-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
  gap: 12px;
}
@media (max-width: 520px) {
  .ol-tr-list {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;

export default function OutletTransfersTab({
  activeStore,
  user,
  isViewer = false,
  onNavigate,
}) {
  const { notify } = useConsoleNotice();
  const storeId = activeStore?.id || 'bhugaon-outlet';
  const isComingSoon = Boolean(activeStore?.isComingSoon || activeStore?.status === 'coming_soon');
  const launchDateLabel = activeStore?.launchDateLabel || activeStore?.launchDate || '15 Jan 2027';

  const [batches, setBatches] = useState([]);
  const [shelfSlots, setShelfSlots] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dirTab, setDirTab] = useState('all'); // 'all' | 'outbound' | 'inbound'

  // Active drawer batch
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const [verifyScan, setVerifyScan] = useState('');
  const [verifyFeedback, setVerifyFeedback] = useState(null);
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [newBagInDrawer, setNewBagInDrawer] = useState('');
  const verifyInputRef = useRef(null);

  // Create Batch Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createDirection, setCreateDirection] = useState('outbound_to_kothrud');
  const [createBatchId, setCreateBatchId] = useState('');
  const [createDriver, setCreateDriver] = useState('');
  const [createWeight, setCreateWeight] = useState('');
  const [createNotes, setCreateNotes] = useState('');
  const [createBagInput, setCreateBagInput] = useState('');
  const [createOrderInput, setCreateOrderInput] = useState('');
  const [createBagItems, setCreateBagItems] = useState([]);
  const [createError, setCreateError] = useState('');
  const [createSaving, setCreateSaving] = useState(false);

  useOverlayEscape(createOpen && !createSaving, () => setCreateOpen(false));

  useEffect(() => {
    setLoading(true);
    const unsubs = [
      subscribeStoreTransfers(storeId, (rows) => {
        setBatches(rows);
        setLoading(false);
      }),
      subscribeOutletShelf(storeId, setShelfSlots),
      subscribeOutletOrders(storeId, setOrders),
    ];
    return () => unsubs.forEach((fn) => fn?.());
  }, [storeId]);

  const selectedBatch = useMemo(
    () => batches.find((b) => b.id === selectedBatchId) || null,
    [batches, selectedBatchId],
  );

  // Index orders by bag code and order id/number for instant enrichment on inbound shelving
  const orderIndex = useMemo(() => {
    const byBag = new Map();
    const byOrder = new Map();
    for (const o of orders) {
      byOrder.set(String(o.id), o);
      if (o.globalOrderNumber != null) {
        byOrder.set(String(o.globalOrderNumber), o);
        byOrder.set(`#${o.globalOrderNumber}`, o);
      }
      for (const bc of getOrderBagCodes(o)) {
        if (!byBag.has(bc)) byBag.set(bc, o);
      }
    }
    return { byBag, byOrder };
  }, [orders]);

  const counts = useMemo(() => {
    let outbound = 0;
    let inbound = 0;
    for (const b of batches) {
      if (String(b.direction || '').toLowerCase() === 'inbound_from_kothrud') inbound += 1;
      else outbound += 1;
    }
    return { all: batches.length, outbound, inbound };
  }, [batches]);

  const filteredBatches = useMemo(() => {
    if (dirTab === 'all') return batches;
    return batches.filter((b) => {
      const isIn = String(b.direction || '').toLowerCase() === 'inbound_from_kothrud';
      return dirTab === 'inbound' ? isIn : !isIn;
    });
  }, [batches, dirTab]);

  const freeShelfSlots = useMemo(
    () => shelfSlots.filter((s) => !s.occupied && s.status !== 'ready'),
    [shelfSlots],
  );

  const openCreateModal = (direction = 'outbound_to_kothrud') => {
    setCreateDirection(direction);
    setCreateBatchId(generateNextTransferId(direction, batches));
    setCreateDriver('');
    setCreateWeight('');
    setCreateNotes('');
    setCreateBagInput('');
    setCreateOrderInput('');
    setCreateBagItems([]);
    setCreateError('');
    setCreateOpen(true);
  };

  const handleDirectionChange = (nextDir) => {
    setCreateDirection(nextDir);
    setCreateBatchId(generateNextTransferId(nextDir, batches));
  };

  const addCreateBagItem = () => {
    const cleanBag = parseBagCode(createBagInput).toUpperCase();
    if (!cleanBag) return;
    if (createBagItems.some((it) => it.bagCode === cleanBag)) {
      setCreateError(`Bag ${cleanBag} is already in this manifest.`);
      return;
    }
    const matchedOrder =
      orderIndex.byOrder.get(createOrderInput.trim())
      || orderIndex.byOrder.get(createOrderInput.trim().replace(/^#/, ''))
      || orderIndex.byBag.get(cleanBag)
      || null;
    const payMeta = matchedOrder ? resolveOrderPaymentMeta(matchedOrder) : null;

    setCreateBagItems((prev) => [
      ...prev,
      {
        bagCode: cleanBag,
        orderNumber: createOrderInput.trim() || (matchedOrder ? getOrderNumberLabel(matchedOrder) : ''),
        orderId: matchedOrder?.id || '',
        customerName: matchedOrder ? getOrderCustomerName(matchedOrder) : '',
        amount: matchedOrder ? getOrderAmount(matchedOrder) : 0,
        paymentStatus: payMeta ? (payMeta.paid ? 'paid' : 'unpaid') : 'unpaid',
        verified: false,
        verifiedAtMs: 0,
        verifiedBy: '',
        shelvedSlot: '',
      },
    ]);
    setCreateBagInput('');
    setCreateOrderInput('');
    setCreateError('');
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    setCreateError('');
    const cleanId = String(createBatchId || '').trim().toUpperCase();
    if (!cleanId) {
      setCreateError('Batch ID is required.');
      return;
    }
    if (createBagItems.length === 0) {
      setCreateError('Scan or add at least one bag QR to the manifest.');
      return;
    }
    const isInbound = createDirection === 'inbound_from_kothrud';
    setCreateSaving(true);
    try {
      const created = await createStoreTransferBatch({
        batchId: cleanId,
        fromStoreId: isInbound ? 'kothrud-dark-store' : storeId,
        toStoreId: isInbound ? storeId : 'kothrud-dark-store',
        storeId,
        direction: createDirection,
        status: 'draft',
        driverName: createDriver.trim(),
        totalWeightKg: createWeight !== '' ? Math.max(0, Number(createWeight) || 0) : 0,
        notes: createNotes.trim(),
        bagCodes: createBagItems.map((it) => it.bagCode),
        orderIds: createBagItems.map((it) => it.orderId || it.orderNumber).filter(Boolean),
        bagItems: createBagItems,
        verifiedBagCodes: [],
      });
      setCreateOpen(false);
      setSelectedBatchId(created.id);
      notify.success(`Transfer batch ${cleanId} created`, {
        message: `${createBagItems.length} bag(s) queued for ${isInbound ? 'inbound' : 'outbound'} manifest.`,
      });
    } catch (err) {
      setCreateError(err?.message || 'Failed to create transfer batch.');
      notify.error(err, { action: 'outlet_transfers.create_batch', title: 'Failed to create transfer batch' });
    } finally {
      setCreateSaving(false);
    }
  };

  // Focus scan verify input when drawer opens
  useEffect(() => {
    if (!selectedBatchId) return undefined;
    setVerifyScan('');
    setVerifyFeedback(null);
    const t = window.setTimeout(() => verifyInputRef.current?.focus(), 200);
    return () => window.clearTimeout(t);
  }, [selectedBatchId]);

  const persistBagItems = async (batch, nextItems) => {
    const verifiedCodes = nextItems.filter((it) => it.verified).map((it) => it.bagCode);
    await updateStoreTransferBatch(batch.id, {
      bagItems: nextItems,
      bagCodes: nextItems.map((it) => it.bagCode),
      orderIds: nextItems.map((it) => it.orderId || it.orderNumber).filter(Boolean),
      verifiedBagCodes: verifiedCodes,
    });
  };

  const handleToggleVerifyBag = async (batch, bagCode) => {
    if (!batch || drawerBusy || isViewer || batch.locked) return;
    const items = normalizeTransferBags(batch);
    const next = items.map((it) => {
      if (it.bagCode !== bagCode) return it;
      const nowVerified = !it.verified;
      return {
        ...it,
        verified: nowVerified,
        verifiedAtMs: nowVerified ? Date.now() : 0,
        verifiedBy: nowVerified ? (user?.email || '') : '',
      };
    });
    setDrawerBusy(true);
    try {
      await persistBagItems(batch, next);
      const updated = next.find((it) => it.bagCode === bagCode);
      setVerifyFeedback({
        tone: updated?.verified ? 'ok' : 'warn',
        text: updated?.verified
          ? `Verified ${bagCode} at ${formatIstTime24h(updated.verifiedAtMs)}`
          : `Unmarked ${bagCode}`,
      });
    } catch (err) {
      setVerifyFeedback({ tone: 'danger', text: err?.message || 'Could not update bag status.' });
      notify.error(err, { action: 'outlet_transfers.toggle_verify', title: 'Could not update bag status' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleVerifyScanSubmit = async (rawVal) => {
    if (!selectedBatch || isViewer || selectedBatch.locked) return;
    const code = parseBagCode(rawVal).toUpperCase();
    if (!code) return;
    setVerifyScan('');

    const items = normalizeTransferBags(selectedBatch);
    const idx = items.findIndex(
      (it) => it.bagCode === code || it.orderNumber.replace(/^#/, '').toUpperCase() === code,
    );
    if (idx === -1) {
      setVerifyFeedback({
        tone: 'danger',
        text: `Bag "${code}" is not listed in ${selectedBatch.batchId || selectedBatch.id}.`,
      });
      return;
    }

    const nowMs = Date.now();
    const matchedCode = items[idx].bagCode;
    const next = items.map((it, i) => (
      i === idx
        ? { ...it, verified: true, verifiedAtMs: nowMs, verifiedBy: user?.email || '' }
        : it
    ));
    setDrawerBusy(true);
    try {
      await persistBagItems(selectedBatch, next);
      setVerifyFeedback({
        tone: 'ok',
        text: `Scanned & verified ${matchedCode} at ${formatIstTime24h(nowMs)}`,
      });
    } catch (err) {
      setVerifyFeedback({ tone: 'danger', text: err?.message || 'Scan update failed.' });
      notify.error(err, { action: 'outlet_transfers.verify_scan', title: 'Scan verification failed' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleAddBagToBatch = async () => {
    if (!selectedBatch || !newBagInDrawer.trim()) return;
    const code = parseBagCode(newBagInDrawer).toUpperCase();
    if (!code) return;
    const items = normalizeTransferBags(selectedBatch);
    if (items.some((it) => it.bagCode === code)) {
      setVerifyFeedback({ tone: 'warn', text: `${code} is already in this batch.` });
      return;
    }
    const matchedOrder = orderIndex.byBag.get(code) || null;
    const payMeta = matchedOrder ? resolveOrderPaymentMeta(matchedOrder) : null;
    const next = [
      ...items,
      {
        bagCode: code,
        orderNumber: matchedOrder ? getOrderNumberLabel(matchedOrder) : '',
        orderId: matchedOrder?.id || '',
        customerName: matchedOrder ? getOrderCustomerName(matchedOrder) : '',
        amount: matchedOrder ? getOrderAmount(matchedOrder) : 0,
        paymentStatus: payMeta ? (payMeta.paid ? 'paid' : 'unpaid') : 'unpaid',
        verified: false,
        verifiedAtMs: 0,
        verifiedBy: '',
        shelvedSlot: '',
      },
    ];
    setDrawerBusy(true);
    try {
      await persistBagItems(selectedBatch, next);
      setNewBagInDrawer('');
      setVerifyFeedback({ tone: 'ok', text: `Added bag ${code} to manifest.` });
    } catch (err) {
      setVerifyFeedback({ tone: 'danger', text: err?.message || 'Could not add bag.' });
      notify.error(err, { action: 'outlet_transfers.add_bag', title: 'Could not add bag' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleLockAndHandover = async (batch) => {
    if (!batch || drawerBusy) return;
    const isInbound = String(batch.direction || '').toLowerCase() === 'inbound_from_kothrud';
    const nextStatus = isInbound ? 'received' : 'in_transit';
    setDrawerBusy(true);
    try {
      await updateStoreTransferBatch(batch.id, {
        status: nextStatus,
        locked: true,
        handedOverAtMs: Date.now(),
        handedOverBy: user?.email || '',
        ...(isInbound ? { receivedAtMs: Date.now(), receivedBy: user?.email || '' } : {}),
      });
      setVerifyFeedback({
        tone: 'ok',
        text: isInbound
          ? 'Inbound manifest locked & marked Received. Ready to shelve!'
          : 'Manifest locked & marked In Transit to Kothrud Dark Store.',
      });
      notify.success(isInbound ? 'Inbound manifest received' : 'Manifest dispatched to Kothrud', {
        message: `${batch.batchId || batch.id} locked successfully.`,
      });
    } catch (err) {
      setVerifyFeedback({ tone: 'danger', text: err?.message || 'Failed to lock manifest.' });
      notify.error(err, { action: 'outlet_transfers.lock_handover', title: 'Failed to lock manifest' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleAssignInboundToShelf = async (batch) => {
    if (!batch || drawerBusy) return;
    const items = normalizeTransferBags(batch);
    const pendingItems = items.filter((it) => !it.shelvedSlot);
    if (pendingItems.length === 0) {
      onNavigate?.('outlet_shelf');
      return;
    }
    if (freeShelfSlots.length === 0) {
      setVerifyFeedback({
        tone: 'danger',
        text: 'All 20 shelf slots (S-01 – S-20) are occupied. Hand off orders to free space first.',
      });
      return;
    }

    setDrawerBusy(true);
    try {
      const assignedMap = new Map();
      const avail = [...freeShelfSlots];
      const batchWrite = writeBatch(db);
      for (const it of pendingItems) {
        const slot = avail.shift();
        if (!slot) break;
        const matched =
          orderIndex.byOrder.get(it.orderId)
          || orderIndex.byOrder.get(it.orderNumber)
          || orderIndex.byBag.get(it.bagCode)
          || null;
        const payMeta = matched ? resolveOrderPaymentMeta(matched) : null;
        batchWrite.set(doc(db, 'outlet_shelf_slots', `${storeId}__${slot.slotId}`), {
          storeId,
          slotId: slot.slotId,
          occupied: true,
          status: 'ready',
          bagCode: it.bagCode,
          orderId: it.orderId || matched?.id || '',
          orderNumber: it.orderNumber || (matched ? getOrderNumberLabel(matched) : ''),
          customerName: it.customerName || (matched ? getOrderCustomerName(matched) : 'Walk-in Customer'),
          amount: it.amount || (matched ? getOrderAmount(matched) : 0),
          paymentStatus: it.paymentStatus || (payMeta?.paid ? 'paid' : 'unpaid'),
          paymentMethod: payMeta?.method || 'upi',
          transferBatchId: batch.batchId || batch.id,
          shelvedAtMs: Date.now(),
          updatedAt: serverTimestamp(),
        }, { merge: true });
        assignedMap.set(it.bagCode, slot.slotId);
      }

      const nextItems = items.map((it) => (
        assignedMap.has(it.bagCode)
          ? { ...it, shelvedSlot: assignedMap.get(it.bagCode), verified: true, verifiedAtMs: it.verifiedAtMs || Date.now() }
          : it
      ));
      const allShelved = nextItems.every((it) => Boolean(it.shelvedSlot));
      batchWrite.set(doc(db, 'store_transfers', batch.id), {
        bagItems: nextItems,
        shelvedSlots: nextItems.map((it) => it.shelvedSlot).filter(Boolean),
        status: allShelved ? 'shelved' : 'received',
        updatedAt: serverTimestamp(),
      }, { merge: true });
      await batchWrite.commit();
      logOutletActivity(
        'outlet_inbound_shelved',
        `Assigned ${assignedMap.size} bag(s) from ${batch.batchId || batch.id} to pickup shelf`,
        { storeId, batchId: batch.id, slots: [...assignedMap.values()] },
      );
      notify.success(`Shelved ${assignedMap.size} bag(s)`, {
        message: `Assigned from ${batch.batchId || batch.id} onto pickup shelf.`,
      });
      setSelectedBatchId(null);
      onNavigate?.('outlet_shelf');
    } catch (err) {
      setVerifyFeedback({ tone: 'danger', text: err?.message || 'Failed to assign bags to shelf.' });
      notify.error(err, { action: 'outlet_transfers.assign_shelf', title: 'Shelf assignment failed' });
    } finally {
      setDrawerBusy(false);
    }
  };

  const selectedItems = useMemo(() => normalizeTransferBags(selectedBatch), [selectedBatch]);
  const selectedIsInbound = String(selectedBatch?.direction || '').toLowerCase() === 'inbound_from_kothrud';
  const selectedStatus = String(selectedBatch?.status || 'draft').toLowerCase();
  const selectedVerifiedCount = selectedItems.filter((it) => it.verified).length;
  const selectedShelvedCount = selectedItems.filter((it) => Boolean(it.shelvedSlot)).length;
  const selectedLocked = Boolean(selectedBatch?.locked) || ['in_transit', 'received', 'shelved', 'completed'].includes(selectedStatus);

  const tabs = [
    { id: 'all', label: 'All Batches', count: counts.all },
    { id: 'outbound', label: 'Outbound → Kothrud', count: counts.outbound },
    { id: 'inbound', label: 'Inbound ← Kothrud', count: counts.inbound },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <style>{RESPONSIVE_CSS}</style>

      {isComingSoon && (
        <div
          className="ck-bento"
          style={{
            padding: '12px 15px',
            borderColor: 'var(--ck-warn-border)',
            background: 'var(--ck-warn-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Hammer size={16} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />
            <div style={{ fontSize: 12.5, color: 'var(--ck-text)', lineHeight: 1.4 }}>
              <strong>{activeStore?.shortLabel || 'Bhugaon'} Outlet · Under works · Launching {launchDateLabel}</strong>
              <span style={{ color: 'var(--ck-text-dim)', marginLeft: 8 }}>
                True {orders.length} {activeStore?.shortLabel || 'Bhugaon'} orders linked (zero Kothrud leakage). Shuttle manifest UI ready for launch.
              </span>
            </div>
          </div>
          <span className="ck-pill ck-pill-xs ck-pill-warn">Pre-Launch</span>
        </div>
      )}

      {/* Toolbar */}
      <div className="ck-bento" style={{ padding: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <SlidingTabs
          tabs={tabs}
          activeId={dirTab}
          onChange={setDirTab}
          layoutId="outlet-transfers-tabs"
        />
        {!isViewer && (
          <button
            type="button"
            className="ck-btn-primary"
            onClick={() => openCreateModal(dirTab === 'inbound' ? 'inbound_from_kothrud' : 'outbound_to_kothrud')}
            style={{ minHeight: 40 }}
          >
            <Plus size={15} />
            <span>Create Transfer Batch</span>
          </button>
        )}
      </div>

      {/* Batch Cards */}
      {loading ? (
        <CockpitSkeleton variant="cards" rows={4} />
      ) : filteredBatches.length === 0 ? (
        <div className="ck-bento" style={{ padding: '40px 20px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <span className="ck-store-icon" style={{ width: 42, height: 42 }}>
            <ArrowLeftRight size={19} />
          </span>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
            No transfer manifests yet
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', maxWidth: 380 }}>
            Create an outbound shuttle batch to send bags to Kothrud Dark Store, or receive an inbound batch to assign onto pickup shelf S-01 – S-20.
          </div>
          {!isViewer && (
            <button
              type="button"
              className="ck-btn-secondary"
              onClick={() => openCreateModal('outbound_to_kothrud')}
            >
              <Plus size={14} />
              Create First Batch
            </button>
          )}
        </div>
      ) : (
        <div className="ol-tr-list">
          {filteredBatches.map((b) => {
            const isIn = String(b.direction || '').toLowerCase() === 'inbound_from_kothrud';
            const items = normalizeTransferBags(b);
            const verified = items.filter((it) => it.verified).length;
            const pct = items.length > 0 ? Math.round((verified / items.length) * 100) : 0;
            const batchCode = b.batchId || b.id;
            const ts = b.createdAtMs || (b.createdAt?.toMillis ? b.createdAt.toMillis() : 0);
            return (
              <button
                key={b.id}
                type="button"
                className="ck-bento ck-bento-interactive"
                onClick={() => setSelectedBatchId(b.id)}
                style={{
                  padding: 15,
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                  cursor: 'pointer',
                  transition: 'border-color 150ms ease, background 150ms ease',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      className="tabular"
                      style={{
                        fontSize: 14,
                        fontWeight: 800,
                        color: 'var(--ck-accent-2)',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      }}
                    >
                      {batchCode}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                      {isIn ? 'Kothrud Plant → Bhugaon Shelf' : 'Bhugaon Counter → Kothrud Plant'}
                    </div>
                  </div>
                  <StatusPill status={b.status || 'draft'} size="xs" />
                </div>

                {/* Progress bar */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    <span>Bags Verified</span>
                    <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{verified}/{items.length} ({pct}%)</strong>
                  </div>
                  <div style={{ height: 5, borderRadius: 999, background: 'var(--ck-surface)', overflow: 'hidden', border: '1px solid var(--ck-border)' }}>
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        background: pct === 100 ? 'var(--ck-ok)' : 'var(--ck-accent)',
                        transition: 'width 200ms ease',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--ck-text-muted)', paddingTop: 6, borderTop: '1px solid var(--ck-border)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Truck size={13} />
                    {b.driverName || 'Unassigned van'}
                    {Number(b.totalWeightKg) > 0 ? ` · ${b.totalWeightKg} kg` : ''}
                  </span>
                  <span className="tabular">{ts ? formatIst24h(ts) : 'Just now'}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Batch Detail & Live QR Verification SlideOverDrawer */}
      <SlideOverDrawer
        open={Boolean(selectedBatch)}
        onClose={() => setSelectedBatchId(null)}
        zIndex={9200}
        title={selectedBatch?.batchId || selectedBatch?.id || 'Transfer Batch'}
        subtitle={
          selectedBatch
            ? `${selectedIsInbound ? 'Inbound ← Kothrud Dark Store' : 'Outbound → Kothrud Dark Store'} · ${selectedVerifiedCount}/${selectedItems.length} verified`
            : ''
        }
        widthClass="max-w-[520px]"
        footer={
          selectedBatch && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {!selectedLocked && (
                <button
                  type="button"
                  className="ck-btn-primary"
                  disabled={drawerBusy || isViewer || selectedItems.length === 0}
                  onClick={() => handleLockAndHandover(selectedBatch)}
                  style={{ flex: '1 1 200px', minHeight: 42 }}
                >
                  <Lock size={14} />
                  <span>
                    {selectedIsInbound ? 'Lock & Confirm Received' : 'Lock & Confirm Handover'}
                  </span>
                </button>
              )}
              {selectedIsInbound && (
                <button
                  type="button"
                  className={selectedLocked ? 'ck-btn-primary' : 'ck-btn-secondary'}
                  disabled={drawerBusy || isViewer}
                  onClick={() => handleAssignInboundToShelf(selectedBatch)}
                  style={{ flex: '1 1 200px', minHeight: 42 }}
                >
                  <PackagePlus size={14} />
                  <span>
                    {selectedShelvedCount === selectedItems.length && selectedItems.length > 0
                      ? 'Open Pickup Shelf'
                      : 'Assign to Pickup Shelf'}
                  </span>
                  <ArrowRight size={14} />
                </button>
              )}
            </div>
          )
        }
      >
        {selectedBatch && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <StatusPill status={selectedBatch.status || 'draft'} />
              <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                {selectedBatch.driverName ? `Driver: ${selectedBatch.driverName}` : 'No driver assigned'}
                {Number(selectedBatch.totalWeightKg) > 0 ? ` · ${selectedBatch.totalWeightKg} kg` : ''}
              </div>
            </div>

            {/* Live USB/BT HID Barcode Burst Verification Input */}
            <div
              style={{
                padding: 12,
                borderRadius: 12,
                border: '1px solid var(--ck-accent-border)',
                background: 'var(--ck-accent-soft)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <label
                htmlFor="ol-verify-scan"
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 700, color: 'var(--ck-accent-2)', textTransform: 'uppercase', letterSpacing: '0.04em' }}
              >
                <QrCode size={14} />
                <span>Scan &amp; Verify Bag QR (HID / Enter)</span>
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  ref={verifyInputRef}
                  id="ol-verify-scan"
                  className="ck-input tabular"
                  type="text"
                  disabled={drawerBusy || isViewer || selectedLocked}
                  placeholder={selectedLocked ? 'Manifest locked' : 'Scan bag barcode and press Enter…'}
                  value={verifyScan}
                  onChange={(e) => setVerifyScan(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleVerifyScanSubmit(e.currentTarget.value);
                    }
                  }}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textTransform: 'uppercase' }}
                />
                <button
                  type="button"
                  className="ck-btn-primary"
                  disabled={drawerBusy || isViewer || selectedLocked || !verifyScan.trim()}
                  onClick={() => handleVerifyScanSubmit(verifyScan)}
                >
                  Verify
                </button>
              </div>
              {verifyFeedback && (
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color:
                      verifyFeedback.tone === 'ok'
                        ? 'var(--ck-ok)'
                        : verifyFeedback.tone === 'danger'
                          ? 'var(--ck-danger)'
                          : 'var(--ck-warn)',
                  }}
                >
                  {verifyFeedback.text}
                </div>
              )}
            </div>

            {/* Bag Manifest Rows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
                Manifest Bags ({selectedVerifiedCount}/{selectedItems.length} verified)
              </div>
              {selectedItems.map((it) => (
                <div
                  key={it.bagCode}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: `1px solid ${it.verified ? 'var(--ck-ok-border)' : 'var(--ck-border)'}`,
                    background: it.verified ? 'var(--ck-ok-soft)' : 'var(--ck-surface-2)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleToggleVerifyBag(selectedBatch, it.bagCode)}
                    disabled={drawerBusy || isViewer || selectedLocked}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      textAlign: 'left',
                      flex: 1,
                      minWidth: 0,
                      color: 'var(--ck-text)',
                    }}
                  >
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 7,
                        border: `1px solid ${it.verified ? 'var(--ck-ok)' : 'var(--ck-border-strong)'}`,
                        background: it.verified ? 'var(--ck-ok)' : 'transparent',
                        color: it.verified ? 'var(--ck-on-ok)' : 'transparent',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Check size={14} strokeWidth={3} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="tabular"
                        style={{
                          fontSize: 13.5,
                          fontWeight: 800,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {it.bagCode}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                        {it.orderNumber || 'No order #'}
                        {it.customerName ? ` · ${it.customerName}` : ''}
                      </div>
                    </div>
                  </button>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    {it.shelvedSlot ? (
                      <StatusPill tone="blue" label={it.shelvedSlot} size="xs" />
                    ) : it.verified && it.verifiedAtMs ? (
                      <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-ok)' }}>
                        <CheckCircle2 size={11} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />
                        {formatIstTime24h(it.verifiedAtMs)}
                      </span>
                    ) : (
                      <StatusPill tone="neutral" label="Pending" size="xs" />
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Add missed bag while draft */}
            {!selectedLocked && (
              <div style={{ display: 'flex', gap: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)' }}>
                <input
                  className="ck-input tabular"
                  type="text"
                  placeholder="Add extra bag QR to draft…"
                  value={newBagInDrawer}
                  onChange={(e) => setNewBagInDrawer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddBagToBatch();
                    }
                  }}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textTransform: 'uppercase' }}
                />
                <button
                  type="button"
                  className="ck-btn-secondary"
                  disabled={drawerBusy || !newBagInDrawer.trim()}
                  onClick={handleAddBagToBatch}
                >
                  <Plus size={14} />
                  Add
                </button>
              </div>
            )}

            {selectedBatch.notes && (
              <div style={{ padding: 10, borderRadius: 10, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', fontSize: 12, color: 'var(--ck-text-dim)' }}>
                <strong style={{ color: 'var(--ck-text)' }}>Notes:</strong> {selectedBatch.notes}
              </div>
            )}

            {selectedIsInbound && freeShelfSlots.length > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                {freeShelfSlots.length} free pickup shelf slot{freeShelfSlots.length === 1 ? '' : 's'} available (next:{' '}
                <strong style={{ color: 'var(--ck-accent-2)' }}>{freeShelfSlots[0].slotId}</strong>).
              </div>
            )}
          </div>
        )}
      </SlideOverDrawer>

      {/* Create Transfer Batch Modal */}
      {createOpen && !isViewer && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9700 }} role="dialog" aria-modal="true" aria-label="Create transfer batch">
          <div className="ck-overlay" onClick={() => !createSaving && setCreateOpen(false)} />
          <div className="ck-modal-card" style={{ maxWidth: 500, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 18px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>Create Transfer Batch</div>
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Bhugaon Outlet ⇄ Kothrud Dark Store</div>
              </div>
              <button type="button" className="ck-icon-btn" onClick={() => setCreateOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {[
                  { id: 'outbound_to_kothrud', label: 'Outbound → Kothrud' },
                  { id: 'inbound_from_kothrud', label: 'Inbound ← Kothrud' },
                ].map((opt) => {
                  const active = createDirection === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleDirectionChange(opt.id)}
                      style={{
                        minHeight: 42,
                        borderRadius: 10,
                        border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                        background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                        color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Batch ID
                  </label>
                  <input
                    className="ck-input tabular"
                    value={createBatchId}
                    onChange={(e) => setCreateBatchId(e.target.value.toUpperCase())}
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontWeight: 700 }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Driver / Van
                  </label>
                  <input
                    className="ck-input"
                    placeholder="e.g. Mahesh · Tempo MH12"
                    value={createDriver}
                    onChange={(e) => setCreateDriver(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Weight (kg)
                  </label>
                  <input
                    className="ck-input tabular"
                    type="number"
                    min="0"
                    step="0.1"
                    placeholder="18.5"
                    value={createWeight}
                    onChange={(e) => setCreateWeight(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Notes
                  </label>
                  <input
                    className="ck-input"
                    placeholder="Optional shuttle note"
                    value={createNotes}
                    onChange={(e) => setCreateNotes(e.target.value)}
                  />
                </div>
              </div>

              {/* Add / scan bags */}
              <div style={{ padding: 12, borderRadius: 11, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Add / Scan Bag QRs ({createBagItems.length})
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6 }}>
                  <input
                    className="ck-input tabular"
                    placeholder="Bag QR (e.g. A7K2)"
                    value={createBagInput}
                    onChange={(e) => setCreateBagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCreateBagItem();
                      }
                    }}
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textTransform: 'uppercase' }}
                  />
                  <input
                    className="ck-input tabular"
                    placeholder="Order # (optional)"
                    value={createOrderInput}
                    onChange={(e) => setCreateOrderInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCreateBagItem();
                      }
                    }}
                  />
                  <button type="button" className="ck-btn-secondary" onClick={addCreateBagItem}>
                    <Plus size={14} />
                  </button>
                </div>

                {createBagItems.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {createBagItems.map((it) => (
                      <span
                        key={it.bagCode}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 9px',
                          borderRadius: 999,
                          background: 'var(--ck-accent-soft)',
                          border: '1px solid var(--ck-accent-border)',
                          color: 'var(--ck-accent-2)',
                          fontSize: 11.5,
                          fontWeight: 700,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {it.bagCode}{it.orderNumber ? ` · ${it.orderNumber}` : ''}
                        <button
                          type="button"
                          onClick={() => setCreateBagItems((prev) => prev.filter((x) => x.bagCode !== it.bagCode))}
                          aria-label={`Remove ${it.bagCode}`}
                          style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {createError && (
                <div style={{ padding: '8px 10px', borderRadius: 9, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
                  {createError}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={createSaving} onClick={() => setCreateOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="ck-btn-primary" disabled={createSaving || isViewer}>
                  {createSaving ? 'Creating…' : 'Create Manifest'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
