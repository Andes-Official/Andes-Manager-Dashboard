import React, { useEffect, useMemo, useState } from 'react';
import {
  X, Phone, MapPin, RefreshCw, Loader2, ShoppingBag, Wallet, AlertTriangle, Copy, Check,
  ChevronDown, ChevronUp, CreditCard, Bike, Calendar, Clock, Sparkles, ArrowUpRight, ArrowDownLeft, Award,
} from 'lucide-react';
import {
  fetchCustomerOrders,
  fetchOrderById,
  fetchCustomerWalletSummary,
  fetchCustomerWalletTransactions,
  fetchUserProfile,
} from '../../firebase';
import { buildB2cRow, isPlaceholderPhone, SERVICE_GROUPS, num, isCancelledOrder } from '../../lib/orders';
import { fmtDay, fmtKg } from './shared';
import CustomerAvatar from './CustomerAvatar';

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const isKgLine = (l) => l.group === 'wash_fold' || l.group === 'wash_iron';

// In-memory session caches so reopening the same customer costs 0 Firestore reads.
const ordersCache = new Map();  // cacheKey -> { orders, hasMore, limit }
const walletCache = new Map();  // uid -> { wallet, error }
const profileCache = new Map(); // uid -> { profile, error }
const txCache = new Map();      // uid -> { transactions, error }

export function clearCustomerDrawerCaches() {
  ordersCache.clear();
  walletCache.clear();
  profileCache.clear();
  txCache.clear();
}

function fmtTimestamp(ts) {
  if (!ts) return '—';
  let d = null;
  if (typeof ts.toDate === 'function') {
    try { d = ts.toDate(); } catch { d = null; }
  } else if (ts instanceof Date) {
    d = ts;
  } else if (typeof ts === 'number') {
    d = new Date(ts < 1e11 ? ts * 1000 : ts);
  } else if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    if (!isNaN(parsed)) d = new Date(parsed);
  }
  if (!d || isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
}

function extractCustomerAddress(orders) {
  for (const o of orders || []) {
    const candidates = [
      o.formattedAddress,
      o.pickupAddress,
      o.address,
      o.customerAddress,
      o.location?.address,
      o.location?.formattedAddress,
      o.addressDetails?.fullAddress,
      o.addressDetails?.address,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) return c.trim();
    }
  }
  return '';
}

