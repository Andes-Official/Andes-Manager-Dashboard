import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Award,
  Bike,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  CreditCard,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import {
  fetchCustomerOrders,
  fetchCustomerWalletSummary,
  fetchCustomerWalletTransactions,
  fetchOrderById,
  fetchUserProfile,
} from '../../firebase';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { buildB2cRow, cleanServiceName, getCanonicalPaymentPill, isCancelledOrder, isPlaceholderPhone, isTestOrderLike, num, SERVICE_GROUPS } from '../../lib/orders';
import { buildAdminSubscriberUrl } from '../../lib/portalEnv';
import { fmtDay, fmtKg } from './shared';
import { SlidingTabs, StatusPill } from '../ui';
import CustomerAvatar, { clearAvatarPhotoCache, seedAvatarPhotoCache } from './CustomerAvatar';

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const isKgLine = (l) => l.group === 'wash_fold' || l.group === 'wash_iron';

// In-memory session caches so reopening the same customer costs 0 Firestore reads.
const ordersCache = new Map();
const walletCache = new Map();
const profileCache = new Map();
const txCache = new Map();

export function clearCustomerDrawerCaches() {
  ordersCache.clear();
  walletCache.clear();
  profileCache.clear();
  txCache.clear();
  clearAvatarPhotoCache();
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
    if (!Number.isNaN(parsed)) d = new Date(parsed);
  }
  if (!d || Number.isNaN(d.getTime())) return '—';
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

function extractBagCodes(order) {
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const s = String(val || '').trim().toUpperCase();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  if (Array.isArray(order?.bags)) {
    order.bags.forEach((b) => push(typeof b === 'string' ? b : (b?.bagCode || b?.short_code || b?.bagId || b?.bag_id)));
  }
  if (Array.isArray(order?.juteBagIds)) order.juteBagIds.forEach(push);
  if (Array.isArray(order?.receivedJuteBagIds)) order.receivedJuteBagIds.forEach(push);
  return out;
}

function statusDotClass(status, cancelled) {
  if (cancelled) return 'ck-dot-rose';
  const s = String(status || '').toLowerCase();
  if (s.includes('deliver') || s.includes('complet')) return 'ck-dot-ok';
  if (s.includes('ready') || s.includes('out for')) return 'ck-dot-blue';
  if (s.includes('hold') || s.includes('delay') || s.includes('pend')) return 'ck-dot-amber';
  return 'ck-dot-neutral';
}

function normalizeWaPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return digits;
}

