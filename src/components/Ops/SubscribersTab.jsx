import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Search, Loader2, Phone, MapPin, RefreshCw, Users,
  Sparkles, Table2, LayoutGrid, EyeOff, Eye, Layers, Calendar, X,
} from 'lucide-react';
import {
  clearUnifiedSubscribersCache,
  fetchSubscribersAndPasses,
  maskPhone,
  readCachedSubscribersAndPasses,
} from '../../firebase';
import useRenderWindow from '../../hooks/useRenderWindow';
import useMediaQuery from '../../hooks/useMediaQuery';
import { EmptyState } from './shared';
import { MetricFormulaEye, RollingNumber, SlidingTabs, StatusPill } from '../ui';
import { useOpsNavigation } from '../../context/OpsNavigationContext';

const fmtDate = (ms) => (ms
  ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
  : '—');
const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

function planLabelOf(s) {
  const rawLabel = String(s.planLabel || '').trim();
  const rawId = String(s.planId || '').trim();
  const low = `${rawLabel} ${rawId}`.toLowerCase();
  if (rawLabel && !/^[a-z0-9_]+_[a-z0-9]{5,}$/i.test(rawLabel) && !rawLabel.includes('_') && !/^andes\s*pass$/i.test(rawLabel)) {
    return rawLabel;
  }
  if (low.includes('andes_pass') || s.planKind === 'perks') return 'Andes Pass';
  if (low.includes('premium_pass')) return 'Premium Monthly';
  if (low.includes('essential')) return 'Essential Monthly';
  if (low.includes('plus')) return 'Plus Subscription';
  if (low.includes('premium')) return 'Premium Monthly';
  if (low.includes('basic')) return 'Basic Monthly';
  if (low.includes('student')) return 'Student Monthly';
  if (s.planKind === 'piece' || s.planKind === 'pieces') {
    if (s.planPieces && typeof s.planPieces === 'object') {
      const total = Object.values(s.planPieces).reduce((sum, v) => sum + (Number(v) || 0), 0);
      if (total > 0) return `${total} pcs plan`;
    } else if (s.planPieces) {
      return `${s.planPieces} pcs plan`;
    }
  }
  if (s.planKg) return `${s.planKg} kg plan`;
  return 'Monthly Plan';
}

function isEffectiveActive(row) {
  if (!row?.active || row?.revoked) return false;
  const exp = Number(row?.expiryMs || 0);
  if (exp > 0 && exp <= Date.now()) return false;
  return true;
}

function expiryBadgeOf(row) {
  if (row?.revoked) return { tone: 'danger', label: 'Revoked' };
  if (!isEffectiveActive(row)) return { tone: 'neutral', label: 'Expired' };
  const exp = Number(row?.expiryMs || 0);
  const d = exp > 0 ? Math.floor((exp - Date.now()) / 86400000) : null;
  if (d !== null && d === 0) return { tone: 'warn', label: 'Ends today' };
  if (d !== null && d <= 7) return { tone: 'warn', label: `${d}d left` };
  return { tone: 'ok', label: 'Active' };
}

function displaySubscriberName(row) {
  const n = String(row?.name || '').trim();
  const isPhoneOnly = /^[+\d\s\-()]{6,}$/.test(n);
  if (n && !isPhoneOnly && !/^customer$/i.test(n) && !/^unnamed/i.test(n) && !/^unknown/i.test(n)) return n;
  if (row?.email && !/@laundry\.app$/i.test(String(row.email))) return String(row.email).split('@')[0];
  return 'Name not set';
}

function planAudienceTag(row) {
  if (row?.audience === 'society') return 'Society';
  if (row?.audience === 'student') return 'Student';
  const pid = String(row?.planId || '').toLowerCase();
  if (pid.startsWith('soc_')) return 'Society';
  if (pid.startsWith('stu_')) return 'Student';
  return '';
}

function isExpiringSoon(row) {
  if (!isEffectiveActive(row) || !row?.expiryMs) return false;
  const d = Math.floor((row.expiryMs - Date.now()) / 86400000);
  return d >= 0 && d <= 7;
}

export function clearSubscribersCache() {
  clearUnifiedSubscribersCache();
}

