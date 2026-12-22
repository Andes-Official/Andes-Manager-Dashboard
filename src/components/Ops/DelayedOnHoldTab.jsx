import React, { useEffect, useMemo, useState } from 'react';
import {
  arrayUnion,
  collection,
  doc,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Loader2,
  MessageCircle,
  Phone,
  PhoneOff,
  RefreshCw,
  RotateCcw,
  Search,
  UserX,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { bagDisplayCode, bagIsInCirculation } from '../../lib/darkStore';
import { formatActionableError } from '../../lib/errorGuidance';
import ErrorAlertCard from '../ErrorAlertCard';

const HOLD_REASONS = new Set([
  'rescheduled',
  'rewash',
  'not_at_location',
  'no_contact',
  'customer_denied',
]);

const IN_FLIGHT_STATUSES = [
  'pending',
  'order placed',
  'placed',
  'order confirmed',
  'assigned',
  'pickup assigned',
  'rider assigned',
  'on the way',
  'order picked up',
  'picked up',
  'reached laundry facility',
  'processing',
  'in progress',
  'ready for delivery',
  'delivery partner on the way',
  'out for delivery',
  'rescheduled_return',
];

const HOLD_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'rescheduled', label: 'Rescheduled' },
  { id: 'rewash', label: 'Rewash' },
  { id: 'not_at_location', label: 'Not at Location' },
  { id: 'no_contact', label: 'No Contact' },
];

const WA_TEMPLATES = [
  {
    key: 'ready_delivery',
    title: 'Ready for Delivery',
    body: (name, label) =>
      `Hi ${name}, your Andes Laundry order ${label} is ready for delivery. Please reply with a convenient time slot today or tomorrow so our rider can drop it off.`,
  },
  {
    key: 'rider_tried',
    title: 'Rider Tried Reaching You',
    body: (name, label) =>
      `Hi ${name}, our rider tried reaching you for Andes order ${label}. Please share when you are available at your address so we can reattempt delivery.`,
  },
  {
    key: 'stored_finishing_rack',
    title: 'Stored Safely on Rack',
    body: (name, label) =>
      `Hi ${name}, your Andes Laundry order ${label} is stored safely on our finishing rack. Let us know when to schedule your delivery.`,
  },
];

const istDateKey = (dt) => {
  const d = dt instanceof Date ? dt : new Date(dt);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
};

const toDate = (v) => {
  if (!v) return null;
  if (typeof v.toDate === 'function') return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === 'string') {
    const parsed = new Date(v);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
};

const fmtDateTime = (d) =>
  d ? d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }) : '';

const fmtDay = (d) => (d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '');

function isTerminal(raw) {
  const st = `${raw.zoneStatus || ''} ${raw.status || ''}`.toLowerCase();
  return st.includes('delivered') || st.includes('completed') || st.includes('cancel');
}

function isOrderDelayed(raw) {
  if (isTerminal(raw)) return false;
  const placed = toDate(raw.orderTimestamp || raw.createdAt || raw.orderDate);
  if (raw.slaDeadline) {
    const dl = toDate(raw.slaDeadline);
    if (dl && Date.now() > dl.getTime()) return true;
  } else if (placed) {
    const slaHrs = raw.ultraFastDelivery ? 24 : 48;
    if (Date.now() > placed.getTime() + slaHrs * 3600e3) return true;
  }
  if (placed) {
    const todayKey = istDateKey(new Date());
    const placedKey = istDateKey(placed);
    if (placedKey && placedKey < todayKey) return true;
  }
  return false;
}

function extractHoldReason(raw, bags) {
  const candidate = String(raw.holdReason || raw.deliveryHoldReason || raw.deliveryFailureReason || '')
    .trim()
    .toLowerCase();
  if (HOLD_REASONS.has(candidate)) return candidate;
  if (raw.isRewash === true || raw.rewash === true) return 'rewash';
  if (String(raw.zoneStatus || '').trim().toLowerCase() === 'rescheduled_return') return 'rescheduled';
  if (raw.deliveryDenied === true || raw.customerDenied === true) return 'customer_denied';
  for (const b of bags) {
    if (String(b.bag_stage || '').trim().toLowerCase() === 'rescheduled_return') return 'rescheduled';
  }
  return '';
}

function holdLabel(reason) {
  switch (reason) {
    case 'rescheduled': return 'Rescheduled';
    case 'rewash': return 'Rewash';
    case 'not_at_location': return 'Not at Location';
    case 'no_contact': return 'No Contact';
    case 'customer_denied': return 'Customer Denied';
    default: return 'On Hold';
  }
}

