import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import {
  Clock,
  Layers,
  Loader2,
  MapPin,
  MessageSquare,
  Package,
  RefreshCw,
  Shirt,
  User,
} from 'lucide-react';
import { db } from '../../firebase';
import { bagDisplayCode, extractHistoryOrderId, formatHistoryOrderBadge, laneMeta, resolveBagHistoryOrderLabels, stageMeta } from '../../lib/darkStore';

const orderMetaCache = new Map();

function pickOrderMeta(data) {
  if (!data || typeof data !== 'object') return null;
  const orderNumber = String(data.globalOrderNumber ?? data.orderNumber ?? data.order_number ?? '').trim();
  const customerName = String(data.userName ?? data.customerName ?? data.name ?? data.hostelName ?? '').trim();
  if (!orderNumber && !customerName) return null;
  return { orderNumber, customerName };
}
import { SERVICE_BUCKETS } from '../../lib/orderBagDetails';

function toMs(val) {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') {
    try { return val.toMillis(); } catch { return 0; }
  }
  if (typeof val?.toDate === 'function') {
    try { return val.toDate().getTime(); } catch { return 0; }
  }
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? 0 : val.getTime();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function fmtDateTime(val) {
  const ms = toMs(val);
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '—';
  }
}

const EVENT_LABELS = {
  created: 'Bag Created',
  assigned: 'Assigned to Order',
  bag_assigned: 'Assigned to Order',
  picked_up: 'Picked Up by Rider',
  at_store_intake: 'Checked In at Store',
  pre_treating: 'Pre-Treatment Started',
  in_wash_dry: 'Washing / Drying',
  wash_started: 'Wash Started',
  dry_completed: 'Drying Complete',
  ready_for_finishing: 'Ready for Finishing',
  finishing_started: 'Finishing Started',
  in_finishing: 'Ironing / Folding',
  sun_drying: 'Moved to Sun Drying',
  ready_for_dispatch: 'Ready on Delivery Rack',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  unassigned: 'Released / Free',
  manual_override: 'Manual Override',
  bag_swapped: 'Bag Swapped',
  bag_added_split: 'Split Bag Added',
  bag_moved_order: 'Moved to Another Order',
  create_and_link_order: 'Created & Linked Order',
  slot_override_rack_full: 'Rack Full Override',
  slot_override_undone: 'Rack Override Undone',
  conflict_resolved_reassigned: 'Conflict Resolved',
  qr_pasted: 'New QR Pasted',
  qr_paste_undone: 'QR Paste Undone',
};

const ZONE_LABELS = {
  pickup: 'Pickup',
  picked_up: 'Picked Up',
  intake: 'At Store Intake',
  at_store_intake: 'At Store Intake',
  tagging: 'Tagging',
  sorting: 'Sorting',
  washing: 'Washing',
  in_wash_dry: 'Washing & Drying',
  drying: 'Drying',
  dry_completed: 'Drying Complete',
  ironing: 'Ironing',
  folding: 'Folding',
  ironing_folding: 'Ironing & Folding',
  finishing: 'Finishing',
  ready_for_delivery: 'Ready for Delivery',
  ready_for_dispatch: 'Ready for Dispatch',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
};

