import React, { useEffect, useMemo, useState } from 'react';
import { addDoc, collection, doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { Camera, Edit3, Lock, Package, RefreshCw, Save, X } from 'lucide-react';
import { auth, db, fetchOrderPhotoUrls } from '../../firebase';
import { BAG_STAGES, bagDisplayCode, bagIsInCirculation, WORKFLOW_LANES } from '../../lib/darkStore';

const BAG_STATUSES = [
  { id: 'unassigned', label: 'Unassigned (Free)' },
  { id: 'assigned', label: 'Assigned (Pickup / Active)' },
  { id: 'at_store', label: 'At Store' },
  { id: 'out_for_delivery', label: 'Out for Delivery' },
];

const ORDER_STATUSES = [
  'Order Placed',
  'Picked Up',
  'Reached Store',
  'Washing',
  'Drying',
  'Ironing',
  'Ready for Delivery',
  'Out for Delivery',
  'Delivered',
  'Cancelled',
];

const ZONE_STATUSES = [
  { id: '', label: 'No Zone Override' },
  { id: 'pickup', label: 'Pickup' },
  { id: 'intake', label: 'At Store Intake' },
  { id: 'washing', label: 'Washing' },
  { id: 'drying', label: 'Drying' },
  { id: 'ironing_folding', label: 'Ironing & Folding' },
  { id: 'ready_for_delivery', label: 'Ready for Delivery' },
  { id: 'out_for_delivery', label: 'Out for Delivery' },
  { id: 'delivered', label: 'Delivered' },
];

export default function ManagerManualBagOrderModal({
  bag = null,
  order = null,
  bags = [],
  slots = [],
  canEdit = false,
  onClose,
  onSaved,
}) {
  const [selectedBagId, setSelectedBagId] = useState(() => bag?.id || '');
  const activeBag = useMemo(
    () => (selectedBagId ? bags.find((b) => b.id === selectedBagId) || bag : bag),
    [selectedBagId, bags, bag],
  );
  const resolvedOrderId = String(order?.id || activeBag?.current_order_id || '').trim();

  const [orderDoc, setOrderDoc] = useState(order || null);
  const [orderLoading, setOrderLoading] = useState(Boolean(!order && resolvedOrderId));
  const [form, setForm] = useState(() => ({
    status: bag?.status || 'unassigned',
    bag_stage: bag?.bag_stage || '',
    service_lane: bag?.service_lane || WORKFLOW_LANES[0].id,
    slot_id: bag?.slot_id || '',
    current_order_id: bag?.current_order_id || order?.id || '',
    current_customer_name: bag?.current_customer_name || order?.userName || order?.customerName || '',
    priority_pinned: Boolean(bag?.priority_pinned),
    priority_pin_note: bag?.priority_pin_note || '',
    orderStatus: order?.status || '',
    orderZoneStatus: order?.zoneStatus || '',
    orderNote: order?.dark_store_note || '',
    reason: '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [orderPhotos, setOrderPhotos] = useState([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState(null);

  useEffect(() => {
    let live = true;
    if (!resolvedOrderId) {
      setOrderDoc(null);
      setOrderLoading(false);
      return undefined;
    }
    if (order && order.id === resolvedOrderId) {
      setOrderDoc(order);
      setOrderLoading(false);
      return undefined;
    }
    setOrderLoading(true);
    getDoc(doc(db, 'cartdetails', resolvedOrderId))
      .then((snap) => {
        if (!live) return;
        if (snap.exists()) {
          const data = { id: snap.id, ...snap.data() };
          setOrderDoc(data);
          setForm((prev) => ({
            ...prev,
            orderStatus: data.status || prev.orderStatus,
            orderZoneStatus: data.zoneStatus || '',
            orderNote: data.dark_store_note || '',
          }));
        } else {
          setOrderDoc(null);
        }
      })
      .catch(() => {
        if (live) setOrderDoc(null);
      })
      .finally(() => {
        if (live) setOrderLoading(false);
      });
    return () => { live = false; };
  }, [resolvedOrderId, order?.id]);

  useEffect(() => {
    if (!activeBag) return;
    setForm((prev) => ({
      ...prev,
      status: activeBag.status || prev.status || 'unassigned',
      bag_stage: activeBag.bag_stage || '',
      service_lane: activeBag.service_lane || WORKFLOW_LANES[0].id,
      slot_id: activeBag.slot_id || '',
      current_order_id: activeBag.current_order_id || order?.id || '',
      current_customer_name: activeBag.current_customer_name || order?.userName || order?.customerName || '',
      priority_pinned: Boolean(activeBag.priority_pinned),
      priority_pin_note: activeBag.priority_pin_note || '',
    }));
  }, [activeBag?.id, order?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!orderDoc?.id) {
      setOrderPhotos([]);
      return undefined;
    }
    setPhotosLoading(true);
    fetchOrderPhotoUrls(orderDoc)
      .then((urls) => {
        if (!cancelled) setOrderPhotos(urls || []);
      })
      .catch(() => {
        if (!cancelled) setOrderPhotos([]);
      })
      .finally(() => {
        if (!cancelled) setPhotosLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderDoc]);

  const sortedSlots = useMemo(
    () => [...slots].sort((a, b) => String(a.slotId || '').localeCompare(String(b.slotId || ''), undefined, { numeric: true })),
    [slots],
  );

  const linkableBags = useMemo(
    () => bags.filter((b) => !bagIsInCirculation(b) || b.current_order_id === resolvedOrderId || b.id === activeBag?.id),
    [bags, resolvedOrderId, activeBag],
  );

  const statusChoices = useMemo(() => {
    const s = new Set(ORDER_STATUSES);
    if (orderDoc?.status) s.add(orderDoc.status);
    return Array.from(s);
  }, [orderDoc]);

  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const handleQuickFreeBag = () => {
    if (!canEdit || !activeBag) return;
    set({
      status: 'unassigned',
      bag_stage: '',
      slot_id: '',
      current_order_id: '',
      current_customer_name: '',
      priority_pinned: false,
      priority_pin_note: '',
      reason: form.reason || 'Released / cleared bag manually',
    });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!canEdit) return;
    setError('');
    setSaving(true);
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const reason = form.reason.trim() || 'Manual dark store override';
      const batch = writeBatch(db);
      let bagSummary = '';

      if (activeBag) {
        const prevSlotId = String(activeBag.slot_id || '').trim();
        const nextSlotId = String(form.slot_id || '').trim();
        const nextOrderId = form.current_order_id.trim();
        const bagPatch = {
          status: form.status || 'unassigned',
          bag_stage: form.bag_stage || null,
          service_lane: form.service_lane || null,
          slot_id: nextSlotId || null,
          current_order_id: nextOrderId || null,
          current_customer_name: form.current_customer_name.trim() || null,
          priority_pinned: Boolean(form.priority_pinned),
          priority_pin_note: form.priority_pinned ? form.priority_pin_note.trim() : '',
          updated_at: serverTimestamp(),
          manual_override_at: serverTimestamp(),
          manual_override_by: actorEmail,
        };
        batch.set(doc(db, 'jute_bags', activeBag.id), bagPatch, { merge: true });

        if (prevSlotId && prevSlotId !== nextSlotId) {
          const oldSlot = slots.find((s) => s.slotId === prevSlotId);
          const nextOldIds = (oldSlot?.bagIds || []).filter((id) => id !== activeBag.id);
          batch.set(doc(db, 'dark_store_slots', prevSlotId), { bagIds: nextOldIds, usedUnits: nextOldIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
        if (nextSlotId && nextSlotId !== prevSlotId) {
          const newSlot = slots.find((s) => s.slotId === nextSlotId);
          const nextNewIds = Array.from(new Set([...(newSlot?.bagIds || []), activeBag.id]));
          batch.set(doc(db, 'dark_store_slots', nextSlotId), { bagIds: nextNewIds, usedUnits: nextNewIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
        bagSummary = `Bag ${bagDisplayCode(activeBag)} (stage=${bagPatch.bag_stage || 'none'}, slot=${bagPatch.slot_id || 'none'})`;
      }

      const orderChanges = {};
      if (orderDoc && orderDoc.id) {
        if (form.orderStatus && form.orderStatus !== orderDoc.status) {
          orderChanges.status = form.orderStatus;
        }
        if ((form.orderZoneStatus || '') !== (orderDoc.zoneStatus || '')) {
          orderChanges.zoneStatus = form.orderZoneStatus || null;
        }
        if (form.orderNote.trim() !== String(orderDoc.dark_store_note || '').trim()) {
          orderChanges.dark_store_note = form.orderNote.trim();
        }
        if (Object.keys(orderChanges).length > 0) {
          orderChanges.updatedAt = serverTimestamp();
          batch.set(doc(db, 'cartdetails', orderDoc.id), orderChanges, { merge: true });
        }
      }

      await batch.commit();

      if (activeBag || orderDoc) {
        await addDoc(collection(db, 'bag_assignment_history'), {
          action: 'manual_override',
          bag_id: activeBag?.id || null,
          bag_code: activeBag ? bagDisplayCode(activeBag) : null,
          order_id: form.current_order_id.trim() || resolvedOrderId || null,
          before: {
            status: activeBag?.status || null,
            bag_stage: activeBag?.bag_stage || null,
            service_lane: activeBag?.service_lane || null,
            slot_id: activeBag?.slot_id || null,
            order_status: orderDoc?.status || null,
            zone_status: orderDoc?.zoneStatus || null,
          },
          after: {
            status: activeBag ? form.status : null,
            bag_stage: activeBag ? form.bag_stage : null,
            service_lane: activeBag ? form.service_lane : null,
            slot_id: activeBag ? (form.slot_id || null) : null,
            order_status: orderChanges.status ?? orderDoc?.status ?? null,
            zone_status: orderChanges.zoneStatus ?? orderDoc?.zoneStatus ?? null,
          },
          reason,
          by: actorEmail,
          portal: 'manager',
          at: serverTimestamp(),
        }).catch(() => {});

        await addDoc(collection(db, 'b2b_admin_edits', '__staff_activity', 'entries'), {
          action: 'dark_store_manual_override',
          portal: 'manager',
          by: actorEmail,
          details: `Manager manual override${bagSummary ? ` · ${bagSummary}` : ''}${resolvedOrderId ? ` · Order ${resolvedOrderId}` : ''}${orderChanges.status ? ` · Status -> ${orderChanges.status}` : ''} · Reason: ${reason}`,
          at: serverTimestamp(),
          atMs: Date.now(),
        }).catch(() => {});
      }

      onSaved?.(`Saved manual override${activeBag ? ` for ${bagDisplayCode(activeBag)}` : ''}`);
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Could not save override.');
    } finally {
      setSaving(false);
    }
  };

  if (!bag && !order) return null;

  return (
    <>
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9750,
        background: 'rgba(11, 19, 41, 0.58)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={() => !saving && onClose?.()}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 660,
          maxHeight: '92vh',
          overflowY: 'auto',
          background: '#fff',
          borderRadius: 18,
          padding: 20,
          boxShadow: '0 24px 60px rgba(11, 19, 41, 0.3)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, borderBottom: '1px solid #e2e8f0', paddingBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 36, height: 36, borderRadius: 10, background: '#0b1329', color: '#60a5fa', display: 'grid', placeItems: 'center' }}>
              <Package size={18} />
            </span>
            <div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#0f172a' }}>
                {activeBag ? `Override Bag ${bagDisplayCode(activeBag)}` : `Override Order #${orderDoc?.globalOrderNumber || resolvedOrderId.slice(0, 8)}`}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                {activeBag ? `Bag ID: ${activeBag.id}` : 'No bag linked yet'}
                {resolvedOrderId ? ` · Order: ${resolvedOrderId}` : ''}
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, padding: 6, cursor: 'pointer', color: '#475569' }}>
            <X size={17} />
          </button>
        </div>

        {!canEdit && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, border: '1px solid #fde68a', background: '#fffbeb', fontSize: 12, fontWeight: 600, color: '#92400e' }}>
            <Lock size={14} style={{ flexShrink: 0 }} />
            <span>Read-only preview. Enable &ldquo;Manual Edit Dark Store Orders/Bags&rdquo; on this staff account to edit stages, slots, or order status.</span>
          </div>
        )}

        {/* Pick / link bag when opened from an unbagged order */}
        {order && bags.length > 0 && (
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: 12 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: 4 }}>
              Linked Jute Bag
            </label>
            <select
              disabled={!canEdit || saving}
              className="form-input"
              style={{ margin: 0, fontWeight: 700, fontFamily: 'monospace' }}
              value={selectedBagId}
              onChange={(e) => setSelectedBagId(e.target.value)}
            >
              <option value="">No bag selected</option>
              {linkableBags.map((b) => (
                <option key={b.id} value={b.id}>
                  {bagDisplayCode(b)}{b.slot_id ? ` @ ${b.slot_id}` : ''} ({bagIsInCirculation(b) ? 'Assigned to order' : 'Free'})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Bag fields */}
        {activeBag && (
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 900, textTransform: 'uppercase', color: '#1e3a8a', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Edit3 size={13} /> Bag Stage, Lane &amp; Rack Placement
              </span>
              {canEdit && (
                <button
                  type="button"
                  onClick={handleQuickFreeBag}
                  className="jb-btn"
                  style={{ borderColor: '#fde68a', background: '#fffbeb', color: '#92400e' }}
                >
                  <RefreshCw size={11} /> Unassign &amp; Free Bag
                </button>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Bag Stage
                <select disabled={!canEdit || saving} value={form.bag_stage} onChange={(e) => set({ bag_stage: e.target.value })} className="form-input" style={{ marginTop: 4, fontWeight: 700 }}>
                  <option value="">None / Cleared</option>
                  {BAG_STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Bag Status
                <select disabled={!canEdit || saving} value={form.status} onChange={(e) => set({ status: e.target.value })} className="form-input" style={{ marginTop: 4, fontWeight: 700 }}>
                  {BAG_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Workflow Lane
                <select disabled={!canEdit || saving} value={form.service_lane} onChange={(e) => set({ service_lane: e.target.value })} className="form-input" style={{ marginTop: 4, fontWeight: 700 }}>
                  {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Rack Slot
                <select disabled={!canEdit || saving} value={form.slot_id} onChange={(e) => set({ slot_id: e.target.value })} className="form-input" style={{ marginTop: 4, fontFamily: 'monospace', fontWeight: 700 }}>
                  <option value="">Unassigned / Floor</option>
                  {sortedSlots.map((sl) => (
                    <option key={sl.slotId} value={sl.slotId}>
                      {sl.slotId} ({(sl.bagIds || []).length}/{sl.capacity ?? 2}{sl.excluded ? ' · OFF' : ''})
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Linked Order ID
                <input disabled={!canEdit || saving} value={form.current_order_id} onChange={(e) => set({ current_order_id: e.target.value })} className="form-input" style={{ marginTop: 4, fontFamily: 'monospace' }} />
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                Customer Name
                <input disabled={!canEdit || saving} value={form.current_customer_name} onChange={(e) => set({ current_customer_name: e.target.value })} className="form-input" style={{ marginTop: 4 }} />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 700, cursor: canEdit ? 'pointer' : 'default' }}>
                <input type="checkbox" disabled={!canEdit || saving} checked={form.priority_pinned} onChange={(e) => set({ priority_pinned: e.target.checked })} />
                Pin to Priority Top
              </label>
              <input
                disabled={!canEdit || saving || !form.priority_pinned}
                value={form.priority_pin_note}
                onChange={(e) => set({ priority_pin_note: e.target.value })}
                placeholder="Priority note for floor crew"
                className="form-input"
                style={{ margin: 0 }}
              />
            </div>
          </div>
        )}

        {/* Linked CartDetails Order fields */}
        {resolvedOrderId && (
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 900, textTransform: 'uppercase', color: '#0f172a' }}>
                Order Override (<span style={{ fontFamily: 'monospace' }}>{resolvedOrderId}</span>)
              </span>
              {orderDoc && (
                <span style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>
                  {orderDoc.userName || orderDoc.customerName || 'Customer'}{orderDoc.phone ? ` · ${orderDoc.phone}` : ''}
                </span>
              )}
            </div>

            {orderLoading ? (
              <div style={{ fontSize: 12, color: '#94a3b8' }}>Loading order details…</div>
            ) : !orderDoc ? (
              <div style={{ fontSize: 12, color: '#b45309' }}>Order document not found in cartdetails (bag changes above still apply).</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                  Order Status
                  <select disabled={!canEdit || saving} value={form.orderStatus} onChange={(e) => set({ orderStatus: e.target.value })} className="form-input" style={{ marginTop: 4, fontWeight: 700 }}>
                    {statusChoices.map((st) => <option key={st} value={st}>{st}</option>)}
                  </select>
                </label>

                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                  Dark Store Zone Status
                  <select disabled={!canEdit || saving} value={form.orderZoneStatus} onChange={(e) => set({ orderZoneStatus: e.target.value })} className="form-input" style={{ marginTop: 4, fontWeight: 700 }}>
                    {ZONE_STATUSES.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
                  </select>
                </label>

                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', gridColumn: '1 / -1' }}>
                  Floor / Override Note
                  <input disabled={!canEdit || saving} value={form.orderNote} onChange={(e) => set({ orderNote: e.target.value })} placeholder="Optional note for skipped stage or manual fix" className="form-input" style={{ marginTop: 4 }} />
                </label>

                <div style={{ gridColumn: '1 / -1', marginTop: 4, paddingTop: 10, borderTop: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, color: '#1e3a8a' }}>
                    <Camera size={13} /> Order &amp; Rider Photos ({photosLoading ? '…' : orderPhotos.length})
                  </div>
                  {photosLoading ? (
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 6 }}>Loading uploaded photos…</div>
                  ) : orderPhotos.length === 0 ? (
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 6 }}>No pickup or laundry photos attached to this order yet.</div>
                  ) : (
                    <div className="sv-photo-grid">
                      {orderPhotos.map((u, idx) => (
                        <img
                          key={u}
                          src={u}
                          alt={`Order ${idx + 1}`}
                          className="sv-photo-thumb"
                          onClick={() => setLightboxUrl(u)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {canEdit && (
          <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
            Audit Reason (logged)
            <input disabled={saving} value={form.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="e.g. Worker skipped stage scan, corrected manually" className="form-input" style={{ marginTop: 4 }} />
          </label>
        )}

        {error && <div className="form-error">{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
          <button type="button" className="jb-btn" disabled={saving} onClick={onClose}>
            {canEdit ? 'Cancel' : 'Close'}
          </button>
          {canEdit && (
            <button type="submit" className="btn-action-primary" disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save Override'}
            </button>
          )}
        </div>
      </form>
    </div>
    {lightboxUrl && (
      <div className="sv-lightbox" onClick={() => setLightboxUrl(null)}>
        <button
          type="button"
          onClick={() => setLightboxUrl(null)}
          style={{ position: 'absolute', top: 18, right: 18, border: 'none', background: '#1e293b', color: '#fff', borderRadius: 99, padding: 8, cursor: 'pointer' }}
        >
          <X size={20} />
        </button>
        <img
          src={lightboxUrl}
          alt="Full size order"
          style={{ maxWidth: '92vw', maxHeight: '86vh', borderRadius: 12, boxShadow: '0 20px 50px rgba(0,0,0,0.5)' }}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    )}
    </>
  );
}