function readCachedData() {
  return readCachedSubscribersAndPasses({ requireFull: true });
}

function writeCachedData() {
  // Unified cache is written automatically inside fetchSubscribersAndPasses.
}

export default function SubscribersTab({ initialView = 'subscriptions', onViewChange, isAdmin = false, isDeveloper = false }) {
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const { openCustomer } = useOpsNavigation();
  const [data, setData] = useState(() => readCachedData());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState(initialView === 'andes_pass' ? 'andes_pass' : 'subscriptions');
  const [statusFilter, setStatusFilter] = useState('all'); // all | active | expired | expiring
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [showInternal, setShowInternal] = useState(false);
  const isWide = useMediaQuery('(min-width: 860px)', true);
  const [userDisplayMode, setUserDisplayMode] = useState(null);
  const displayMode = userDisplayMode ?? (isWide ? 'table' : 'cards');
  const setDisplayMode = setUserDisplayMode;

  useEffect(() => {
    if (initialView === 'andes_pass' || initialView === 'subscriptions') {
      setView(initialView);
    }
  }, [initialView]);

  const load = (force = false) => {
    if (!force && data !== null) return;
    setRefreshing(true);
    setError('');
    fetchSubscribersAndPasses({ light: false, force })
      .then((res) => {
        writeCachedData(res);
        setData(res);
      })
      .catch((err) => {
        console.error(err);
        setError(err.message || 'Could not load subscribers and Andes Pass holders.');
        if (data === null) setData({ subscribers: [], passHolders: [] });
      })
      .finally(() => setRefreshing(false));
  };

  useEffect(() => {
    if (data === null) load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isPassView = view === 'andes_pass';

  const rawSubs = useMemo(() => data?.subscribers || [], [data]);
  const rawPasses = useMemo(() => data?.passHolders || [], [data]);

  const scopedSubs = useMemo(
    () => (showInternal ? rawSubs : rawSubs.filter((s) => !s.isInternal)),
    [rawSubs, showInternal],
  );
  const scopedPasses = useMemo(
    () => (showInternal ? rawPasses : rawPasses.filter((p) => !p.isInternal)),
    [rawPasses, showInternal],
  );

  const activeList = isPassView ? scopedPasses : scopedSubs;

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return activeList.filter((row) => {
      const effActive = isEffectiveActive(row);
      if (statusFilter === 'active' && !effActive) return false;
      if (statusFilter === 'expired' && effActive) return false;
      if (statusFilter === 'expiring' && !isExpiringSoon(row)) return false;
      if (!q) return true;
      return [
        row.name,
        row.phone,
        row.email,
        row.society,
        row.room,
        row.area,
        row.address,
        row.planLabel,
        row.planId,
        row.subscriptionLabel,
      ].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [activeList, statusFilter, deferredSearch]);

  const subsWin = useRenderWindow(filtered.length, {
    initialCount: 60,
    step: 60,
    resetKey: `${view}|${statusFilter}|${deferredSearch}|${showInternal}`,
  });

  const subKpis = useMemo(() => {
    const active = scopedSubs.filter(isEffectiveActive).length;
    const revenue = scopedSubs.reduce((t, s) => t + (Number(s.amount) || 0), 0);
    const orders = scopedSubs.reduce((t, s) => t + (Number(s.ordersCount) || 0), 0);
    const expiring = scopedSubs.filter(isExpiringSoon).length;
    return { total: scopedSubs.length, active, expired: scopedSubs.length - active, revenue, orders, expiring };
  }, [scopedSubs]);

  const passKpis = useMemo(() => {
    const active = scopedPasses.filter(isEffectiveActive).length;
    const revenue = scopedPasses.reduce((t, p) => t + (Number(p.amount) || 0), 0);
    const stacked = scopedPasses.filter((p) => isEffectiveActive(p) && p.hasSubscription).length;
    const expiring = scopedPasses.filter(isExpiringSoon).length;
    return { total: scopedPasses.length, active, expired: scopedPasses.length - active, revenue, stacked, expiring };
  }, [scopedPasses]);

  const activeKpis = isPassView ? passKpis : subKpis;
  const hiddenInternalCount = isPassView ? rawPasses.length - scopedPasses.length : rawSubs.length - scopedSubs.length;

  const openDossier = (row) => {
    openCustomer({
      userId: row.uid,
      name: row.name || 'Customer',
      phone: row.phone,
      address: row.address,
      subscription: isPassView ? null : row,
    });
  };

  if (data === null) {
    return (
      <div className="ck-bento" style={{ padding: 48, textAlign: 'center', color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        <Loader2 size={20} className="spin" style={{ color: 'var(--ck-accent-2)' }} />
        <span>Loading monthly plans and Andes Pass holders…</span>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, color: 'var(--ck-text)' }}>
      {/* Top Product Separation Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <SlidingTabs
          tabs={[
            { id: 'subscriptions', label: 'Monthly Subscriptions', count: scopedSubs.length, icon: Users },
            { id: 'andes_pass', label: 'Andes Pass', count: scopedPasses.length, icon: Sparkles },
          ]}
          activeId={view}
          onChange={(id) => {
            setView(id);
            setStatusFilter('all');
            onViewChange?.(id);
          }}
          layoutId="subscribers-product-tabs"
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
          <span className={`ck-dot ${isPassView ? 'ck-dot-blue' : 'ck-dot-violet'}`} />
          <span>{isPassView ? 'Independent perks pass (free delivery ≥₹149, ₹10 iron)' : 'Monthly laundry kg / piece plans'}</span>
          <MetricFormulaEye
            title="Subscriptions vs Andes Pass"
            formula="planKind === 'perks' || planId starts with 'andes_pass' -> Andes Pass"
            algorithm="Separates monthly laundry plans from perks passes by exact purchase date so revenue and redemptions never double-count."
          />
        </div>
      </div>

      {/* Hairline 4-Cell KPI Scoreboard */}
      <section className="ck-bento" style={{ borderRadius: 12, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          {(isPassView
            ? [
                { label: 'Active Passes', value: passKpis.active, sub: `${passKpis.total} total holders`, dot: 'ck-dot-blue' },
                { label: 'Pass Revenue', value: passKpis.revenue, prefix: '₹', formatINR: true, sub: 'Recorded pass amounts', dot: 'ck-dot-ok' },
                { label: 'Stacked w/ Plan', value: passKpis.stacked, sub: 'Hold both Pass & Sub', dot: 'ck-dot-violet' },
                { label: 'Expiring ≤7d', value: passKpis.expiring, sub: 'Renewal window', dot: passKpis.expiring > 0 ? 'ck-dot-amber' : 'ck-dot-neutral' },
              ]
            : [
                { label: 'Active Plans', value: subKpis.active, sub: `${subKpis.total} total subscribers`, dot: 'ck-dot-violet' },
                { label: 'Plan Revenue', value: subKpis.revenue, prefix: '₹', formatINR: true, sub: 'Monthly plan amounts', dot: 'ck-dot-ok' },
                { label: 'Orders on Plans', value: subKpis.orders, sub: 'Placed since plan start', dot: 'ck-dot-blue' },
                { label: 'Expiring ≤7d', value: subKpis.expiring, sub: 'Renewal window', dot: subKpis.expiring > 0 ? 'ck-dot-amber' : 'ck-dot-neutral' },
              ]
          ).map((kpi, idx, arr) => (
            <div
              key={kpi.label}
              style={{
                padding: '13px 16px',
                borderRight: idx < arr.length - 1 ? '1px solid var(--ck-border)' : 'none',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className={`ck-dot ${kpi.dot}`} />
                <span style={{ fontSize: 10.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-dim)' }}>
                  {kpi.label}
                </span>
              </div>
              <div className="tabular" style={{ fontSize: 23, fontWeight: 700, color: 'var(--ck-text)', lineHeight: 1.15 }}>
                <RollingNumber value={kpi.value} prefix={kpi.prefix || ''} formatINR={kpi.formatINR} loading={!data && refreshing} skeletonWidth={kpi.prefix ? '5ch' : '3ch'} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{kpi.sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Clean Single-Row Toolbar */}
      <div
        className="ck-bento"
        style={{
          padding: '9px 12px',
          borderRadius: 12,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 180, maxWidth: 340 }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)' }} />
            <input
              type="text"
              className="ck-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isPassView ? 'Search name, phone, area…' : 'Search name, phone, society, room, plan…'}
              style={{ paddingLeft: 30, paddingRight: search ? 28 : 10, height: 34, fontSize: 12.5 }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', color: 'var(--ck-text-muted)', cursor: 'pointer', padding: 2 }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div
            style={{
              display: 'inline-flex',
              gap: 2,
              padding: 2,
              borderRadius: 8,
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
            }}
          >
            {[
              ['all', `All (${activeKpis.total})`],
              ['active', `Active (${activeKpis.active})`],
              ['expiring', `≤7d (${activeKpis.expiring})`],
              ['expired', `Expired (${activeKpis.expired})`],
            ].map(([id, label]) => {
              const active = statusFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(id)}
                  style={{
                    border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                    background: active ? 'var(--ck-surface)' : 'transparent',
                    color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                    borderRadius: 6,
                    padding: '4px 9px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setShowInternal((v) => !v)}
            className={showInternal ? 'ck-btn-primary' : 'ck-btn-secondary'}
            style={{ height: 32, padding: '0 10px', fontSize: 11.5, borderRadius: 8, boxShadow: 'none' }}
            title="Show or hide internal / employee / test accounts"
          >
            {showInternal ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>{showInternal ? 'Internal: Shown' : `Internal hidden${hiddenInternalCount > 0 ? ` (${hiddenInternalCount})` : ''}`}</span>
          </button>

          <div
            style={{
              display: 'inline-flex',
              gap: 2,
              padding: 2,
              borderRadius: 8,
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
            }}
          >
            <button
              type="button"
              onClick={() => setDisplayMode('table')}
              aria-label="Table view"
              aria-pressed={displayMode === 'table'}
              style={{
                border: 'none',
                borderRadius: 6,
                padding: '4px 7px',
                cursor: 'pointer',
                background: displayMode === 'table' ? 'var(--ck-surface)' : 'transparent',
                color: displayMode === 'table' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
              }}
            >
              <Table2 size={14} />
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode('cards')}
              aria-label="Cards view"
              aria-pressed={displayMode === 'cards'}
              style={{
                border: 'none',
                borderRadius: 6,
                padding: '4px 7px',
                cursor: 'pointer',
                background: displayMode === 'cards' ? 'var(--ck-surface)' : 'transparent',
                color: displayMode === 'cards' ? 'var(--ck-text)' : 'var(--ck-text-muted)',
              }}
            >
              <LayoutGrid size={14} />
            </button>
          </div>

          <button
            type="button"
            className="ck-btn-secondary"
            disabled={refreshing}
            onClick={() => load(true)}
            style={{ height: 32, padding: '0 10px', fontSize: 11.5, borderRadius: 8 }}
          >
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
            <span>{refreshing ? 'Syncing…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {error && <div className="form-error">{error}</div>}

      {filtered.length === 0 ? (
        <EmptyState
          title={isPassView ? 'No Andes Pass holders match' : 'No subscribers match'}
          sub="Try changing the search text, status filter, or toggling internal/test records."
        />
      ) : displayMode === 'table' ? (
        <div className="ck-table-wrap" style={{ borderRadius: 12 }}>
          <table className="ck-table" style={{ minWidth: 860 }}>
            <thead>
              <tr>
                <th>Customer</th>
                <th>{isPassView ? 'Pass & Stacking' : 'Plan & Usage'}</th>
                <th>Status</th>
                <th>Location</th>
                <th style={{ textAlign: 'right' }}>Orders</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>Validity</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, subsWin.visibleCount).map((row) => {
                const { tone: statusTone, label: statusLabel } = expiryBadgeOf(row);
                const place = [row.society, row.room].filter(Boolean).join(', ') || row.area || row.address || 'Location not set';
                const usagePct = !isPassView && Number(row.planKg) > 0
                  ? Math.min(100, Math.round(((Number(row.usedKg) || 0) / Number(row.planKg)) * 100))
                  : null;
                const priceTag = isPassView && Number(row.amount) > 0 && Number(row.amount) < 200 ? 'Promo' : (isPassView && Number(row.amount) >= 200 ? 'Standard' : '');

                return (
                  <tr key={row.uid} onClick={() => openDossier(row)} style={{ cursor: 'pointer' }}>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                            onClick={(e) => { e.stopPropagation(); openDossier(row); }}
                          >
                            {displaySubscriberName(row)}
                          </button>
                          {row.isInternal && <StatusPill tone="neutral" size="xs" label="Internal" />}
                        </div>
                        {row.phone ? (
                          <a
                            href={`tel:${row.phone}`}
                            onClick={(e) => e.stopPropagation()}
                            className="tabular"
                            style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Phone size={10.5} /> {maskPhone(row.phone, showRawPhone)}
                          </a>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>No phone</span>
                        )}
                      </div>
                    </td>

                    <td>
                      {isPassView ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <StatusPill tone="sky" size="xs" label={planLabelOf(row)} />
                            {priceTag && <StatusPill tone={priceTag === 'Promo' ? 'ok' : 'neutral'} size="xs" label={priceTag} />}
                            {row.legacyFromSubscription && <StatusPill tone="neutral" size="xs" label="Legacy bridge" />}
                            {row.inheritedFromEmployeeBenefit && <StatusPill tone="violet" size="xs" label="Employee Benefit" />}
                          </div>
                          {row.hasSubscription && (
                            <span style={{ fontSize: 11, color: 'var(--ck-violet)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <Layers size={11} /> Stacked: {row.subscriptionLabel || 'Monthly Plan'}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 140 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                            <StatusPill tone="violet" size="xs" label={planLabelOf(row)} />
                            {planAudienceTag(row) && <StatusPill tone="neutral" size="xs" label={planAudienceTag(row)} />}
                          </div>
                          {usagePct !== null && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <div className="tabular" style={{ fontSize: 10.5, color: 'var(--ck-text-dim)' }}>
                                {Number(row.usedKg) || 0} / {row.planKg} kg ({usagePct}%)
                              </div>
                              <div style={{ height: 4, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden', maxWidth: 130 }}>
                                <div style={{ width: `${usagePct}%`, height: '100%', background: usagePct >= 90 ? 'var(--ck-warn)' : 'var(--ck-violet)', borderRadius: 999 }} />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    <td>
                      <StatusPill tone={statusTone} size="xs" label={statusLabel} />
                    </td>

                    <td style={{ maxWidth: 220 }}>
                      <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={row.address || place}>
                        {place}
                      </div>
                      {row.area && place !== row.area && (
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{row.area}</div>
                      )}
                    </td>

                    <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                      {row.ordersCount ?? 0}
                    </td>

                    <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-text)' }}>
                      <div>{rupees(row.amount)}</div>
                      {(Number(row.originalAmount) > Number(row.amount) || row.couponCode) && (
                        <div style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)' }}>
                          {Number(row.originalAmount) > Number(row.amount) ? `List ${rupees(row.originalAmount)}` : ''}
                          {Number(row.originalAmount) > Number(row.amount) && row.couponCode ? ' · ' : ''}
                          {row.couponCode ? row.couponCode : ''}
                        </div>
                      )}
                    </td>

                    <td className="tabular" style={{ whiteSpace: 'nowrap', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                      <div>{fmtDate(row.startMs)}</div>
                      <div style={{ color: 'var(--ck-text-muted)' }}>→ {fmtDate(row.expiryMs)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {subsWin.hasMore && (
            <div ref={subsWin.sentinelRef} style={{ padding: '12px', textAlign: 'center', fontSize: 12, color: 'var(--ck-text-muted)', borderTop: '1px solid var(--ck-border)' }}>
              <button type="button" className="ck-btn-secondary" style={{ fontSize: 12, padding: '5px 12px' }} onClick={subsWin.showMore}>
                Show more ({subsWin.remaining} remaining)
              </button>
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 310px), 1fr))', gap: 10 }}>
          {filtered.slice(0, subsWin.visibleCount).map((row) => {
            const { tone: statusTone, label: statusLabel } = expiryBadgeOf(row);
            const place = [row.society, row.room, row.area].filter(Boolean).join(' · ') || row.address || 'Location not set';
            const usagePct = !isPassView && Number(row.planKg) > 0
              ? Math.min(100, Math.round(((Number(row.usedKg) || 0) / Number(row.planKg)) * 100))
              : null;
            const priceTag = isPassView && Number(row.amount) > 0 && Number(row.amount) < 200 ? 'Promo' : (isPassView && Number(row.amount) >= 200 ? 'Standard' : '');

            return (
              <div
                key={row.uid}
                className="ck-bento ck-bento-interactive"
                onClick={() => openDossier(row)}
                style={{
                  padding: '14px 15px',
                  borderRadius: 12,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}
                        onClick={(e) => { e.stopPropagation(); openDossier(row); }}
                      >
                        {displaySubscriberName(row)}
                      </button>
                      {row.isInternal && <StatusPill tone="neutral" size="xs" label="Internal" />}
                    </div>
                    {row.phone && (
                      <a
                        href={`tel:${row.phone}`}
                        onClick={(e) => e.stopPropagation()}
                        className="tabular"
                        style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 2 }}
                      >
                        <Phone size={10.5} /> {maskPhone(row.phone, showRawPhone)}
                      </a>
                    )}
                  </div>
                  <StatusPill tone={statusTone} size="xs" label={statusLabel} />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <StatusPill tone={isPassView ? 'sky' : 'violet'} size="xs" label={planLabelOf(row)} />
                    {!isPassView && planAudienceTag(row) && (
                      <StatusPill tone="neutral" size="xs" label={planAudienceTag(row)} />
                    )}
                    {priceTag && <StatusPill tone={priceTag === 'Promo' ? 'ok' : 'neutral'} size="xs" label={priceTag} />}
                    {isPassView && row.hasSubscription && (
                      <StatusPill tone="violet" size="xs" label={`+${row.subscriptionLabel || 'Plan'}`} />
                    )}
                    {isPassView && row.legacyFromSubscription && (
                      <StatusPill tone="neutral" size="xs" label="Legacy" />
                    )}
                  </div>
                  <div className="tabular" style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
                      {rupees(row.amount)}
                    </span>
                    {(Number(row.originalAmount) > Number(row.amount) || row.couponCode) && (
                      <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>
                        {Number(row.originalAmount) > Number(row.amount) ? `List ${rupees(row.originalAmount)}` : ''}
                        {Number(row.originalAmount) > Number(row.amount) && row.couponCode ? ' · ' : ''}
                        {row.couponCode || ''}
                      </div>
                    )}
                  </div>
                </div>

                {usagePct !== null && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div className="tabular" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--ck-text-dim)' }}>
                      <span>Usage: {Number(row.usedKg) || 0} / {row.planKg} kg</span>
                      <span>{usagePct}%</span>
                    </div>
                    <div style={{ height: 5, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden' }}>
                      <div style={{ width: `${usagePct}%`, height: '100%', background: usagePct >= 90 ? 'var(--ck-warn)' : 'var(--ck-violet)', borderRadius: 999 }} />
                    </div>
                  </div>
                )}

                <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'flex-start', gap: 5 }}>
                  <MapPin size={12} style={{ color: 'var(--ck-text-muted)', flexShrink: 0, marginTop: 2 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{place}</span>
                </div>

                <div
                  className="tabular"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 6,
                    paddingTop: 9,
                    borderTop: '1px solid var(--ck-border)',
                    fontSize: 11,
                  }}
                >
                  <div>
                    <div style={{ color: 'var(--ck-text-muted)' }}>Orders</div>
                    <div style={{ fontWeight: 700, color: 'var(--ck-text)', marginTop: 1 }}>{row.ordersCount ?? 0}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ck-text-muted)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Calendar size={10} /> Started
                    </div>
                    <div style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{fmtDate(row.startMs)}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ck-text-muted)' }}>Expires</div>
                    <div style={{ fontWeight: 600, color: 'var(--ck-text)', marginTop: 1 }}>{fmtDate(row.expiryMs)}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {subsWin.hasMore && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '14px 0 4px' }}>
          <div ref={subsWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
          <button
            type="button"
            className="ck-btn-secondary"
            onClick={subsWin.showMore}
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            Show more ({subsWin.visibleCount} of {filtered.length})
          </button>
        </div>
      )}
    </div>
  );
}