export default function BagTimelinePanel({
  bag = null,
  order = null,
  orders = [],
  linkedBags = [],
  slotCoOccupants = [],
  onSelectBag = null,
}) {
  const [events, setEvents] = useState([]);
  const [fetchedOrderMeta, setFetchedOrderMeta] = useState(() => new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const bagId = bag?.id || '';

  // Index-free single-field query (.where('bag_id', '==', bagId).limit(100)) + client-side chronological sort.
  useEffect(() => {
    if (!bagId) {
      setEvents([]);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    setError('');
    getDocs(
      query(
        collection(db, 'bag_assignment_history'),
        where('bag_id', '==', bagId),
        limit(100),
      ),
    )
      .then((snap) => {
        if (!alive) return;
        const rows = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() || {}) }))
          .sort((a, b) => {
            const ta = toMs(a.timestamp || a.at || a.createdAt);
            const tb = toMs(b.timestamp || b.at || b.createdAt);
            return ta - tb;
          });
        setEvents(rows);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err?.message || 'Could not load bag timeline history.');
        setEvents([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [bagId, refreshTick]);

  useEffect(() => {
    if (!events.length) return undefined;
    let alive = true;
    const knownIds = new Set();
    if (order?.id) knownIds.add(String(order.id).trim());
    (orders || []).forEach((o) => { if (o?.id) knownIds.add(String(o.id).trim()); });
    const missing = [];
    const seen = new Set();
    events.forEach((ev) => {
      const oid = extractHistoryOrderId(ev);
      if (!oid || seen.has(oid) || knownIds.has(oid) || orderMetaCache.has(oid)) return;
      seen.add(oid);
      if (missing.length < 40) missing.push(oid);
    });
    if (!missing.length) return undefined;
    Promise.all(
      missing.map(async (oid) => {
        let meta = null;
        for (const col of ['cartdetails', 'hostels_orders']) {
          try {
            const snap = await getDoc(doc(db, col, oid));
            if (snap.exists()) {
              meta = pickOrderMeta(snap.data());
              break;
            }
          } catch {
            // ignore
          }
        }
        orderMetaCache.set(oid, meta || {});
        return [oid, meta || {}];
      }),
    ).then((pairs) => {
      if (!alive) return;
      setFetchedOrderMeta((prev) => {
        const next = new Map(prev);
        pairs.forEach(([k, v]) => next.set(k, v));
        return next;
      });
    });
    return () => { alive = false; };
  }, [events, order, orders]);

  const combinedOrderMeta = useMemo(() => {
    const m = new Map(orderMetaCache);
    fetchedOrderMeta.forEach((v, k) => m.set(k, v));
    (orders || []).forEach((o) => {
      if (!o?.id) return;
      const meta = pickOrderMeta(o);
      if (meta) m.set(String(o.id).trim(), meta);
    });
    if (order?.id) {
      const meta = pickOrderMeta(order);
      if (meta) m.set(String(order.id).trim(), meta);
    }
    return m;
  }, [fetchedOrderMeta, orders, order]);

  const eventOrderLabels = useMemo(
    () => resolveBagHistoryOrderLabels(events, combinedOrderMeta),
    [events, combinedOrderMeta],
  );

  const milestones = useMemo(() => {
    if (!bag) return [];
    const list = [];
    const push = (key, label, ts, by, extra = '') => {
      if (!ts && !by && !extra) return;
      list.push({ key, label, ts, ms: toMs(ts), by: by || '', extra });
    };
    push('picked_up', 'Picked Up / Assigned', bag.picked_up_at || bag.assigned_at, bag.picked_up_by_rider_name || bag.assigned_by || '');
    push('wash_started', 'Wash Started', bag.wash_started_at, bag.wash_started_by || '');
    push('dry_completed', 'Dry Completed', bag.dry_completed_at, bag.dry_completed_by || '');
    push('finishing_started', 'Finishing Started', bag.finishing_started_at, bag.finishing_started_by || '');
    push('ready', 'Ready for Delivery', bag.ready_at, bag.ready_by || '');
    push('updated', 'Last Updated', bag.updated_at, bag.updated_by || bag.manual_override_by || '');
    return list;
  }, [bag]);

  const zoneTimeline = useMemo(() => {
    const zt = order?.zoneTimes;
    if (!zt || typeof zt !== 'object') return [];
    return Object.entries(zt)
      .filter(([, v]) => toMs(v) > 0)
      .map(([k, v]) => ({
        key: k,
        label: ZONE_LABELS[k] || k.replace(/_/g, ' '),
        ts: v,
        ms: toMs(v),
      }))
      .sort((a, b) => a.ms - b.ms);
  }, [order?.zoneTimes]);

  const sortedNotes = useMemo(() => {
    const arr = Array.isArray(bag?.bag_notes) ? bag.bag_notes : [];
    return [...arr].sort((a, b) => Number(a?.createdAtMs || 0) - Number(b?.createdAtMs || 0));
  }, [bag?.bag_notes]);

  const siblingBags = useMemo(
    () => (linkedBags || []).filter((lb) => lb && lb.id !== bagId),
    [linkedBags, bagId],
  );

  if (!bag) return null;

  const bd = bag.service_breakdown || order?.service_breakdown || {};
  const totalPieces = bag.cloth_count ?? bag.cloth_count_verified ?? bag.order_total_pieces ?? null;
  const totalKg = bag.weight_kg ?? bag.order_total_kg ?? null;

  return (
    <div
      style={{
        background: '#f8fafc',
        border: '1px solid #bfdbfe',
        borderRadius: 14,
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            border: 'none',
            background: 'none',
            padding: 0,
            cursor: 'pointer',
            color: '#0b1329',
            fontWeight: 900,
            fontSize: 12,
            textTransform: 'uppercase',
            letterSpacing: '0.03em',
          }}
        >
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: 7,
              background: '#0b1329',
              color: '#93c5fd',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Clock size={13} />
          </span>
          Bag Timeline &amp; Full Audit · {bagDisplayCode(bag)} ({events.length} event{events.length === 1 ? '' : 's'})
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            disabled={loading}
            className="jb-btn"
            style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8', fontSize: 10.5 }}
          >
            <RefreshCw size={11} className={loading ? 'spin' : ''} /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="jb-btn"
            style={{ fontSize: 10.5 }}
          >
            {expanded ? 'Collapse' : 'Expand'}
          </button>
        </div>
      </div>

      {expanded && (
        <>
          {/* Contents, Services & Cloth Counts */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #dbeafe',
              borderRadius: 10,
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10.5, fontWeight: 900, color: '#1e3a8a', textTransform: 'uppercase' }}>
                <Shirt size={12} color="#1d4ed8" /> Contents &amp; Services
              </span>
              <span style={{ fontSize: 11, fontWeight: 800, color: '#1d4ed8' }}>
                {bag.current_service || laneMeta(bag.service_lane).label}
                {totalPieces != null ? ` · ${totalPieces} pcs` : ''}
                {totalKg ? ` · ${totalKg} kg` : ''}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
              {SERVICE_BUCKETS.map((bucket) => {
                const cell = bd[bucket.key] || { qty: 0, kg: 0 };
                const active = (Number(cell.qty) || 0) > 0 || (Number(cell.kg) || 0) > 0;
                return (
                  <div
                    key={bucket.key}
                    style={{
                      borderRadius: 7,
                      padding: '5px 7px',
                      border: `1px solid ${active ? '#93c5fd' : '#e2e8f0'}`,
                      background: active ? '#eff6ff' : '#f8fafc',
                    }}
                  >
                    <div style={{ fontSize: 9.5, fontWeight: 800, color: active ? '#1e40af' : '#64748b' }}>{bucket.label}</div>
                    <div style={{ fontSize: 11, fontWeight: 900, color: active ? '#0b1329' : '#94a3b8' }}>
                      {cell.qty || 0} pcs{cell.kg > 0 ? ` · ${cell.kg}kg` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
            {bag.order_items_summary && (
              <div style={{ fontSize: 11, color: '#334155', lineHeight: 1.4 }}>{bag.order_items_summary}</div>
            )}
          </div>

          {/* Bag Milestones */}
          {milestones.length > 0 && (
            <div style={{ background: '#ffffff', border: '1px solid #dbeafe', borderRadius: 10, padding: 10 }}>
              <div style={{ fontSize: 10.5, fontWeight: 900, color: '#1e3a8a', textTransform: 'uppercase', marginBottom: 7 }}>
                Stage Milestones
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 6 }}>
                {milestones.map((m) => (
                  <div
                    key={m.key}
                    style={{
                      background: '#eff6ff',
                      border: '1px solid #bfdbfe',
                      borderRadius: 8,
                      padding: '6px 9px',
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 900, color: '#1e3a8a', textTransform: 'uppercase' }}>{m.label}</div>
                    <div style={{ fontSize: 11.5, fontWeight: 800, color: '#0f172a', fontFamily: 'monospace', marginTop: 2 }}>
                      {fmtDateTime(m.ts)}
                    </div>
                    {m.by && (
                      <div style={{ fontSize: 10.5, color: '#475569', display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                        <User size={10} color="#1d4ed8" /> {m.by}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Order zoneTimes */}
          {zoneTimeline.length > 0 && (
            <div style={{ background: '#ffffff', border: '1px solid #c7d2fe', borderRadius: 10, padding: 10 }}>
              <div style={{ fontSize: 10.5, fontWeight: 900, color: '#3730a3', textTransform: 'uppercase', marginBottom: 7 }}>
                Order Zone Timestamps
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {zoneTimeline.map((zt) => (
                  <span
                    key={zt.key}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      background: '#eef2ff',
                      border: '1px solid #c7d2fe',
                      color: '#312e81',
                      borderRadius: 999,
                      padding: '3px 9px',
                      fontSize: 10.5,
                      fontWeight: 800,
                    }}
                  >
                    <span>{zt.label}</span>
                    <span style={{ fontFamily: 'monospace', color: '#4338ca' }}>{fmtDateTime(zt.ts)}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Sibling Bags & Co-Occupant Slot Bags */}
          {(siblingBags.length > 0 || slotCoOccupants.length > 0) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
              {siblingBags.length > 0 && (
                <div style={{ background: '#ffffff', border: '1px solid #c7d2fe', borderRadius: 10, padding: 9 }}>
                  <div style={{ fontSize: 10, fontWeight: 900, color: '#3730a3', textTransform: 'uppercase', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Layers size={11} /> Sibling Bags on Order ({siblingBags.length})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {siblingBags.map((sb) => (
                      <button
                        key={sb.id}
                        type="button"
                        disabled={!sb.bagObj || !onSelectBag}
                        onClick={() => sb.bagObj && onSelectBag?.(sb.bagObj)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          borderRadius: 7,
                          border: '1px solid #c7d2fe',
                          background: '#eef2ff',
                          color: '#312e81',
                          padding: '3px 8px',
                          fontSize: 10.5,
                          fontWeight: 800,
                          fontFamily: 'monospace',
                          cursor: sb.bagObj && onSelectBag ? 'pointer' : 'default',
                        }}
                      >
                        {sb.displayCode || sb.id}
                        {sb.slot_id ? <span style={{ opacity: 0.8 }}>@{sb.slot_id}</span> : null}
                        {sb.stageLabel ? <span style={{ fontFamily: 'sans-serif', fontWeight: 700, fontSize: 9.5 }}>· {sb.stageLabel}</span> : null}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {slotCoOccupants.length > 0 && (
                <div style={{ background: '#ffffff', border: '1px solid #bae6fd', borderRadius: 10, padding: 9 }}>
                  <div style={{ fontSize: 10, fontWeight: 900, color: '#0369a1', textTransform: 'uppercase', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <MapPin size={11} /> Sharing Slot {bag.slot_id} ({slotCoOccupants.length})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {slotCoOccupants.map((cb) => (
                      <button
                        key={cb.id}
                        type="button"
                        disabled={!onSelectBag}
                        onClick={() => onSelectBag?.(cb)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          borderRadius: 7,
                          border: '1px solid #bae6fd',
                          background: '#e0f2fe',
                          color: '#075985',
                          padding: '3px 8px',
                          fontSize: 10.5,
                          fontWeight: 800,
                          fontFamily: 'monospace',
                          cursor: onSelectBag ? 'pointer' : 'default',
                        }}
                      >
                        {bagDisplayCode(cb)}
                        {cb.current_customer_name ? (
                          <span style={{ fontFamily: 'sans-serif', fontWeight: 700, fontSize: 9.5 }}>· {cb.current_customer_name}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Bag Notes */}
          {sortedNotes.length > 0 && (
            <div style={{ background: '#ffffff', border: '1px solid #dbeafe', borderRadius: 10, padding: 10 }}>
              <div style={{ fontSize: 10.5, fontWeight: 900, color: '#1e3a8a', textTransform: 'uppercase', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                <MessageSquare size={11} color="#1d4ed8" /> Bag Notes History ({sortedNotes.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {sortedNotes.map((n, idx) => (
                  <div key={n?.id || idx} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 7, padding: '5px 8px', fontSize: 11 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, color: '#475569' }}>
                      <span><strong style={{ color: '#0b1329' }}>{n?.authorName || 'Staff'}</strong> ({n?.authorRole || 'staff'})</span>
                      <span style={{ fontFamily: 'monospace', fontSize: 10 }}>{fmtDateTime(n?.createdAtMs)}</span>
                    </div>
                    <div style={{ color: '#1e293b', marginTop: 2 }}>{n?.text}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Full Chronological bag_assignment_history */}
          <div style={{ background: '#ffffff', border: '1px solid #bfdbfe', borderRadius: 10, padding: 10 }}>
            <div style={{ fontSize: 10.5, fontWeight: 900, color: '#1e3a8a', textTransform: 'uppercase', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
              <Package size={11} color="#1d4ed8" /> Full History Log ({events.length})
            </div>

            {loading ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 4px', fontSize: 12, color: '#475569' }}>
                <Loader2 size={14} className="spin" /> Loading timeline events…
              </div>
            ) : error ? (
              <div style={{ fontSize: 11.5, color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '7px 10px' }}>
                {error}
              </div>
            ) : events.length === 0 ? (
              <div style={{ fontSize: 11.5, color: '#64748b', padding: '6px 2px' }}>
                No assignment history events recorded for this bag yet.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto', paddingRight: 2 }}>
                {events.map((ev, idx) => {
                  const key = String(ev.event || ev.action || 'event');
                  const label = EVENT_LABELS[key] || stageMeta(key).label || key.replace(/_/g, ' ');
                  const fromSt = ev.from_stage || ev.before?.bag_stage || '';
                  const toSt = ev.to_stage || ev.after?.bag_stage || ev.bag_stage || '';
                  const prevSlot = ev.previous_slot_id || ev.before?.slot_id || '';
                  const nextSlot = ev.slot_id || ev.after?.slot_id || '';
                  const actorName = ev.actor_name || ev.worker_name || ev.by || ev.actor_id || 'System';
                  const appTag = ev.portal || ev.actor_app || '';
                  const isWarn = key.includes('conflict') || key.includes('rack_full') || key.includes('override');
                  const orderBadge = eventOrderLabels[idx] || formatHistoryOrderBadge({
                    orderNumber: ev.order_number ?? ev.order_global_number,
                    customerName: ev.customer_name ?? ev.current_customer_name,
                    fallbackOrderId: extractHistoryOrderId(ev),
                  });
                  return (
                    <div
                      key={ev.id || idx}
                      style={{
                        display: 'flex',
                        gap: 9,
                        alignItems: 'flex-start',
                        padding: '7px 9px',
                        borderRadius: 9,
                        background: isWarn ? '#fffbeb' : '#f8fafc',
                        border: `1px solid ${isWarn ? '#fde68a' : '#e2e8f0'}`,
                      }}
                    >
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: 999,
                          background: isWarn ? '#d97706' : '#1d4ed8',
                          color: '#ffffff',
                          fontSize: 9.5,
                          fontWeight: 900,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          marginTop: 1,
                        }}
                      >
                        {idx + 1}
                      </span>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 11 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ color: '#0b1329' }}>{label}</strong>
                          <span style={{ fontFamily: 'monospace', fontSize: 10, color: '#64748b' }}>
                            {fmtDateTime(ev.timestamp || ev.at || ev.createdAt)}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 3 }}>
                          {(fromSt || toSt) && fromSt !== toSt && (
                            <span style={{ background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e3a8a', borderRadius: 5, padding: '1px 6px', fontSize: 10, fontWeight: 700 }}>
                              {fromSt ? stageMeta(fromSt).label : 'none'} → {toSt ? stageMeta(toSt).label : 'cleared'}
                            </span>
                          )}
                          {(prevSlot || nextSlot) && prevSlot !== nextSlot && (
                            <span style={{ background: '#eef2ff', border: '1px solid #c7d2fe', color: '#3730a3', borderRadius: 5, padding: '1px 6px', fontSize: 10, fontWeight: 800, fontFamily: 'monospace' }}>
                              Slot: {prevSlot || 'none'} → {nextSlot || 'none'}
                            </span>
                          )}
                          {prevSlot && prevSlot === nextSlot && (
                            <span style={{ background: '#e0f2fe', border: '1px solid #bae6fd', color: '#0369a1', borderRadius: 5, padding: '1px 6px', fontSize: 10, fontWeight: 800, fontFamily: 'monospace' }}>
                              @{nextSlot}
                            </span>
                          )}
                          {orderBadge && (
                            <span style={{ background: '#eff6ff', border: '1px solid #93c5fd', color: '#1e3a8a', borderRadius: 5, padding: '1px 6px', fontSize: 10, fontWeight: 800 }}>
                              {orderBadge}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 10.5, color: '#475569', marginTop: 3 }}>
                          By <strong>{actorName}</strong>
                          {appTag ? ` (${appTag})` : ''}
                          {ev.reason ? ` · ${ev.reason}` : ''}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
