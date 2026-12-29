import React, { useEffect, useMemo, useState } from 'react';
import { Search, Loader2, Phone, MapPin, RefreshCw, Users, IndianRupee, ShoppingBag } from 'lucide-react';
import { fetchSubscribers } from '../../firebase';
import { EmptyState, Tile } from './shared';
import { useOpsNavigation } from '../../context/OpsNavigationContext';

const fmtDate = (ms) => (ms
  ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
  : '—');
const rupees = (n) => `₹${(n || 0).toLocaleString('en-IN')}`;

function planText(s) {
  if (s.planKind === 'pieces' && s.planPieces) return `${s.planPieces} pieces`;
  if (s.planKg) return `${s.planKg} kg`;
  return s.planId || 'Plan';
}

function SubscriberCard({ s, onOpenCustomer }) {
  const place = [s.society, s.area].filter(Boolean).join(', ');
  return (
    <div className="card b2c-card ops-row">
      <div className="b2c-card-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ck-link-btn"
            style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}
            onClick={() => onOpenCustomer?.(s)}
            title="View full subscription, orders & wallet"
          >
            {s.name || 'Customer'}
          </button>
          <span className={`ck-pill ck-pill-xs ${s.active ? 'ck-pill-ok' : 'ck-pill-neutral'}`}>
            <span className={`ck-dot ${s.active ? 'ck-dot-ok' : 'ck-dot-neutral'}`} />
            {s.active ? 'Active' : 'Expired'}
          </span>
        </div>
        <span className="ck-pill ck-pill-xs ck-pill-violet tabular">{planText(s)} · {rupees(s.amount)}</span>
      </div>

      <div className="b2c-customer-row">
        {s.phone ? (
          <a href={`tel:${s.phone}`} className="b2c-cust-phone"><Phone size={12} /> {s.phone}</a>
        ) : <span className="ops-muted">No phone</span>}
      </div>

      <div className="b2c-schedule-strip" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
        <span className="b2c-schedule-item">
          <MapPin size={12} style={{ color: 'var(--ck-accent-2)' }} />
          <span>Society: <strong>{s.society || '—'}</strong></span>
          <span>· Room / flat: <strong>{s.room || '—'}</strong></span>
        </span>
        {s.address && <span className="ops-muted" style={{ fontSize: 12 }}>{s.address}</span>}
        {!s.address && place && <span className="ops-muted" style={{ fontSize: 12 }}>{place}</span>}
      </div>

      <div className="b2c-metrics-grid">
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val">{s.ordersCount ?? 0}</span>
          <span className="b2c-metric-lbl">Orders placed</span>
        </div>
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val" style={{ fontSize: 14 }}>{fmtDate(s.startMs)}</span>
          <span className="b2c-metric-lbl">Started</span>
        </div>
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val" style={{ fontSize: 14 }}>{fmtDate(s.expiryMs)}</span>
          <span className="b2c-metric-lbl">Expires</span>
        </div>
      </div>
      <div className="ops-muted" style={{ fontSize: 12 }}>
        Last order: {fmtDate(s.lastOrderMs)}{s.usedKg ? ` · ${s.usedKg} kg used` : ''}{s.note ? ` · ${s.note}` : ''}
      </div>
    </div>
  );
}

const SUBS_CACHE_KEY = 'andes_mgr_subscribers_cache_v1';
const SUBS_CACHE_TTL_MS = 5 * 60 * 1000;
let memSubsCache = null;
let memSubsAt = 0;

export function clearSubscribersCache() {
  memSubsCache = null;
  memSubsAt = 0;
  try {
    window.sessionStorage.removeItem(SUBS_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

function readCachedSubs() {
  if (memSubsCache && Date.now() - memSubsAt < SUBS_CACHE_TTL_MS) return memSubsCache;
  try {
    const raw = window.sessionStorage.getItem(SUBS_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed?.list) && Date.now() - (parsed.savedAt || 0) < SUBS_CACHE_TTL_MS) {
      memSubsCache = parsed.list;
      memSubsAt = parsed.savedAt || Date.now();
      return parsed.list;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeCachedSubs(list) {
  const now = Date.now();
  memSubsCache = list;
  memSubsAt = now;
  try {
    window.sessionStorage.setItem(SUBS_CACHE_KEY, JSON.stringify({ list, savedAt: now }));
  } catch {
    // ignore storage errors
  }
}

/** Subscription section: everyone who bought a plan, with contact, society, room and orders placed. */
export default function SubscribersTab() {
  const { openCustomer } = useOpsNavigation();
  const [subs, setSubs] = useState(() => readCachedSubs());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [show, setShow] = useState('all'); // all | active | expired

  const load = (force = false) => {
    if (!force && subs !== null) return;
    setRefreshing(true);
    setError('');
    fetchSubscribers()
      .then((list) => {
        writeCachedSubs(list);
        setSubs(list);
      })
      .catch((err) => {
        console.error(err);
        setError(err.message || 'Could not load subscribers.');
        if (subs === null) setSubs([]);
      })
      .finally(() => setRefreshing(false));
  };
  useEffect(() => { if (subs === null) load(true); }, []);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (subs || []).filter((s) => {
      if (show === 'active' && !s.active) return false;
      if (show === 'expired' && s.active) return false;
      if (!q) return true;
      return [s.name, s.phone, s.society, s.room, s.area, s.address].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [subs, search, show]);

  if (subs === null) {
    return <div className="loading-state"><Loader2 size={22} className="spin" /><span>Loading subscribers…</span></div>;
  }

  const active = subs.filter((s) => s.active).length;
  const revenue = subs.reduce((t, s) => t + (s.amount || 0), 0);
  const orders = subs.reduce((t, s) => t + (s.ordersCount || 0), 0);

  return (
    <div>
      <div className="overview-widgets-grid ops-grid-3" style={{ marginBottom: 14 }}>
        <Tile tone="blue" icon={<Users size={16} />} label="Subscribers" value={subs.length} sub={`${active} active`} />
        <Tile tone="sky" icon={<IndianRupee size={16} />} label="Subscription revenue" value={rupees(revenue)} sub="Plan amounts paid" />
        <Tile tone="purple" icon={<ShoppingBag size={16} />} label="Orders on plans" value={orders} sub="Since each plan started" />
      </div>

      <div className="toolbar" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <div className="search-wrap" style={{ flex: 1 }}>
          <Search size={16} className="search-icon" />
          <input className="search-input" placeholder="Search name, phone, society or room" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <button type="button" className="btn-ghost" disabled={refreshing} onClick={() => load(true)} title="Reload">
          <RefreshCw size={14} className={refreshing ? 'spin' : ''} /> {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="chip-row">
        {[['all', `All (${subs.length})`], ['active', `Active (${active})`], ['expired', `Expired (${subs.length - active})`]].map(([id, label]) => (
          <button key={id} className={`chip ${show === id ? 'chip-active' : ''}`} onClick={() => setShow(id)}>{label}</button>
        ))}
      </div>

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
      {list.length === 0 ? (
        <EmptyState title="No subscribers found" sub="Try another search or filter." />
      ) : (
        <div className="ops-cards">
          {list.map((s) => (
            <SubscriberCard
              key={s.uid}
              s={s}
              onOpenCustomer={(sub) =>
                openCustomer({
                  userId: sub.uid,
                  name: sub.name,
                  phone: sub.phone,
                  address: sub.address,
                  subscription: sub,
                })
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