function DrawerOrderItem({ order, categories, showOrderCustomer = false }) {
  const [open, setOpen] = useState(false);
  const [copiedPayId, setCopiedPayId] = useState(false);
  const row = useMemo(() => buildB2cRow(order, null, categories || {}), [order, categories]);
  const orderNumber = row.globalOrderNumber ? `#${row.globalOrderNumber}` : `#${row.id.slice(-6).toUpperCase()}`;
  const orderAddr = String(
    order.address
    || order.location?.userEnteredAddress
    || order.location?.address
    || order.pickupAddress
    || order.formattedAddress
    || order.customerAddress
    || ''
  ).trim();
  const cancelled = isCancelledOrder(order);
  const walletUsed = num(order.walletAmountUsed);
  const cashbackAmt = num(order.cashback?.amount);
  const couponDisc = num(order.couponDiscount ?? order.discountAmount ?? order.discount);
  const upgrades = Array.isArray(order.upgrades) ? order.upgrades : [];
  const rider = typeof row.pickupRider === 'string' && row.pickupRider
    ? row.pickupRider
    : typeof row.riderName === 'string' ? row.riderName : '';

  const copyPayId = (e) => {
    e.stopPropagation();
    if (!row.payment?.paymentId) return;
    navigator.clipboard?.writeText(row.payment.paymentId);
    setCopiedPayId(true);
    setTimeout(() => setCopiedPayId(false), 1800);
  };

  return (
    <div className={`cd-order-card ${cancelled ? 'cd-order-cancelled' : ''}`}>
      <button type="button" className="cd-order-head" onClick={() => setOpen((v) => !v)}>
        <div className="cd-order-left">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="b2c-id-pill" style={{ cursor: 'pointer' }}>{orderNumber}</span>
            {row.orderStatus && (
              <span className={`b2c-order-status-badge ${cancelled ? 'badge-red' : ''}`}>
                {row.orderStatus}
              </span>
            )}
            {showOrderCustomer && row.customer && (
              <span className="badge badge-gray" style={{ padding: '1px 7px', fontSize: 10 }}>
                {row.customer}{row.phone ? ` · ${row.phone}` : ''}
              </span>
            )}
            {row.rewash?.isRewash && <span className="badge badge-rewash">REWASH</span>}
          </div>
          <div className="ops-muted" style={{ marginTop: 4 }}>
            Pickup {fmtDay(row.pickupDay)}
            {row.dropDay ? ` · Drop ${fmtDay(row.dropDay)}` : ''}
          </div>
          {orderAddr && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 3 }}>
              <MapPin size={11} style={{ color: 'var(--ck-accent-2)', flexShrink: 0, marginTop: 2 }} />
              <span>{orderAddr}</span>
            </div>
          )}
          <div className="cd-order-quick" style={{ flexWrap: 'wrap' }}>
            <span>{row.kg > 0 ? fmtKg(row.kg) : '—'}</span>
            <span>·</span>
            <span>{row.clothes} pcs</span>
            <span>·</span>
            <span className={`badge ${row.payment.status === 'paid' ? 'badge-sky' : row.payment.status === 'failed' ? 'badge-red' : 'badge-amber'}`} style={{ padding: '1px 7px', fontSize: 10 }}>
              {row.payment.status === 'paid' ? 'Paid' : row.payment.status === 'failed' ? 'Failed' : 'Unpaid'} · {row.payment.methodLabel}
            </span>
          </div>
          {row.payment.paymentId && (
            <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                role="button"
                tabIndex={0}
                onClick={copyPayId}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') copyPayId(e); }}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', color: 'var(--ck-text-dim)', padding: '2px 7px', borderRadius: 6,
                }}
                title={`Copy Payment ID: ${row.payment.paymentId}`}
              >
                Pay ID: {row.payment.paymentId}
                {copiedPayId ? <Check size={10} color="var(--ck-accent-2)" /> : <Copy size={10} style={{ opacity: 0.6 }} />}
              </span>
            </div>
          )}
        </div>

        <div className="cd-order-right">
          <span className="cd-order-amt">₹{(row.payment.amount || 0).toLocaleString('en-IN')}</span>
          <span className="cd-order-chevron">{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
        </div>
      </button>

      {open && (
        <div className="cd-order-body">
          {/* Services breakdown */}
          {row.lines.length > 0 ? (
            <table className="ops-lines" style={{ margin: '0 0 8px' }}>
              <tbody>
                {row.lines.map((l) => (
                  <tr key={l.name}>
                    <td>
                      <strong>{l.name}</strong>
                      <span className="ops-muted"> · {groupLabel[l.group] || l.group}</span>
                    </td>
                    <td className="ops-num">
                      {isKgLine(l) && <span style={{ fontWeight: 700 }}>{fmtKg(l.kg)} · </span>}
                      <span>{l.qty} pcs</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="ops-muted" style={{ marginBottom: 8 }}>No service line items recorded.</div>
          )}

          {/* Meta pills: rider, slots, wallet used, cashback, coupon */}
          <div className="cd-order-meta">
            {rider && (
              <span className="b2c-schedule-item">
                <Bike size={12} style={{ color: 'var(--ck-violet)' }} /> Rider: <strong>{rider}</strong>
              </span>
            )}
            {typeof row.pickupSlot === 'string' && row.pickupSlot && (
              <span className="b2c-schedule-item">
                <Calendar size={12} style={{ color: 'var(--ck-accent-2)' }} /> Pickup: {row.pickupSlot}
              </span>
            )}
            {typeof row.dropSlot === 'string' && row.dropSlot && (
              <span className="b2c-schedule-item">
                <Clock size={12} style={{ color: 'var(--ck-accent-2)' }} /> Drop: {row.dropSlot}
              </span>
            )}
            {walletUsed > 0 && (
              <span className="badge badge-purple">
                <Wallet size={11} style={{ marginRight: 3, verticalAlign: -1 }} /> Wallet used: ₹{walletUsed}
              </span>
            )}
            {cashbackAmt > 0 && (
              <span className="badge badge-amber">
                <Sparkles size={11} style={{ marginRight: 3, verticalAlign: -1 }} /> Cashback: +₹{cashbackAmt}
              </span>
            )}
            {couponDisc > 0 && (
              <span className="badge badge-sky">
                Discount: -₹{couponDisc}{order.couponCode ? ` (${order.couponCode})` : ''}
              </span>
            )}
          </div>

          {row.removedServices.length > 0 && (
            <div className="ops-muted" style={{ marginTop: 6 }}>
              Removed services: {row.removedServices.join(', ')}
            </div>
          )}

          {upgrades.length > 0 && (
            <div className="ops-muted" style={{ marginTop: 6 }}>
              Free upgrades: {upgrades.map((u) => `${u.count} ${u.itemType || 'pcs'} (${u.fromService} → ${u.toService})`).join(', ')}
            </div>
          )}

          {row.payment.notes && (
            <div className="ops-muted" style={{ marginTop: 6 }}>
              <CreditCard size={11} style={{ marginRight: 4, verticalAlign: -1 }} /> Note: {row.payment.notes}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CustomerDrawer({ customer, categories = {}, onClose }) {
  const uid = String(customer?.userId || '').trim();
  const phone = String(customer?.phone || '').trim();
  const isPlaceholder = !uid && isPlaceholderPhone(phone);
  const cacheKey = isPlaceholder
    ? `order_${customer?.orderId || customer?.order?.id || `${customer?.name || ''}_${customer?.address || ''}`}`
    : (uid || phone || customer?.name || '');

  const [tab, setTab] = useState('orders'); // 'orders' | 'wallet'
  const [onlyThisPerson, setOnlyThisPerson] = useState(false);
  const [ordersState, setOrdersState] = useState({ loading: true, orders: [], hasMore: false, limit: 30, error: '' });
  const [walletState, setWalletState] = useState({ loading: !!uid, wallet: null, error: null });
  const [profileState, setProfileState] = useState({ loading: !!uid, profile: null });
  const [txState, setTxState] = useState({ loaded: false, loading: false, transactions: [], ledgerAudit: null, paymentRecords: [], error: null });
  const [refreshTick, setRefreshTick] = useState(0);

  // Close on Escape
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 1. Load customer orders + 1-doc wallet balance summary on open (cached per session).
  useEffect(() => {
    if (!customer) return undefined;
    let alive = true;

    const cachedOrders = ordersCache.get(cacheKey);
    if (cachedOrders) {
      setOrdersState({ loading: false, ...cachedOrders, error: '' });
    } else if (isPlaceholder) {
      if (customer?.order) {
        const entry = { orders: [customer.order], hasMore: false, limit: 1 };
        ordersCache.set(cacheKey, entry);
        setOrdersState({ loading: false, ...entry, error: '' });
      } else if (customer?.orderId) {
        setOrdersState((s) => ({ ...s, loading: true, error: '' }));
        fetchOrderById(customer.orderId)
          .then((ord) => {
            if (!alive) return;
            const entry = { orders: ord ? [ord] : [], hasMore: false, limit: 1 };
            ordersCache.set(cacheKey, entry);
            setOrdersState({ loading: false, ...entry, error: '' });
          })
          .catch((err) => {
            if (!alive) return;
            setOrdersState({ loading: false, orders: [], hasMore: false, limit: 1, error: err?.message || 'Could not load order.' });
          });
      } else {
        setOrdersState({ loading: false, orders: [], hasMore: false, limit: 1, error: '' });
      }
    } else {
      setOrdersState((s) => ({ ...s, loading: true, error: '' }));
      fetchCustomerOrders({ userId: uid, phone, max: 30 })
        .then((res) => {
          if (!alive) return;
          const entry = { orders: res.orders, hasMore: res.hasMore, limit: 30 };
          ordersCache.set(cacheKey, entry);
          setOrdersState({ loading: false, ...entry, error: '' });
        })
        .catch((err) => {
          if (!alive) return;
          setOrdersState({ loading: false, orders: [], hasMore: false, limit: 30, error: err?.message || 'Could not load customer orders.' });
        });
    }

    if (uid) {
      const cachedWallet = walletCache.get(uid);
      if (cachedWallet) {
        setWalletState({ loading: false, ...cachedWallet });
      } else {
        setWalletState({ loading: true, wallet: null, error: null });
        fetchCustomerWalletSummary(uid).then((res) => {
          if (!alive) return;
          walletCache.set(uid, res);
          setWalletState({ loading: false, ...res });
        });
      }

      const cachedProfile = profileCache.get(uid);
      if (cachedProfile) {
        setProfileState({ loading: false, ...cachedProfile });
      } else {
        setProfileState({ loading: true, profile: null });
        fetchUserProfile(uid).then((res) => {
          if (!alive) return;
          profileCache.set(uid, res);
          setProfileState({ loading: false, ...res });
        });
      }
    } else {
      setWalletState({ loading: false, wallet: null, error: null });
      setProfileState({ loading: false, profile: null });
    }

    return () => { alive = false; };
  }, [customer, uid, phone, cacheKey, refreshTick]);

  // 2. Lazy-load wallet transactions ONLY when the Wallet tab is opened (cached per session).
  useEffect(() => {
    if (tab !== 'wallet' || !uid) return undefined;
    let alive = true;

    const cachedTx = txCache.get(uid);
    if (cachedTx) {
      setTxState({ loaded: true, loading: false, ...cachedTx });
      return undefined;
    }

    setTxState((s) => ({ ...s, loading: true, error: null }));
    fetchCustomerWalletTransactions(uid, 30).then((res) => {
      if (!alive) return;
      txCache.set(uid, res);
      setTxState({ loaded: true, loading: false, ...res });
    });

    return () => { alive = false; };
  }, [tab, uid, refreshTick]);

  const loadOlderOrders = async () => {
    const nextLimit = (ordersState.limit || 30) + 30;
    setOrdersState((s) => ({ ...s, loading: true }));
    try {
      const res = await fetchCustomerOrders({ userId: uid, phone, max: nextLimit });
      const entry = { orders: res.orders, hasMore: res.hasMore, limit: nextLimit };
      ordersCache.set(cacheKey, entry);
      setOrdersState({ loading: false, ...entry, error: '' });
    } catch (err) {
      setOrdersState((s) => ({ ...s, loading: false, error: err?.message || 'Could not load older orders.' }));
    }
  };

  const handleRefresh = () => {
    ordersCache.delete(cacheKey);
    if (uid) {
      walletCache.delete(uid);
      profileCache.delete(uid);
      txCache.delete(uid);
    }
    setRefreshTick((t) => t + 1);
  };

  // Detect if this UID has multiple distinct names (e.g. shared Rider/WhatsApp account vs order customer name).
  const identityInfo = useMemo(() => {
    const profileName = String(profileState.profile?.name || walletState.wallet?.userName || '').trim();
    const profileEmail = String(profileState.profile?.email || '').trim();
    const seen = new Map();
    const addName = (raw) => {
      const s = String(raw || '').trim();
      if (!s || s.toLowerCase() === 'customer') return;
      const k = s.toLowerCase().replace(/\s+/g, ' ');
      if (!seen.has(k)) seen.set(k, s);
    };
    addName(customer?.name);
    addName(profileName);
    (profileState.profile?.altNames || []).forEach(addName);
    const orderNameCounts = new Map();
    for (const o of ordersState.orders) {
      const n = String(o.customerName || o.userName || o.name || '').trim();
      if (!n || n.toLowerCase() === 'customer') continue;
      addName(n);
      const k = n.toLowerCase().replace(/\s+/g, ' ');
      orderNameCounts.set(k, { name: n, count: (orderNameCounts.get(k)?.count || 0) + 1 });
    }
    const allNames = [...seen.values()];
    const hasMultipleNames = allNames.length > 1;
    const isSharedRider = /^(andes)?rider/i.test(profileName) || /rider\d*@/i.test(profileEmail) || orderNameCounts.size > 1;
    return {
      profileName,
      profileEmail,
      allNames,
      hasMultipleNames,
      isSharedRider,
      orderNameCount: orderNameCounts.size,
    };
  }, [customer?.name, profileState.profile, walletState.wallet, ordersState.orders]);

  const visibleOrders = useMemo(() => {
    if (!onlyThisPerson || !identityInfo.hasMultipleNames) return ordersState.orders;
    const targetPhone = phone.replace(/\D/g, '').slice(-10);
    const targetName = String(customer?.name || '').trim().toLowerCase();
    return ordersState.orders.filter((o) => {
      const oPhone = String(o.userMobile || o.customerNumber || o.phoneNumber || '').replace(/\D/g, '').slice(-10);
      const oName = String(o.customerName || o.userName || o.name || '').trim().toLowerCase();
      if (targetPhone && oPhone && oPhone === targetPhone) return true;
      if (targetName && oName && oName === targetName) return true;
      return false;
    });
  }, [ordersState.orders, onlyThisPerson, identityInfo.hasMultipleNames, phone, customer?.name]);

  const stats = useMemo(() => {
    const live = visibleOrders.filter((o) => !isCancelledOrder(o) && o.isRewash !== true);
    const totalSpent = Math.round(
      live.reduce((sum, o) => sum + num(o.totalCost ?? o.payableAmount ?? o.totalAmount ?? o.amount ?? 0), 0),
    );
    return {
      totalOrders: live.length,
      allCount: visibleOrders.length,
      totalSpent,
    };
  }, [visibleOrders]);

  // Order-level wallet activity (always available from already-fetched orders, even if wallet rules aren't updated yet).
  const orderWalletActivity = useMemo(() => {
    const items = [];
    for (const o of ordersState.orders) {
      const orderNum = o.globalOrderNumber ? `#${o.globalOrderNumber}` : `#${o.id.slice(-6).toUpperCase()}`;
      const used = num(o.walletAmountUsed);
      const cb = num(o.cashback?.amount);
      if (used > 0) {
        items.push({ id: `${o.id}-used`, type: 'debit', amount: used, description: `Wallet used on order ${orderNum}`, timestamp: o.createdAt || o.orderTimestamp });
      }
      if (cb > 0) {
        items.push({ id: `${o.id}-cb`, type: 'credit', amount: cb, description: `Cashback credited for order ${orderNum}`, timestamp: o.cashback?.creditedAt || o.updatedAt || o.createdAt });
      }
    }
    return items;
  }, [ordersState.orders]);

  const address = useMemo(
    () => customer?.address || profileState.profile?.defaultAddress || extractCustomerAddress(ordersState.orders),
    [customer?.address, profileState.profile?.defaultAddress, ordersState.orders],
  );
  const displayPhone = phone || walletState.wallet?.mobile || profileState.profile?.mobile || '';

  const subInfo = useMemo(() => {
    if (customer?.subscription) return customer.subscription;
    const p = profileState.profile;
    if (!p) return null;
    const hasSub = Boolean(p.subscriptionActive || p.subscriptionPlanId || p.subscriptionPlan || p.subscriptionStartDate);
    if (!hasSub) return null;
    const expiryTs = p.subscriptionExpiryDate;
    const expMs = typeof expiryTs?.toMillis === 'function' ? expiryTs.toMillis() : expiryTs ? Date.parse(expiryTs) : null;
    const startTs = p.subscriptionStartDate;
    const stMs = typeof startTs?.toMillis === 'function' ? startTs.toMillis() : startTs ? Date.parse(startTs) : null;
    const active = Boolean(p.subscriptionActive) && (!expMs || Number.isNaN(expMs) || expMs > Date.now());
    return {
      planKind: p.subscriptionPlanKind,
      planPieces: p.subscriptionPlanPieces,
      planKg: p.subscriptionPlanKg,
      planId: p.subscriptionPlanId,
      planLabel: p.subscriptionPlanLabel,
      amount: p.subscriptionAmount,
      startMs: Number.isNaN(stMs) ? null : stMs,
      expiryMs: Number.isNaN(expMs) ? null : expMs,
      active,
      usedKg: p.subscriptionUsedKg,
      note: p.subscriptionGrantNote,
      society: p.society,
      room: p.room,
      ordersCount: ordersState.orders.filter((o) => o.subscriptionOrder === true && !isCancelledOrder(o)).length,
    };
  }, [customer?.subscription, profileState.profile, ordersState.orders]);

  if (!customer) return null;

  return (
    <div className="cd-backdrop" onClick={onClose}>
      <aside className="cd-drawer" onClick={(e) => e.stopPropagation()} aria-label="Customer details">
        {/* Header */}
        <div className="cd-header">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0, flex: 1 }}>
            <CustomerAvatar
              userId={uid}
              phone={displayPhone}
              name={customer.name || walletState.wallet?.userName || 'Customer'}
              photoUrl={profileState.profile?.profilePhotoUrl || ''}
              size={46}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <h2 className="cd-name">{customer.name || walletState.wallet?.userName || 'Customer'}</h2>
              <div className="cd-sub">
                {displayPhone && (
                  <a href={`tel:${displayPhone}`} className="b2c-cust-phone">
                    <Phone size={12} /> {displayPhone}
                  </a>
                )}
                {isPlaceholder && (
                  <span className="badge badge-sky" style={{ fontSize: 10 }}>
                    Individual order (placeholder phone)
                  </span>
                )}
                {uid && <span className="ops-muted" title={uid}>UID: {uid.slice(0, 8)}…</span>}
              </div>
              {address && (
                <div className="cd-address">
                  <MapPin size={12} style={{ flexShrink: 0, marginTop: 2, color: 'var(--ck-accent-2)' }} />
                  <span>{address}</span>
                </div>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={handleRefresh}
              disabled={ordersState.loading || walletState.loading || txState.loading}
              title="Refresh from Firestore"
            >
              <RefreshCw size={16} className={ordersState.loading || txState.loading ? 'spin' : ''} />
            </button>
            <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Multi-name / Shared Account Warning */}
        {identityInfo.hasMultipleNames && (
          <div style={{
            margin: '0 16px 10px', padding: '10px 12px', borderRadius: 12,
            background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', fontSize: 12, color: 'var(--ck-warn)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>
                {identityInfo.isSharedRider
                  ? `Multiple names on this account (${identityInfo.allNames.length} names · Shared/Rider UID)`
                  : `Account has ${identityInfo.allNames.length} different names`}
              </span>
            </div>
            <div style={{ lineHeight: 1.45 }}>
              {identityInfo.profileName && (
                <div>
                  Account profile: <strong>{identityInfo.profileName}</strong>
                  {identityInfo.profileEmail ? ` (${identityInfo.profileEmail})` : ''}
                </div>
              )}
              <div>
                Names seen: <strong>{identityInfo.allNames.slice(0, 6).join(', ')}</strong>
                {identityInfo.allNames.length > 6 ? ` +${identityInfo.allNames.length - 6} more` : ''}
              </div>
            </div>
          </div>
        )}

        {/* Summary Pill */}
        <div className="cd-summary-wrap">
          <div className="b2c-metrics-grid">
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val">{ordersState.loading && !ordersState.orders.length ? '…' : stats.totalOrders}</span>
              <span className="b2c-metric-lbl">Total Orders</span>
            </div>
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val b2c-price-highlight">
                {ordersState.loading && !ordersState.orders.length ? '…' : `₹${stats.totalSpent.toLocaleString('en-IN')}`}
              </span>
              <span className="b2c-metric-lbl">Total Spent</span>
            </div>
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val" style={{ color: 'var(--ck-violet)' }}>
                {walletState.loading
                  ? '…'
                  : walletState.wallet
                    ? `₹${num(walletState.wallet.balance).toLocaleString('en-IN')}`
                    : '—'}
              </span>
              <span className="b2c-metric-lbl">Wallet Balance</span>
            </div>
          </div>
        </div>

        {/* Subscription Plan Card (shown for Subscribers & subscribed regular customers) */}
        {subInfo && (
          <div
            style={{
              margin: '0 16px 10px',
              padding: '11px 13px',
              borderRadius: 12,
              background: subInfo.active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
              border: `1px solid ${subInfo.active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
              fontSize: 12,
              color: 'var(--ck-text)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800 }}>
                <Award size={14} style={{ color: subInfo.active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)' }} />
                <span>
                  {subInfo.planLabel
                    || (subInfo.planKind === 'pieces' && subInfo.planPieces
                      ? `${subInfo.planPieces} pieces`
                      : subInfo.planKg
                        ? `${subInfo.planKg} kg Plan`
                        : subInfo.planId || 'Subscription Plan')}
                </span>
                {subInfo.amount > 0 && (
                  <span style={{ fontWeight: 900, color: 'var(--ck-accent-2)' }}>· ₹{Number(subInfo.amount).toLocaleString('en-IN')}</span>
                )}
              </div>
              <span
                className={`ck-pill ck-pill-xs ${subInfo.active ? 'ck-pill-blue' : 'ck-pill-neutral'}`}
              >
                {subInfo.active ? 'Active Plan' : 'Expired Plan'}
              </span>
            </div>
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11, color: 'var(--ck-text-dim)' }}>
              <span>Started: <strong style={{ color: 'var(--ck-text)' }}>{fmtTimestamp(subInfo.startMs)}</strong></span>
              <span>Expires: <strong style={{ color: 'var(--ck-text)' }}>{fmtTimestamp(subInfo.expiryMs)}</strong></span>
              {subInfo.ordersCount != null && <span>Orders on plan: <strong style={{ color: 'var(--ck-text)' }}>{subInfo.ordersCount}</strong></span>}
              {Number(subInfo.usedKg) > 0 && <span>Used: <strong style={{ color: 'var(--ck-text)' }}>{subInfo.usedKg} kg</strong></span>}
            </div>
            {(subInfo.society || subInfo.room || subInfo.note) && (
              <div style={{ marginTop: 4, fontSize: 11, color: 'var(--ck-text-dim)' }}>
                {[subInfo.society && `Society: ${subInfo.society}`, subInfo.room && `Room: ${subInfo.room}`, subInfo.note && `Note: ${subInfo.note}`]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="cd-tabs">
          <button
            type="button"
            className={`cd-tab ${tab === 'orders' ? 'active' : ''}`}
            onClick={() => setTab('orders')}
          >
            <ShoppingBag size={14} /> Orders ({stats.allCount})
          </button>
          <button
            type="button"
            className={`cd-tab ${tab === 'wallet' ? 'active' : ''}`}
            onClick={() => setTab('wallet')}
          >
            <Wallet size={14} /> Wallet
          </button>
        </div>

        {/* Body */}
        <div className="cd-body">
          {tab === 'orders' ? (
            <>
              {ordersState.error && <div className="form-error">{ordersState.error}</div>}
              {ordersState.loading && ordersState.orders.length === 0 ? (
                <div className="loading-state" style={{ padding: '48px 0' }}>
                  <Loader2 size={20} className="spin" />
                  <span>Loading customer orders…</span>
                </div>
              ) : ordersState.orders.length === 0 ? (
                <div className="ops-muted" style={{ textAlign: 'center', padding: '36px 12px' }}>
                  No orders found for this customer.
                </div>
              ) : (
                <div className="cd-order-list">
                  {identityInfo.hasMultipleNames && (
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                      <button
                        type="button"
                        className={`chip ${!onlyThisPerson ? 'chip-active' : ''}`}
                        onClick={() => setOnlyThisPerson(false)}
                      >
                        All under UID ({ordersState.orders.length})
                      </button>
                      <button
                        type="button"
                        className={`chip ${onlyThisPerson ? 'chip-active' : ''}`}
                        onClick={() => setOnlyThisPerson(true)}
                      >
                        Only {customer.name || 'this customer'}
                      </button>
                    </div>
                  )}
                  {visibleOrders.map((o) => (
                    <DrawerOrderItem
                      key={o.id}
                      order={o}
                      categories={categories}
                      showOrderCustomer={identityInfo.hasMultipleNames && !onlyThisPerson}
                    />
                  ))}
                  {ordersState.hasMore && (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={ordersState.loading}
                      onClick={loadOlderOrders}
                      style={{ width: '100%', justifyContent: 'center' }}
                    >
                      {ordersState.loading ? <Loader2 size={14} className="spin" /> : null} Load older orders
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="cd-wallet-tab">
              {!uid ? (
                <div className="ops-muted" style={{ textAlign: 'center', padding: '28px 12px' }}>
                  This customer has no app account UID (walk-in order), so there is no wallet linked.
                </div>
              ) : (
                <>
                  {/* Wallet Balance Card */}
                  {identityInfo.isSharedRider && (
                    <div style={{
                      marginBottom: 10, padding: '8px 10px', borderRadius: 10,
                      background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', fontSize: 11, color: 'var(--ck-warn)',
                    }}>
                      Shared UID wallet ({identityInfo.profileName || uid.slice(0, 8)}): this balance includes cashback/credits from all orders placed under this account.
                    </div>
                  )}
                  <div className="cd-wallet-card">
                    <div>
                      <div className="cd-wallet-lbl">Current Wallet Balance</div>
                      <div className="cd-wallet-bal">
                        {walletState.loading
                          ? 'Loading…'
                          : walletState.wallet
                            ? `₹${num(walletState.wallet.balance).toLocaleString('en-IN')}`
                            : walletState.error
                              ? 'Unavailable'
                              : '₹0'}
                      </div>
                      {walletState.wallet?.updatedAt && (
                        <div className="ops-muted" style={{ marginTop: 4 }}>
                          Updated {fmtTimestamp(walletState.wallet.updatedAt)}
                        </div>
                      )}
                    </div>
                    {walletState.wallet?.firstOrderBonusCredited && (
                      <span className="badge badge-sky">First-order bonus credited</span>
                    )}
                  </div>

                  {(walletState.error || txState.error) && (
                    <div className="cd-perm-note">
                      <strong>Wallet read permission needed:</strong>{' '}
                      {String(txState.error || walletState.error).includes('permission')
                        ? 'Update Firestore Rules on wallets/{userId} and wallets/{userId}/transactions to allow isOps() || isManagerPortal() read access.'
                        : String(txState.error || walletState.error)}
                    </div>
                  )}

                  {/* Ledger Integrity / Fraud Check Banner */}
                  {txState.ledgerAudit && (txState.ledgerAudit.hasLedgerMismatch || txState.ledgerAudit.hasNegativeAmountBug) && (
                    <div
                      style={{
                        marginTop: 10,
                        marginBottom: 10,
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: `1px solid ${txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger-border)' : 'var(--ck-warn-border)'}`,
                        background: txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger-soft)' : 'var(--ck-warn-soft)',
                        color: txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger)' : 'var(--ck-warn)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ fontWeight: 800 }}>
                        {txState.ledgerAudit.hasLedgerMismatch
                          ? `Ledger Mismatch: ${txState.ledgerAudit.unloggedDelta > 0 ? `+₹${txState.ledgerAudit.unloggedDelta} unlogged credits` : `₹${txState.ledgerAudit.unloggedDelta} unlogged debits`}`
                          : `Legacy negative-debit entry normalized (${txState.ledgerAudit.negativeAmountBugCount})`}
                      </div>
                      <div style={{ fontSize: 11, marginTop: 3 }}>
                        Actual balance: <b>₹{num(txState.ledgerAudit.actualBalance).toLocaleString('en-IN')}</b> · Logged net: <b>₹{num(txState.ledgerAudit.ledgerNet).toLocaleString('en-IN')}</b> (Credited +₹{num(txState.ledgerAudit.ledgerCredited).toLocaleString('en-IN')}, Debited −₹{num(txState.ledgerAudit.ledgerDebited).toLocaleString('en-IN')})
                      </div>
                    </div>
                  )}

                  {/* Wallet Transactions Ledger */}
                  <div className="cd-section-title">Wallet Transactions ({txState.transactions.length})</div>
                  {txState.loading ? (
                    <div className="loading-state" style={{ padding: '32px 0' }}>
                      <Loader2 size={18} className="spin" />
                      <span>Loading wallet transactions…</span>
                    </div>
                  ) : txState.transactions.length > 0 ? (
                    <div className="cd-tx-list">
                      {txState.transactions.map((tx) => {
                        const isCredit = String(tx.type || '').toLowerCase() === 'credit';
                        const absAmt = Math.abs(num(tx.amount));
                        return (
                          <div key={tx.id} className="cd-tx-row">
                            <div className={`cd-tx-icon ${isCredit ? 'credit' : 'debit'}`}>
                              {isCredit ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                            </div>
                            <div className="cd-tx-info">
                              <div className="cd-tx-desc">
                                {tx.description || (isCredit ? 'Wallet credit' : 'Wallet debit')}
                                {tx.hadNegativeAmountBug && (
                                  <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 6, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)' }}>
                                    Legacy −ve raw ({tx.rawAmount})
                                  </span>
                                )}
                              </div>
                              <div className="ops-muted">{fmtTimestamp(tx.timestampMs || tx.timestamp || tx.createdAt)}</div>
                            </div>
                            <div className={`cd-tx-amt ${isCredit ? 'credit' : 'debit'}`}>
                              {isCredit ? '+' : '−'}₹{absAmt.toLocaleString('en-IN')}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : !txState.error ? (
                    <div className="ops-muted" style={{ padding: '12px 0' }}>
                      No wallet transactions recorded yet.
                    </div>
                  ) : null}

                  {/* Gateway Top-ups & Pre-CF Payment Records */}
                  {Array.isArray(txState.paymentRecords) && txState.paymentRecords.length > 0 && (
                    <>
                      <div className="cd-section-title" style={{ marginTop: 16 }}>
                        Gateway Top-ups &amp; Payments ({txState.paymentRecords.length})
                      </div>
                      <div className="cd-tx-list">
                        {txState.paymentRecords.map((p) => (
                          <div key={p.id} className="cd-tx-row">
                            <div className="cd-tx-icon credit">
                              <CreditCard size={14} />
                            </div>
                            <div className="cd-tx-info">
                              <div className="cd-tx-desc">{p.gateway} · {p.purpose || 'Payment'} ({p.state || '—'})</div>
                              <div className="ops-muted">{fmtTimestamp(p.createdAtMs)} · {p.merchantTransactionId}</div>
                            </div>
                            <div className="cd-tx-amt credit">₹{num(p.amount).toLocaleString('en-IN')}</div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {/* Order-derived wallet activity fallback */}
                  {orderWalletActivity.length > 0 && txState.transactions.length === 0 && (
                    <>
                      <div className="cd-section-title" style={{ marginTop: 16 }}>
                        From Order Records (Wallet Used / Cashback)
                      </div>
                      <div className="cd-tx-list">
                        {orderWalletActivity.map((tx) => {
                          const isCredit = tx.type === 'credit';
                          return (
                            <div key={tx.id} className="cd-tx-row">
                              <div className={`cd-tx-icon ${isCredit ? 'credit' : 'debit'}`}>
                                {isCredit ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                              </div>
                              <div className="cd-tx-info">
                                <div className="cd-tx-desc">{tx.description}</div>
                                <div className="ops-muted">{fmtTimestamp(tx.timestamp)}</div>
                              </div>
                              <div className={`cd-tx-amt ${isCredit ? 'credit' : 'debit'}`}>
                                {isCredit ? '+' : '-'}₹{tx.amount.toLocaleString('en-IN')}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