function DrawerOrderItem({ order, categories, showOrderCustomer = false }) {
  const { openOrderDetails, openOrderEditor, openBag, openRider, openOrderInAllOrders } = useOpsNavigation();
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
    || '',
  ).trim();
  const cancelled = isCancelledOrder(order);
  const bagCodes = useMemo(() => extractBagCodes(order), [order]);
  const walletUsed = num(order.walletAmountUsed);
  const cashbackAmt = num(order.cashback?.amount);
  const couponDisc = num(order.couponDiscount ?? order.discountAmount ?? order.discount);
  const upgrades = Array.isArray(order.upgrades) ? order.upgrades : [];
  const rider = typeof row.pickupRider === 'string' && row.pickupRider
    ? row.pickupRider
    : typeof row.riderName === 'string' ? row.riderName : '';
  const riderId = String(order.deliveryRiderId || order.pickupRiderId || order.riderId || rider || '').trim();

  const copyPayId = (e) => {
    e.stopPropagation();
    if (!row.payment?.paymentId) return;
    navigator.clipboard?.writeText(row.payment.paymentId);
    setCopiedPayId(true);
    window.setTimeout(() => setCopiedPayId(false), 1800);
  };

  const payPill = getCanonicalPaymentPill(row);
  const payTone = payPill.tone;
  const payLabel = payPill.label;

  return (
    <div
      style={{
        border: '1px solid var(--ck-border)',
        borderRadius: 12,
        background: 'var(--ck-surface)',
        overflow: 'hidden',
        opacity: cancelled ? 0.72 : 1,
      }}
    >
      <div
        style={{
          padding: '12px 14px',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ck-link-btn tabular"
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}
              onClick={(e) => { e.stopPropagation(); openOrderEditor(row.id); }}
              title="Open Order Editor"
            >
              {orderNumber}
            </button>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--ck-text-dim)', fontWeight: 500 }}>
              <span className={`ck-dot ${statusDotClass(row.orderStatus, cancelled)}`} />
              <span style={{ textTransform: 'capitalize' }}>{row.orderStatus || 'Pending'}</span>
            </span>
            {row.rewash?.isRewash && <StatusPill tone="violet" size="xs" label="Rewash" />}
            {isTestOrderLike(row) && <StatusPill tone="warn" size="xs" label="Test Order" />}
            {showOrderCustomer && row.customer && (
              <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>
                · {row.customer}
              </span>
            )}
          </div>

          <div className="tabular" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 5 }}>
            <span>Pickup {fmtDay(row.pickupDay)}{row.dropDay ? ` · Drop ${fmtDay(row.dropDay)}` : ''}</span>
            <span>·</span>
            <span>{row.kg > 0 ? fmtKg(row.kg) : '—'}</span>
            <span>·</span>
            <span>{row.clothes} pcs</span>
            <StatusPill tone={payTone} size="xs" label={payLabel} />
            {payPill.passBadge && <StatusPill tone="blue" size="xs" label="Andes Pass" />}
          </div>

          {orderAddr && (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 5, lineHeight: 1.35 }}>
              <MapPin size={11} style={{ color: 'var(--ck-text-muted)', flexShrink: 0, marginTop: 2 }} />
              <span>{orderAddr}</span>
            </div>
          )}

          {bagCodes.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
              {bagCodes.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={(e) => { e.stopPropagation(); openBag(code); }}
                  title={`Inspect bag ${code}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 7px',
                    borderRadius: 6,
                    border: '1px solid var(--ck-accent-border)',
                    background: 'var(--ck-accent-soft)',
                    color: 'var(--ck-accent-2)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Package size={10} /> {code}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
          <span className="tabular" style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>
            ₹{(row.payment.amount || 0).toLocaleString('en-IN')}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="ck-btn-ghost"
              style={{ padding: '3px 7px', fontSize: 10.5, borderRadius: 7, color: 'var(--ck-accent-2)' }}
              onClick={(e) => { e.stopPropagation(); openOrderDetails(row); }}
              title="Open order details"
            >
              Details
            </button>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ padding: '3px 7px', fontSize: 10.5, borderRadius: 7 }}
              onClick={(e) => { e.stopPropagation(); openOrderEditor(row.id); }}
              title="Edit order"
            >
              <Edit3 size={11} /> Edit
            </button>
            <button
              type="button"
              className="ck-icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
              aria-label={open ? 'Collapse order preview' : 'Expand order preview'}
              aria-expanded={open}
            >
              {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          </div>
        </div>
      </div>

      {open && (
        <div
          style={{
            borderTop: '1px solid var(--ck-border)',
            background: 'var(--ck-surface-2)',
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {row.lines.length > 0 ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <tbody>
                {row.lines.map((l) => (
                  <tr key={l.name} style={{ borderBottom: '1px solid var(--ck-border)' }}>
                    <td style={{ padding: '5px 0', color: 'var(--ck-text)' }}>
                      <strong>{l.name}</strong>
                      <span style={{ color: 'var(--ck-text-muted)' }}> · {groupLabel[l.group] || l.group}</span>
                    </td>
                    <td className="tabular" style={{ padding: '5px 0', textAlign: 'right', color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                      {isKgLine(l) ? `${fmtKg(l.kg)} · ` : ''}{l.qty} pcs
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>No service line items recorded.</div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
            {rider && (
              <button
                type="button"
                className="ck-link-btn"
                style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}
                onClick={() => openRider(riderId)}
                title="Open rider details"
              >
                <Bike size={12} style={{ color: 'var(--ck-accent-2)' }} /> Rider: <strong style={{ color: 'var(--ck-text)' }}>{rider}</strong>
              </button>
            )}
            {typeof row.pickupSlot === 'string' && row.pickupSlot && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Calendar size={11} /> Pickup: {row.pickupSlot}
              </span>
            )}
            {typeof row.dropSlot === 'string' && row.dropSlot && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Clock size={11} /> Drop: {row.dropSlot}
              </span>
            )}
            {walletUsed > 0 && <StatusPill tone="violet" size="xs" label={`Wallet -₹${walletUsed}`} />}
            {cashbackAmt > 0 && <StatusPill tone="warn" size="xs" label={`Cashback +₹${cashbackAmt}`} />}
            {couponDisc > 0 && <StatusPill tone="blue" size="xs" label={`Discount -₹${couponDisc}${order.couponCode ? ` (${order.couponCode})` : ''}`} />}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            {row.payment.paymentId ? (
              <button
                type="button"
                onClick={copyPayId}
                title={`Copy Payment ID: ${row.payment.paymentId}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 10.5,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  background: 'var(--ck-surface)',
                  border: '1px solid var(--ck-border-strong)',
                  color: 'var(--ck-text-dim)',
                  padding: '3px 8px',
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                Pay ID: {row.payment.paymentId}
                {copiedPayId ? <Check size={10} color="var(--ck-ok)" /> : <Copy size={10} />}
              </button>
            ) : <span />}

            <button
              type="button"
              className="ck-link-btn"
              style={{ fontSize: 11.5, color: 'var(--ck-accent-2)' }}
              onClick={() => openOrderDetails(row)}
            >
              Open details
            </button>
            <button
              type="button"
              className="ck-link-btn"
              style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}
              onClick={() => openOrderInAllOrders(row.id)}
            >
              View in All Orders
            </button>
          </div>

          {row.removedServices.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>Removed: {row.removedServices.join(', ')}</div>
          )}
          {upgrades.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
              Upgrades: {upgrades.map((u) => `${u.count} ${u.itemType || 'pcs'} (${u.fromService} -> ${u.toService})`).join(', ')}
            </div>
          )}
          {row.payment.notes && (
            <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 5 }}>
              <CreditCard size={11} /> {row.payment.notes}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function CustomerDrawer({ customer, categories = {}, isAdmin = false, isDeveloper = false, onClose }) {
  const uid = String(customer?.userId || '').trim();
  const phone = String(customer?.phone || '').trim();
  const isPlaceholder = !uid && isPlaceholderPhone(phone);
  const cacheKey = isPlaceholder
    ? `order_${customer?.orderId || customer?.order?.id || `${customer?.name || ''}_${customer?.address || ''}`}`
    : (uid || phone || customer?.name || '');

  const [tab, setTab] = useState('orders');
  const [onlyThisPerson, setOnlyThisPerson] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [ordersState, setOrdersState] = useState({ loading: true, orders: [], hasMore: false, limit: 30, error: '' });
  const [walletState, setWalletState] = useState({ loading: Boolean(uid), wallet: null, error: null });
  const [profileState, setProfileState] = useState({ loading: Boolean(uid), profile: null });
  const [txState, setTxState] = useState({ loaded: false, loading: false, transactions: [], ledgerAudit: null, paymentRecords: [], error: null });
  const [refreshTick, setRefreshTick] = useState(0);

  const copyPhoneTimerRef = useRef(null);
  useOverlayEscape(Boolean(customer), () => onClose?.());
  useEffect(() => () => {
    if (copyPhoneTimerRef.current) window.clearTimeout(copyPhoneTimerRef.current);
  }, []);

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
          if (res?.profile) {
            seedAvatarPhotoCache(uid, res.profile.profilePhotoUrl || '', res.profile.mobile || phone || '');
          }
          profileCache.set(uid, res);
          setProfileState({ loading: false, ...res });
        });
      }
    } else {
      setWalletState({ loading: false, wallet: null, error: null });
      setProfileState({ loading: false, profile: null });
    }

    return () => { alive = false; };
  }, [customer, uid, phone, cacheKey, isPlaceholder, refreshTick]);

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
    return {
      profileName,
      profileEmail,
      allNames,
      hasMultipleNames: allNames.length > 1,
      isSharedRider: /^(andes)?rider/i.test(profileName) || /rider\d*@/i.test(profileEmail) || orderNameCounts.size > 1,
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
    const live = visibleOrders.filter((o) => !isCancelledOrder(o) && o.isRewash !== true && !isTestOrderLike(o));
    const totalSpent = Math.round(
      live.reduce((sum, o) => sum + num(o.totalCost ?? o.payableAmount ?? o.totalAmount ?? o.amount ?? 0), 0),
    );
    return { totalOrders: live.length, allCount: visibleOrders.length, totalSpent };
  }, [visibleOrders]);

  const orderWalletActivity = useMemo(() => {
    const items = [];
    for (const o of ordersState.orders) {
      const orderNum = o.globalOrderNumber ? `#${o.globalOrderNumber}` : `#${o.id.slice(-6).toUpperCase()}`;
      const used = num(o.walletAmountUsed);
      const cb = num(o.cashback?.amount);
      if (used > 0) items.push({ id: `${o.id}-used`, type: 'debit', amount: used, description: `Wallet used on order ${orderNum}`, timestamp: o.createdAt || o.orderTimestamp });
      if (cb > 0) items.push({ id: `${o.id}-cb`, type: 'credit', amount: cb, description: `Cashback credited for order ${orderNum}`, timestamp: o.cashback?.creditedAt || o.updatedAt || o.createdAt });
    }
    return items;
  }, [ordersState.orders]);

  const address = useMemo(
    () => customer?.address || profileState.profile?.defaultAddress || extractCustomerAddress(ordersState.orders),
    [customer?.address, profileState.profile?.defaultAddress, ordersState.orders],
  );
  const displayPhone = phone || walletState.wallet?.mobile || profileState.profile?.mobile || '';
  const waPhone = normalizeWaPhone(displayPhone);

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
    const active = Boolean(p.subscriptionActive) && !p.subscriptionRevoked && (!expMs || Number.isNaN(expMs) || expMs > Date.now());
    return {
      planKind: p.subscriptionPlanKind,
      planPieces: p.subscriptionPlanPieces,
      usedPieces: p.subscriptionUsedPieces,
      planKg: p.subscriptionPlanKg,
      freePickups: p.subscriptionFreePickups,
      usedPickups: p.subscriptionUsedPickups,
      planId: p.subscriptionPlanId,
      planLabel: p.isEmployeeBenefit ? 'Employee Benefit' : p.subscriptionPlanLabel,
      isEmployeeBenefit: Boolean(p.isEmployeeBenefit),
      startMs: Number.isNaN(stMs) ? null : stMs,
      expiryMs: Number.isNaN(expMs) ? null : expMs,
      active,
      usedKg: p.subscriptionUsedKg,
      note: p.subscriptionGrantNote,
      society: p.society,
      room: p.room,
      ordersCount: ordersState.orders.filter((o) => (o.subscriptionOrder === true || o.usesSubscription === true) && !isCancelledOrder(o)).length,
    };
  }, [customer?.subscription, profileState.profile, ordersState.orders]);

  const passInfo = useMemo(() => {
    const p = profileState.profile;
    if (!p || !p.passActive) return null;
    const expiryTs = p.passExpiryDate;
    const expMs = typeof expiryTs?.toMillis === 'function' ? expiryTs.toMillis() : expiryTs ? Date.parse(expiryTs) : null;
    const active = Boolean(p.passActive) && (!expMs || Number.isNaN(expMs) || expMs > Date.now());
    if (!active) return null;
    return {
      label: p.passLabel || 'Andes Pass',
      expiryMs: Number.isNaN(expMs) ? null : expMs,
      freeDeliveryThreshold: p.passFreeDeliveryThreshold || 149,
      steamIronPrice: p.passSteamIronPrice || 10,
      inherited: Boolean(p.passInheritedFromEmployeeBenefit),
    };
  }, [profileState.profile]);

  const canSeeAdminBacklink = Boolean(isAdmin || isDeveloper);

  if (!customer || typeof document === 'undefined') return null;

  const copyPhone = () => {
    if (!displayPhone) return;
    Promise.resolve(navigator.clipboard?.writeText(displayPhone)).catch(() => {});
    setCopiedPhone(true);
    if (copyPhoneTimerRef.current) window.clearTimeout(copyPhoneTimerRef.current);
    copyPhoneTimerRef.current = window.setTimeout(() => setCopiedPhone(false), 1600);
  };

  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9250,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(5px)',
        WebkitBackdropFilter: 'blur(5px)',
        display: 'flex',
        justifyContent: 'flex-end',
        fontFamily: 'var(--ck-font)',
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Customer dossier"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          height: '100dvh',
          background: 'var(--ck-rail)',
          borderLeft: '1px solid var(--ck-border-strong)',
          boxShadow: 'var(--ck-shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          color: 'var(--ck-text)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 20px 14px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-rail)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0, flex: 1 }}>
              <CustomerAvatar
                userId={uid}
                phone={displayPhone}
                name={customer.name || walletState.wallet?.userName || 'Customer'}
                photoUrl={profileState.profile?.profilePhotoUrl || ''}
                size={44}
              />
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 style={{ margin: 0, fontSize: 17.5, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--ck-text)', lineHeight: 1.25 }}>
                  {customer.name || walletState.wallet?.userName || 'Customer'}
                </h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  {displayPhone && (
                    <>
                      <a
                        href={`tel:${displayPhone}`}
                        className="ck-btn-secondary tabular"
                        style={{ padding: '4px 9px', fontSize: 11.5, textDecoration: 'none' }}
                      >
                        <Phone size={11.5} /> {displayPhone}
                      </a>
                      <button
                        type="button"
                        className="ck-icon-btn"
                        style={{ width: 26, height: 26, borderRadius: 7 }}
                        onClick={copyPhone}
                        title="Copy phone number"
                        aria-label="Copy phone number"
                      >
                        {copiedPhone ? <Check size={12} style={{ color: 'var(--ck-ok)' }} /> : <Copy size={12} />}
                      </button>
                      {waPhone && (
                        <a
                          href={`https://wa.me/${waPhone}`}
                          target="_blank"
                          rel="noreferrer"
                          className="ck-btn-secondary"
                          style={{ padding: '4px 8px', fontSize: 11, textDecoration: 'none' }}
                          title="Open WhatsApp chat"
                        >
                          <MessageCircle size={11.5} /> WhatsApp
                        </a>
                      )}
                    </>
                  )}
                  {isPlaceholder && <StatusPill tone="warn" size="xs" label="Placeholder phone" />}
                  {uid && (
                    <span
                      title={uid}
                      style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontSize: 10,
                        color: 'var(--ck-text-muted)',
                        padding: '2px 6px',
                        borderRadius: 5,
                        border: '1px solid var(--ck-border)',
                        background: 'var(--ck-surface)',
                      }}
                    >
                      {uid.slice(0, 8)}
                    </span>
                  )}
                </div>
                {address && (
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 5, fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 8, lineHeight: 1.4 }}>
                    <MapPin size={12} style={{ flexShrink: 0, marginTop: 2, color: 'var(--ck-text-muted)' }} />
                    <span>{address}</span>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="ck-icon-btn"
                onClick={handleRefresh}
                disabled={ordersState.loading || walletState.loading || txState.loading}
                title="Refresh customer data"
                aria-label="Refresh"
              >
                <RefreshCw size={14} className={ordersState.loading || txState.loading ? 'spin' : ''} />
              </button>
              <button type="button" className="ck-icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">
                <X size={15} />
              </button>
            </div>
          </div>

          {/* 4-column hairline stat strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              marginTop: 14,
              borderRadius: 12,
              border: '1px solid var(--ck-border)',
              background: 'var(--ck-surface)',
              overflow: 'hidden',
            }}
          >
            {[
              { label: 'Orders', value: ordersState.loading && !ordersState.orders.length ? '…' : String(stats.totalOrders) },
              { label: 'Total Spent', value: ordersState.loading && !ordersState.orders.length ? '…' : `₹${stats.totalSpent.toLocaleString('en-IN')}` },
              { label: 'Wallet', value: walletState.loading ? '…' : walletState.wallet ? `₹${num(walletState.wallet.balance).toLocaleString('en-IN')}` : '—' },
              { label: 'Plan', value: subInfo ? (subInfo.active ? 'Active' : 'Expired') : 'Standard' },
            ].map((stat, idx) => (
              <div
                key={stat.label}
                style={{
                  padding: '9px 10px',
                  borderRight: idx < 3 ? '1px solid var(--ck-border)' : 'none',
                  textAlign: 'center',
                }}
              >
                <div className="tabular" style={{ fontSize: 13.5, fontWeight: 700, color: stat.label === 'Plan' && subInfo?.active ? 'var(--ck-ok)' : 'var(--ck-text)' }}>
                  {stat.value}
                </div>
                <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--ck-text-muted)', marginTop: 2 }}>
                  {stat.label}
                </div>
              </div>
            ))}
          </div>

          {identityInfo.hasMultipleNames && (
            <div
              style={{
                marginTop: 10,
                padding: '8px 11px',
                borderRadius: 10,
                border: '1px solid var(--ck-warn-border)',
                background: 'var(--ck-warn-soft)',
                color: 'var(--ck-warn)',
                fontSize: 11.5,
                lineHeight: 1.4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <AlertTriangle size={13} />
                {identityInfo.isSharedRider
                  ? `Shared UID · ${identityInfo.allNames.length} customer names`
                  : `${identityInfo.allNames.length} names linked to this account`}
              </div>
              <div style={{ marginTop: 3, color: 'var(--ck-text-dim)' }}>
                {identityInfo.allNames.slice(0, 5).join(', ')}{identityInfo.allNames.length > 5 ? ` +${identityInfo.allNames.length - 5}` : ''}
              </div>
            </div>
          )}

          {subInfo && (
            <div
              style={{
                marginTop: 10,
                padding: '9px 12px',
                borderRadius: 10,
                border: `1px solid ${subInfo.active ? (subInfo.isEmployeeBenefit ? 'var(--ck-accent-border)' : 'var(--ck-violet-border)') : 'var(--ck-border)'}`,
                background: subInfo.active ? (subInfo.isEmployeeBenefit ? 'var(--ck-accent-soft)' : 'var(--ck-violet-soft)') : 'var(--ck-surface)',
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <Award size={13} style={{ color: subInfo.isEmployeeBenefit ? 'var(--ck-accent-2)' : 'var(--ck-violet)' }} />
                  {subInfo.planLabel
                    || (subInfo.planPieces && typeof subInfo.planPieces === 'object'
                      ? Object.entries(subInfo.planPieces).filter(([, v]) => Number(v) > 0 && Number(v) < 9000).map(([k, v]) => `${cleanServiceName(k)} ${v}`).join(' + ')
                      : subInfo.planKg ? `${subInfo.planKg} kg Plan` : subInfo.planId || 'Subscription')}
                </span>
                <StatusPill
                  tone={subInfo.active ? (subInfo.isEmployeeBenefit ? 'blue' : 'ok') : 'neutral'}
                  size="xs"
                  label={subInfo.isEmployeeBenefit ? 'Employee Benefit' : (subInfo.active ? 'Active' : 'Expired')}
                />
              </div>
              <div className="tabular" style={{ marginTop: 4, color: 'var(--ck-text-dim)', display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
                <span>Start {fmtTimestamp(subInfo.startMs)}</span>
                <span>·</span>
                <span>Exp {subInfo.isEmployeeBenefit ? 'Ongoing' : fmtTimestamp(subInfo.expiryMs)}</span>
                {Number(subInfo.usedKg) > 0 && <span>· Used {subInfo.usedKg} kg{subInfo.planKg && subInfo.planKg < 9000 ? ` / ${subInfo.planKg} kg` : ''}</span>}
                <span>· {subInfo.ordersCount || 0} plan order{subInfo.ordersCount === 1 ? '' : 's'}</span>
              </div>
              {subInfo.planPieces && typeof subInfo.planPieces === 'object' && !subInfo.isEmployeeBenefit && (
                <div className="tabular" style={{ marginTop: 4, color: 'var(--ck-text-muted)', fontSize: 10.8 }}>
                  Quota: {Object.entries(subInfo.planPieces).filter(([, v]) => Number(v) > 0 && Number(v) < 9000).map(([k, v]) => `${cleanServiceName(k)} ${v} pcs`).join(' · ')}
                </div>
              )}
              {canSeeAdminBacklink && (
                <a
                  href={buildAdminSubscriberUrl({ uid, phone: displayPhone, name: customer?.name || '' })}
                  target="_blank"
                  rel="noreferrer"
                  style={{ marginTop: 6, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
                >
                  View purchase, spend &amp; usage in Admin Portal <ExternalLink size={10.5} />
                </a>
              )}
            </div>
          )}

          {passInfo && (
            <div
              style={{
                marginTop: 8,
                padding: '8px 12px',
                borderRadius: 10,
                border: '1px solid var(--ck-accent-border)',
                background: 'var(--ck-accent-soft)',
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--ck-text)' }}>
                  <Sparkles size={13} style={{ color: 'var(--ck-accent-2)' }} />
                  {passInfo.label}
                </span>
                <StatusPill tone="blue" size="xs" label={passInfo.inherited ? 'Via Employee' : 'Active'} />
              </div>
              <div className="tabular" style={{ marginTop: 3, color: 'var(--ck-text-dim)', fontSize: 11 }}>
                Free delivery ≥₹{passInfo.freeDeliveryThreshold} · ₹{passInfo.steamIronPrice} steam iron
                {passInfo.expiryMs ? ` · Valid till ${fmtTimestamp(passInfo.expiryMs)}` : ''}
              </div>
              {canSeeAdminBacklink && !subInfo && (
                <a
                  href={buildAdminSubscriberUrl({ uid, phone: displayPhone, name: customer?.name || '', isPass: true })}
                  target="_blank"
                  rel="noreferrer"
                  style={{ marginTop: 5, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--ck-accent-2)', textDecoration: 'none' }}
                >
                  View pass details in Admin Portal <ExternalLink size={10.5} />
                </a>
              )}
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <SlidingTabs
              tabs={[
                { id: 'orders', label: 'Orders', icon: ShoppingBag, count: stats.allCount },
                { id: 'wallet', label: 'Wallet & Ledger', icon: Wallet },
              ]}
              activeId={tab}
              onChange={setTab}
              layoutId="customer-dossier-tabs"
            />
          </div>
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 20px 28px', background: 'var(--ck-canvas)' }}>
          {tab === 'orders' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {ordersState.error && (
                <div style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12 }}>
                  {ordersState.error}
                </div>
              )}
              {identityInfo.hasMultipleNames && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className={!onlyThisPerson ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ padding: '5px 10px', fontSize: 11.5 }} onClick={() => setOnlyThisPerson(false)}>
                    All under UID ({ordersState.orders.length})
                  </button>
                  <button type="button" className={onlyThisPerson ? 'ck-btn-primary' : 'ck-btn-secondary'} style={{ padding: '5px 10px', fontSize: 11.5 }} onClick={() => setOnlyThisPerson(true)}>
                    Only {customer.name || 'this customer'}
                  </button>
                </div>
              )}
              {ordersState.loading && ordersState.orders.length === 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '44px 0', color: 'var(--ck-text-dim)', fontSize: 13 }}>
                  <Loader2 size={16} className="spin" /> Loading orders…
                </div>
              ) : visibleOrders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 12px', color: 'var(--ck-text-muted)', fontSize: 13 }}>
                  No orders found for this customer.
                </div>
              ) : (
                <>
                  {visibleOrders.map((o) => (
                    <DrawerOrderItem
                      key={o.id}
                      order={o}
                      categories={categories}
                      showOrderCustomer={identityInfo.hasMultipleNames && !onlyThisPerson}
                    />
                  ))}
                  {ordersState.hasMore && (
                    <button type="button" className="ck-btn-secondary" disabled={ordersState.loading} onClick={loadOlderOrders} style={{ width: '100%' }}>
                      {ordersState.loading && <Loader2 size={13} className="spin" />} Load older orders
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {!uid ? (
                <div style={{ textAlign: 'center', padding: '36px 12px', color: 'var(--ck-text-muted)', fontSize: 13 }}>
                  Walk-in customer with no linked app account, so no wallet ledger exists.
                </div>
              ) : (
                <>
                  <div
                    className="ck-bento"
                    style={{
                      padding: '15px 16px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                        Wallet Balance
                      </div>
                      <div className="tabular" style={{ fontSize: 28, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                        {walletState.loading
                          ? '…'
                          : walletState.wallet
                            ? `₹${num(walletState.wallet.balance).toLocaleString('en-IN')}`
                            : walletState.error ? 'Unavailable' : '₹0'}
                      </div>
                      {walletState.wallet?.updatedAt && (
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 3 }}>
                          Updated {fmtTimestamp(walletState.wallet.updatedAt)}
                        </div>
                      )}
                    </div>
                    {walletState.wallet?.firstOrderBonusCredited && (
                      <StatusPill tone="blue" size="xs" label="First-order bonus" />
                    )}
                  </div>

                  {(walletState.error || txState.error) && (
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', fontSize: 12 }}>
                      {String(txState.error || walletState.error)}
                    </div>
                  )}

                  {txState.ledgerAudit && (txState.ledgerAudit.hasLedgerMismatch || txState.ledgerAudit.hasNegativeAmountBug) && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: `1px solid ${txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger-border)' : 'var(--ck-warn-border)'}`,
                        background: txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger-soft)' : 'var(--ck-warn-soft)',
                        color: txState.ledgerAudit.hasLedgerMismatch ? 'var(--ck-danger)' : 'var(--ck-warn)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>
                        {txState.ledgerAudit.hasLedgerMismatch
                          ? `Ledger mismatch: ${txState.ledgerAudit.unloggedDelta > 0 ? `+₹${txState.ledgerAudit.unloggedDelta} unlogged credits` : `₹${txState.ledgerAudit.unloggedDelta} unlogged debits`}`
                          : `Legacy negative debit normalized (${txState.ledgerAudit.negativeAmountBugCount})`}
                      </div>
                      <div className="tabular" style={{ fontSize: 11, marginTop: 3, color: 'var(--ck-text-dim)' }}>
                        Actual ₹{num(txState.ledgerAudit.actualBalance).toLocaleString('en-IN')} · Logged net ₹{num(txState.ledgerAudit.ledgerNet).toLocaleString('en-IN')}
                      </div>
                    </div>
                  )}

                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)', marginTop: 4 }}>
                    Transactions ({txState.transactions.length})
                  </div>

                  {txState.loading ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '24px 0', color: 'var(--ck-text-dim)', fontSize: 12.5 }}>
                      <Loader2 size={15} className="spin" /> Loading ledger…
                    </div>
                  ) : txState.transactions.length > 0 ? (
                    <div style={{ border: '1px solid var(--ck-border)', borderRadius: 12, background: 'var(--ck-surface)', overflow: 'hidden' }}>
                      {txState.transactions.map((tx, idx) => {
                        const isCredit = String(tx.type || '').toLowerCase() === 'credit';
                        const absAmt = Math.abs(num(tx.amount));
                        return (
                          <div
                            key={tx.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 12px',
                              borderBottom: idx < txState.transactions.length - 1 ? '1px solid var(--ck-border)' : 'none',
                            }}
                          >
                            <span
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: isCredit ? 'var(--ck-ok-soft)' : 'var(--ck-danger-soft)',
                                color: isCredit ? 'var(--ck-ok)' : 'var(--ck-danger)',
                                flexShrink: 0,
                              }}
                            >
                              {isCredit ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                            </span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', wordBreak: 'break-word' }}>
                                {tx.description || (isCredit ? 'Wallet credit' : 'Wallet debit')}
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                                {fmtTimestamp(tx.timestampMs || tx.timestamp || tx.createdAt)}
                              </div>
                            </div>
                            <span className="tabular" style={{ fontSize: 13, fontWeight: 700, color: isCredit ? 'var(--ck-ok)' : 'var(--ck-danger)', whiteSpace: 'nowrap' }}>
                              {isCredit ? '+' : '−'}₹{absAmt.toLocaleString('en-IN')}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : !txState.error ? (
                    <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>No wallet transactions recorded yet.</div>
                  ) : null}

                  {Array.isArray(txState.paymentRecords) && txState.paymentRecords.length > 0 && (
                    <>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)', marginTop: 6 }}>
                        Gateway Payments ({txState.paymentRecords.length})
                      </div>
                      <div style={{ border: '1px solid var(--ck-border)', borderRadius: 12, background: 'var(--ck-surface)', overflow: 'hidden' }}>
                        {txState.paymentRecords.map((p, idx) => (
                          <div
                            key={p.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 12px',
                              borderBottom: idx < txState.paymentRecords.length - 1 ? '1px solid var(--ck-border)' : 'none',
                            }}
                          >
                            <CreditCard size={14} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}>
                                {p.gateway} · {p.purpose || 'Payment'} ({p.state || '—'})
                              </div>
                              <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', fontFamily: 'ui-monospace, monospace' }}>
                                {fmtTimestamp(p.createdAtMs)} · {p.merchantTransactionId}
                              </div>
                            </div>
                            <span className="tabular" style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-text)' }}>
                              ₹{num(p.amount).toLocaleString('en-IN')}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {orderWalletActivity.length > 0 && txState.transactions.length === 0 && (
                    <>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)', marginTop: 6 }}>
                        Order Wallet Activity
                      </div>
                      <div style={{ border: '1px solid var(--ck-border)', borderRadius: 12, background: 'var(--ck-surface)', overflow: 'hidden' }}>
                        {orderWalletActivity.map((tx, idx) => {
                          const isCredit = tx.type === 'credit';
                          return (
                            <div
                              key={tx.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                padding: '10px 12px',
                                borderBottom: idx < orderWalletActivity.length - 1 ? '1px solid var(--ck-border)' : 'none',
                              }}
                            >
                              {isCredit ? <Sparkles size={13} style={{ color: 'var(--ck-ok)' }} /> : <Wallet size={13} style={{ color: 'var(--ck-danger)' }} />}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}>{tx.description}</div>
                                <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{fmtTimestamp(tx.timestamp)}</div>
                              </div>
                              <span className="tabular" style={{ fontSize: 13, fontWeight: 700, color: isCredit ? 'var(--ck-ok)' : 'var(--ck-danger)' }}>
                                {isCredit ? '+' : '−'}₹{tx.amount.toLocaleString('en-IN')}
                              </span>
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
    </div>,
    document.body,
  );
}