function orderLabel(raw) {
  if (raw.globalOrderNumber && Number(raw.globalOrderNumber) > 0) return `#${raw.globalOrderNumber}`;
  const id = String(raw.id || '');
  return id.length > 6 ? `#${id.slice(0, 6)}` : `#${id}`;
}

function attemptCountOf(raw) {
  const explicit = Number(raw.contactAttemptCount || 0) || 0;
  const logsLen = Array.isArray(raw.contactAttemptLogs) ? raw.contactAttemptLogs.length : 0;
  return Math.max(explicit, logsLen);
}

function waDigits(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  return d.length === 10 ? `91${d}` : d;
}

function overdueLabel(raw) {
  const dl = toDate(raw.slaDeadline);
  if (dl && Date.now() > dl.getTime()) {
    const hrs = Math.floor((Date.now() - dl.getTime()) / 3600e3);
    const mins = Math.floor(((Date.now() - dl.getTime()) % 3600e3) / 60e3);
    return `Overdue by ${hrs}h ${mins}m`;
  }
  const placed = toDate(raw.orderTimestamp || raw.createdAt || raw.orderDate);
  if (placed) {
    const days = Math.floor((Date.now() - placed.getTime()) / 86400e3);
    if (days >= 1) return `From ${days}d ago`;
  }
  return 'Delayed';
}

export default function DelayedOnHoldTab({ staffUser }) {
  const [orders, setOrders] = useState([]);
  const [bagsByOrder, setBagsByOrder] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('delayed'); // delayed | denied
  const [holdFilter, setHoldFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState('');
  const [toast, setToast] = useState('');
  const [confirmModal, setConfirmModal] = useState(null);
  const [contactModal, setContactModal] = useState(null);
  const [contactTemplate, setContactTemplate] = useState('ready_delivery');
  const [contactText, setContactText] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const actorName = staffUser?.name || staffUser?.displayName || staffUser?.email?.split('@')[0] || 'Manager';

  useEffect(() => {
    setLoading(true);
    setError(null);
    const qOrders = query(
      collection(db, 'cartdetails'),
      where('status', 'in', IN_FLIGHT_STATUSES),
    );
    const unsubOrders = onSnapshot(
      qOrders,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((r) => !isTerminal(r));
        setOrders(list);
        setLoading(false);
      },
      (err) => {
        setError(err);
        setLoading(false);
      },
    );
    const unsubBags = onSnapshot(
      collection(db, 'jute_bags'),
      (snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...d.data() };
          if (!bagIsInCirculation(data)) return;
          const oid = String(data.current_order_id || '').trim();
          if (oid) {
            if (!map[oid]) map[oid] = [];
            map[oid].push(data);
          }
        });
        setBagsByOrder(map);
      },
      () => {},
    );
    return () => {
      unsubOrders();
      unsubBags();
    };
  }, [reloadTick]);

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4000);
  };

  const delayedOrders = useMemo(
    () => orders.filter((o) => isOrderDelayed(o)),
    [orders],
  );
  const deniedOrders = useMemo(
    () => orders.filter((o) => extractHoldReason(o, bagsByOrder[o.id] || []).length > 0),
    [orders, bagsByOrder],
  );

  const visibleList = useMemo(() => {
    const base = tab === 'delayed' ? delayedOrders : deniedOrders;
    const q = search.trim().toLowerCase();
    return base.filter((o) => {
      const bags = bagsByOrder[o.id] || [];
      if (tab === 'denied' && holdFilter !== 'all') {
        const r = extractHoldReason(o, bags);
        if (holdFilter === 'rescheduled') {
          if (r !== 'rescheduled' && r !== 'customer_denied') return false;
        } else if (r !== holdFilter) {
          return false;
        }
      }
      if (!q) return true;
      const bagText = bags.map((b) => `${bagDisplayCode(b)} ${b.slot_id || ''}`).join(' ');
      const hay = `${orderLabel(o)} ${o.id} ${o.userName || ''} ${o.userMobile || o.phone || ''} ${o.area || ''} ${o.deliveryRiderName || o.riderName || ''} ${bagText}`.toLowerCase();
      return hay.includes(q);
    });
  }, [tab, delayedOrders, deniedOrders, bagsByOrder, holdFilter, search]);

  const applyDisposition = async (order, action) => {
    const oid = String(order.id || '').trim();
    if (!oid || busyId) return;
    const bags = bagsByOrder[oid] || [];
    const label = orderLabel(order);
    setBusyId(oid);
    setConfirmModal(null);
    try {
      const now = serverTimestamp();
      if (action === 'rescheduled') {
        const tomorrowIst = new Date(Date.now() + 5.5 * 3600e3 + 86400e3).toISOString().slice(0, 10);
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'rescheduled',
            deliveryDenied: true,
            zoneStatus: 'rescheduled_return',
            dropDate: tomorrowIst,
            updatedAt: now,
          },
          { merge: true },
        );
        for (const b of bags) {
          await setDoc(doc(db, 'jute_bags', b.id), { bag_stage: 'rescheduled_return', updated_at: now }, { merge: true });
        }
      } else if (action === 'rewash') {
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            isRewash: true,
            rewash: true,
            holdReason: 'rewash',
            zoneStatus: 'reached laundry facility',
            status: 'reached laundry facility',
            updatedAt: now,
          },
          { merge: true },
        );
        for (const b of bags) {
          await setDoc(doc(db, 'jute_bags', b.id), { bag_stage: 'at_store_intake', updated_at: now }, { merge: true });
        }
      } else if (action === 'not_at_location') {
        const nextCheck = Timestamp.fromDate(new Date(Date.now() + 7 * 86400e3));
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'not_at_location',
            deliveryDenied: true,
            nextWeeklyCheckAt: nextCheck,
            updatedAt: now,
          },
          { merge: true },
        );
      } else {
        await setDoc(
          doc(db, 'cartdetails', oid),
          {
            holdReason: 'no_contact',
            deliveryDenied: true,
            contactAttemptCount: increment(1),
            lastContactAttemptAt: now,
            contactAttemptLogs: arrayUnion({
              channel: 'call',
              template: 'no_contact',
              note: 'Marked No Contact from Manager Dashboard',
              at: Timestamp.now(),
              by: actorName,
            }),
            updatedAt: now,
          },
          { merge: true },
        );
      }
      showToast(`Updated ${label} · ${holdLabel(action)}`);
    } catch (err) {
      setError(err);
      showToast(formatActionableError(err, `Update ${label}`));
    } finally {
      setBusyId('');
    }
  };

  const openContact = (order) => {
    const first = String(order.userName || 'there').trim().split(' ')[0] || 'there';
    const label = orderLabel(order);
    setContactTemplate('ready_delivery');
    setContactText(WA_TEMPLATES[0].body(first, label));
    setContactModal(order);
  };

  const logContactAttempt = async (order, channel, note, openWa = false) => {
    const oid = String(order.id || '').trim();
    if (!oid) return;
    const label = orderLabel(order);
    const phone = order.userMobile || order.phone || order.mobile || '';
    try {
      await setDoc(
        doc(db, 'cartdetails', oid),
        {
          contactAttemptCount: increment(1),
          lastContactAttemptAt: serverTimestamp(),
          contactAttemptLogs: arrayUnion({
            channel,
            template: contactTemplate,
            note: String(note || '').trim(),
            at: Timestamp.now(),
            by: actorName,
          }),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
      showToast(`Logged ${channel} attempt for ${label}`);
      if (openWa) {
        const digits = waDigits(phone);
        if (digits) window.open(`https://wa.me/${digits}?text=${encodeURIComponent(note)}`, '_blank', 'noopener,noreferrer');
      }
      setContactModal(null);
    } catch (err) {
      setError(err);
      showToast(formatActionableError(err, `Log attempt for ${label}`));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {toast && (
        <div
          style={{
            background: '#0f172a',
            color: '#fff',
            padding: '10px 14px',
            borderRadius: 12,
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
        </div>
      )}

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          justifyContent: 'space-between',
          background: '#fff',
          border: '1px solid #e2e8f0',
          borderRadius: 14,
          padding: 12,
        }}
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={tab === 'delayed' ? 'btn-verify' : 'btn-ghost'}
            onClick={() => setTab('delayed')}
          >
            <AlertTriangle size={14} /> Delayed Orders ({delayedOrders.length})
          </button>
          <button
            type="button"
            className={tab === 'denied' ? 'btn-verify' : 'btn-ghost'}
            onClick={() => setTab('denied')}
          >
            <UserX size={14} /> Ready · Customer Denied ({deniedOrders.length})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: '#64748b' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Order #, name, phone, bag, rack..."
              style={{
                padding: '8px 12px 8px 30px',
                borderRadius: 10,
                border: '1px solid #cbd5e1',
                fontSize: 13,
                minWidth: 220,
              }}
            />
          </div>
          <button type="button" className="btn-ghost" onClick={() => setReloadTick((n) => n + 1)}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {tab === 'denied' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {HOLD_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setHoldFilter(f.id)}
              style={{
                padding: '6px 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                border: `1px solid ${holdFilter === f.id ? '#0369a1' : '#cbd5e1'}`,
                background: holdFilter === f.id ? '#0369a1' : '#fff',
                color: holdFilter === f.id ? '#fff' : '#334155',
                cursor: 'pointer',
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <ErrorAlertCard
          error={error}
          context="Delayed & On Hold"
          onRetry={() => setReloadTick((n) => n + 1)}
          onDismiss={() => setError(null)}
        />
      )}

      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 32, justifyContent: 'center', color: '#475569' }}>
          <Loader2 size={18} className="spin" /> Loading delayed & on-hold orders...
        </div>
      ) : visibleList.length === 0 ? (
        <div
          style={{
            background: '#fff',
            border: '1px dashed #cbd5e1',
            borderRadius: 14,
            padding: 36,
            textAlign: 'center',
            color: '#64748b',
          }}
        >
          <CheckCircle2 size={22} style={{ margin: '0 auto 8px', color: '#0284c7' }} />
          <div style={{ fontWeight: 700 }}>
            {tab === 'delayed' ? 'No delayed orders right now.' : 'No orders match this hold filter.'}
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
            gap: 12,
          }}
        >
          {visibleList.map((o) => {
            const bags = bagsByOrder[o.id] || [];
            const reason = extractHoldReason(o, bags);
            const label = orderLabel(o);
            const phone = o.userMobile || o.phone || o.mobile || '';
            const bagCodes = bags.map((b) => bagDisplayCode(b)).filter(Boolean);
            const racks = bags.map((b) => String(b.slot_id || '').trim()).filter(Boolean);
            const placed = toDate(o.orderTimestamp || o.createdAt || o.orderDate);
            const attempts = attemptCountOf(o);
            const lastContact = toDate(o.lastContactAttemptAt);
            const nextCheck = toDate(o.nextWeeklyCheckAt);
            const readyWeekly = attempts >= 3 && (reason === 'no_contact' || reason === 'not_at_location');

            return (
              <div
                key={o.id}
                style={{
                  background: '#fff',
                  border: `1px solid ${tab === 'denied' ? '#fcd34d' : '#fca5a5'}`,
                  borderRadius: 14,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ fontWeight: 900, fontSize: 15.5, color: '#0f172a' }}>Order {label}</div>
                  <span
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 800,
                      background: tab === 'denied' ? '#fffbeb' : '#fef2f2',
                      color: tab === 'denied' ? '#92400e' : '#991b1b',
                      border: `1px solid ${tab === 'denied' ? '#fcd34d' : '#fca5a5'}`,
                    }}
                  >
                    {tab === 'denied' ? holdLabel(reason) : overdueLabel(o)}
                  </span>
                </div>

                {readyWeekly && (
                  <div style={{ fontSize: 11.5, fontWeight: 800, color: '#92400e', background: '#fffbeb', border: '1px solid #f59e0b', borderRadius: 8, padding: '4px 8px' }}>
                    3+ attempts · Ready for 7-day check
                  </div>
                )}

                <div style={{ fontSize: 13, color: '#334155', fontWeight: 600 }}>
                  {[o.userName || 'Customer', phone, o.area, fmtDateTime(placed)].filter(Boolean).join(' · ')}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 }}>
                  <span className="pill-soft">Stage: {o.zoneStatus || o.status || 'Pending'}</span>
                  <span className="pill-soft">Rider: {o.deliveryRiderName || o.pickupRiderName || o.riderName || 'Unassigned'}</span>
                  <span className="pill-soft">Bags: {bagCodes.length ? bagCodes.join(', ') : 'None'}</span>
                  <span className="pill-soft">Rack: {racks.length ? racks.join(', ') : 'Not Assigned'}</span>
                  <span className="pill-soft">Attempts: {attempts}</span>
                  {lastContact && <span className="pill-soft">Last Contact: {fmtDateTime(lastContact)}</span>}
                  {nextCheck && <span className="pill-soft">Next Check: {fmtDay(nextCheck)}</span>}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  {phone && (
                    <a href={`tel:${phone}`} className="btn-ghost" style={{ fontSize: 11.5, padding: '5px 9px', textDecoration: 'none' }}>
                      <Phone size={12} /> Call
                    </a>
                  )}
                  <button type="button" className="btn-ghost" onClick={() => openContact(o)} style={{ fontSize: 11.5, padding: '5px 9px', color: '#15803d', borderColor: '#86efac' }}>
                    <MessageCircle size={12} /> WhatsApp / Log
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busyId === o.id}
                    onClick={() => setConfirmModal({ order: o, action: 'rescheduled', title: `Reschedule ${label} to Tomorrow?`, body: 'Sets delivery date to tomorrow, marks order rescheduled, and moves linked bags to rescheduled_return.' })}
                    style={{ fontSize: 11.5, padding: '5px 9px' }}
                  >
                    <CalendarClock size={12} /> Reschedule
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busyId === o.id}
                    onClick={() => setConfirmModal({ order: o, action: 'rewash', title: `Send ${label} for Rewash?`, body: 'Flags order as Rewash and moves linked bags back to at_store_intake.' })}
                    style={{ fontSize: 11.5, padding: '5px 9px' }}
                  >
                    <RotateCcw size={12} /> Rewash
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busyId === o.id}
                    onClick={() => setConfirmModal({ order: o, action: 'not_at_location', title: `Mark ${label} Not at Location?`, body: 'Keeps bags on finishing rack and schedules a 7-day weekly check.' })}
                    style={{ fontSize: 11.5, padding: '5px 9px', borderColor: readyWeekly ? '#f59e0b' : undefined, background: readyWeekly ? '#fffbeb' : undefined }}
                  >
                    <UserX size={12} /> Not at Location
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={busyId === o.id}
                    onClick={() => setConfirmModal({ order: o, action: 'no_contact', title: `Mark ${label} No Contact?`, body: 'Marks order unreachable and increments the contact attempt counter.' })}
                    style={{ fontSize: 11.5, padding: '5px 9px' }}
                  >
                    <PhoneOff size={12} /> No Contact
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmModal && (
        <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 420, width: '100%', padding: 20 }}>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>{confirmModal.title}</div>
            <p style={{ fontSize: 13.5, color: '#475569', marginTop: 8, lineHeight: 1.45 }}>{confirmModal.body}</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn-ghost" onClick={() => setConfirmModal(null)}>Cancel</button>
              <button type="button" className="btn-verify" onClick={() => applyDisposition(confirmModal.order, confirmModal.action)}>Confirm</button>
            </div>
          </div>
        </div>
      )}

      {contactModal && (
        <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 480, width: '100%', padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>
                Contact {orderLabel(contactModal)} (Attempts: {attemptCountOf(contactModal)})
              </div>
              <button type="button" onClick={() => setContactModal(null)} style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {WA_TEMPLATES.map((t) => {
                const first = String(contactModal.userName || 'there').trim().split(' ')[0] || 'there';
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => {
                      setContactTemplate(t.key);
                      setContactText(t.body(first, orderLabel(contactModal)));
                    }}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      fontSize: 11.5,
                      fontWeight: 700,
                      border: `1px solid ${contactTemplate === t.key ? '#0369a1' : '#cbd5e1'}`,
                      background: contactTemplate === t.key ? '#0369a1' : '#fff',
                      color: contactTemplate === t.key ? '#fff' : '#334155',
                      cursor: 'pointer',
                    }}
                  >
                    {t.title}
                  </button>
                );
              })}
            </div>
            <textarea
              rows={4}
              value={contactText}
              onChange={(e) => setContactText(e.target.value)}
              style={{ width: '100%', marginTop: 10, padding: 10, borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 13 }}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              {(contactModal.userMobile || contactModal.phone || contactModal.mobile) && (
                <button
                  type="button"
                  className="btn-verify"
                  style={{ background: '#15803d', borderColor: '#15803d' }}
                  onClick={() => logContactAttempt(contactModal, 'whatsapp', contactText, true)}
                >
                  <MessageCircle size={14} /> Send WhatsApp & Log
                </button>
              )}
              <button type="button" className="btn-ghost" onClick={() => logContactAttempt(contactModal, 'call', contactText, false)}>
                <Phone size={14} /> Log Call Attempt
              </button>
              <button type="button" className="btn-ghost" onClick={() => logContactAttempt(contactModal, 'no_answer', contactText || 'No answer', false)}>
                <PhoneOff size={14} /> Log No Answer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
