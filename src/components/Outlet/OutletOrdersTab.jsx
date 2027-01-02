import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ClipboardList, Eye, EyeOff, Hammer, Search } from 'lucide-react';
import { maskPhone } from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import useMediaQuery from '../../hooks/useMediaQuery';
import { formatIst24h } from '../../lib/timeFormat';
import { CockpitSkeleton, SlidingTabs, StatusPill } from '../ui';
import {
  classifyOutletStage,
  formatRupees,
  getOrderAmount,
  getOrderBagCodes,
  getOrderCreatedMs,
  getOrderCustomerName,
  getOrderCustomerPhone,
  getOrderNumberLabel,
  getOrderPieces,
  getOrderWeight,
  isTestOrder,
  resolveOrderPaymentMeta,
  stagePillMeta,
  subscribeOutletOrders,
} from './outletHelpers';

const RESPONSIVE_CSS = `
.ol-or-desktop { display: block; }
.ol-or-mobile { display: none; }
@media (max-width: 720px) {
  .ol-or-desktop { display: none; }
  .ol-or-mobile { display: flex; flex-direction: column; gap: 8px; }
}
`;

export default function OutletOrdersTab({
  activeStore,
  isAdmin = false,
  isDeveloper = false,
  focusId = '',
  onOpenOrderEditor,
}) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openOrderDetails, openOrderEditor } = useOpsNavigation();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const storeId = activeStore?.id || 'bhugaon-outlet';
  const isComingSoon = Boolean(activeStore?.isComingSoon || activeStore?.status === 'coming_soon');
  const launchDateLabel = activeStore?.launchDateLabel || activeStore?.launchDate || '15 Jan 2027';

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const isMobile = useMediaQuery('(max-width: 720px)', false);
  const [stageFilter, setStageFilter] = useState('all');
  const [hideTests, setHideTests] = useState(true);

  useEffect(() => {
    if (!focusId) return;
    setStageFilter('all');
    const el = document.getElementById(`outlet-order-${focusId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusId, orders.length]);

  useEffect(() => {
    setLoading(true);
    const unsub = subscribeOutletOrders(
      storeId,
      (rows) => {
        setOrders(rows);
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        notify.error(err, { action: 'outlet_orders.subscribe', title: 'Could not load outlet orders' });
      },
    );
    return () => unsub?.();
  }, [storeId, notify]);

  const baseRows = useMemo(
    () => (hideTests ? orders.filter((o) => !isTestOrder(o)) : orders),
    [orders, hideTests],
  );

  const stageCounts = useMemo(() => {
    const counts = {
      all: baseRows.length,
      intake: 0,
      at_kothrud: 0,
      on_shelf: 0,
      handed_off: 0,
      cancelled: 0,
    };
    for (const o of baseRows) {
      const k = classifyOutletStage(o);
      if (counts[k] !== undefined) counts[k] += 1;
    }
    return counts;
  }, [baseRows]);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase().replace(/^#/, '');
    return baseRows.filter((o) => {
      if (stageFilter !== 'all' && classifyOutletStage(o) !== stageFilter) return false;
      if (!q) return true;
      const hay = [
        o.id,
        o.globalOrderNumber,
        getOrderCustomerName(o),
        getOrderCustomerPhone(o),
        getOrderBagCodes(o).join(' '),
        o.service,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [baseRows, stageFilter, deferredSearch]);

  const hiddenTestCount = orders.length - orders.filter((o) => !isTestOrder(o)).length;

  const tabs = [
    { id: 'all', label: 'All', count: stageCounts.all },
    { id: 'intake', label: 'Intake', count: stageCounts.intake },
    { id: 'at_kothrud', label: 'At Kothrud', count: stageCounts.at_kothrud },
    { id: 'on_shelf', label: 'On Shelf', count: stageCounts.on_shelf },
    { id: 'handed_off', label: 'Handed Off', count: stageCounts.handed_off },
    { id: 'cancelled', label: 'Cancelled', count: stageCounts.cancelled },
  ];

  const handleRowOpen = (id) => {
    if (!id) return;
    if (openOrderDetails) openOrderDetails(id);
    else if (onOpenOrderEditor) onOpenOrderEditor(id);
    else openOrderEditor(id);
  };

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
                Strict outlet isolation active — showing true {orders.length} {activeStore?.shortLabel || 'Bhugaon'} orders (zero Kothrud leakage).
              </span>
            </div>
          </div>
          <span className="ck-pill ck-pill-xs ck-pill-warn">Pre-Launch</span>
        </div>
      )}

      {/* Toolbar */}
      <div className="ck-bento" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 420 }}>
            <Search
              size={15}
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ck-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="search"
              className="ck-input"
              placeholder="Search order #, customer, phone, or bag QR…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: 34 }}
            />
          </div>

          <button
            type="button"
            className={hideTests ? 'ck-btn-secondary' : 'ck-btn-ghost'}
            onClick={() => setHideTests((v) => !v)}
            aria-pressed={hideTests}
            style={{
              fontSize: 12,
              borderColor: hideTests ? 'var(--ck-accent-border)' : 'var(--ck-border)',
              color: hideTests ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
            }}
          >
            {hideTests ? <EyeOff size={14} /> : <Eye size={14} />}
            <span>
              Hide Test Orders{hiddenTestCount > 0 ? ` (${hiddenTestCount})` : ''}
            </span>
          </button>
        </div>

        <SlidingTabs
          tabs={tabs}
          activeId={stageFilter}
          onChange={setStageFilter}
          layoutId="outlet-orders-stage-tabs"
        />
      </div>

      {/* Content */}
      {loading ? (
        <CockpitSkeleton variant="table" rows={7} />
      ) : filtered.length === 0 ? (
        <div className="ck-bento" style={{ padding: '40px 20px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <span className="ck-store-icon" style={{ width: 40, height: 40 }}>
            <ClipboardList size={18} />
          </span>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
            No matching outlet orders
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)' }}>
            {search ? 'Try clearing your search term or switching stage tabs.' : `Walk-in orders created at ${activeStore?.shortLabel || 'Bhugaon'} will appear here live.`}
          </div>
        </div>
      ) : (
        <>
          {/* Mount ONLY desktop table OR mobile cards */}
          {!isMobile ? (
          <div className="ck-table-wrap">
            <table className="ck-table">
              <thead>
                <tr>
                  <th>Order #</th>
                  <th>Customer</th>
                  <th style={{ textAlign: 'right' }}>Weight (kg)</th>
                  <th style={{ textAlign: 'right' }}>Pieces</th>
                  <th style={{ textAlign: 'right' }}>Amount (₹)</th>
                  <th>UPI Status</th>
                  <th>Stage</th>
                  <th>Bag QR</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((o) => {
                  const stageKey = classifyOutletStage(o);
                  const stage = stagePillMeta(stageKey);
                  const pay = resolveOrderPaymentMeta(o);
                  const bags = getOrderBagCodes(o);
                  const rawPhone = getOrderCustomerPhone(o);
                  const wt = getOrderWeight(o);
                  const pcs = getOrderPieces(o);
                  return (
                    <tr
                      key={o.id}
                      id={`outlet-order-${o.id}`}
                      onClick={() => handleRowOpen(o.id)}
                      style={{
                        cursor: 'pointer',
                        background: focusId === o.id ? 'var(--ck-accent-soft)' : undefined,
                      }}
                    >
                      <td className="tabular" style={{ whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="ck-link-btn tabular"
                          style={{ fontWeight: 700, color: 'var(--ck-accent-2)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openOrderEditor(o.id);
                          }}
                        >
                          {getOrderNumberLabel(o)}
                        </button>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>{formatIst24h(getOrderCreatedMs(o))}</div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ck-link-btn"
                          style={{ fontWeight: 600, color: 'var(--ck-text)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            openCustomer({
                              userId: o.userId || o.uid || '',
                              name: getOrderCustomerName(o),
                              phone: rawPhone,
                              address: o.address || '',
                              orderId: o.id,
                              order: o,
                            });
                          }}
                        >
                          {getOrderCustomerName(o)}
                        </button>
                        <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                          {rawPhone ? maskPhone(rawPhone, showRawPhone) : 'No phone'}
                        </div>
                      </td>
                      <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                        {wt > 0 ? wt.toFixed(1) : '—'}
                      </td>
                      <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                        {pcs > 0 ? pcs : '—'}
                      </td>
                      <td className="tabular" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatRupees(getOrderAmount(o))}
                      </td>
                      <td>
                        <StatusPill tone={pay.tone} label={pay.label} size="xs" />
                      </td>
                      <td>
                        <StatusPill tone={stage.tone} label={stage.label} size="xs" />
                      </td>
                      <td className="tabular" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, fontWeight: 700 }}>
                        {bags.length > 0 ? bags.join(', ') : <span style={{ color: 'var(--ck-text-muted)', fontWeight: 500 }}>—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filtered.map((o) => {
              const stage = stagePillMeta(classifyOutletStage(o));
              const pay = resolveOrderPaymentMeta(o);
              const bags = getOrderBagCodes(o);
              const rawPhone = getOrderCustomerPhone(o);
              const wt = getOrderWeight(o);
              const pcs = getOrderPieces(o);
              return (
                <div
                  key={o.id}
                  className="ck-bento ck-bento-interactive"
                  onClick={() => handleRowOpen(o.id)}
                  style={{
                    padding: 13,
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    cursor: 'pointer',
                    borderColor: focusId === o.id ? 'var(--ck-accent-border)' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      className="ck-link-btn tabular"
                      style={{ fontWeight: 800, color: 'var(--ck-accent-2)', fontSize: 13.5 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        openOrderEditor(o.id);
                      }}
                    >
                      {getOrderNumberLabel(o)}
                    </button>
                    <StatusPill tone={stage.tone} label={stage.label} size="xs" />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                    <div>
                      <button
                        type="button"
                        className="ck-link-btn"
                        style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openCustomer({
                            userId: o.userId || o.uid || '',
                            name: getOrderCustomerName(o),
                            phone: rawPhone,
                            address: o.address || '',
                            orderId: o.id,
                            order: o,
                          });
                        }}
                      >
                        {getOrderCustomerName(o)}
                      </button>
                      <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                        {rawPhone ? maskPhone(rawPhone, showRawPhone) : 'No phone'} · {formatIst24h(getOrderCreatedMs(o))}
                      </div>
                    </div>
                    <div className="tabular" style={{ fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>
                      {formatRupees(getOrderAmount(o))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)', fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    <span className="tabular">
                      {wt > 0 ? `${wt.toFixed(1)} kg` : '—'} · {pcs > 0 ? `${pcs} pcs` : '—'}
                      {bags[0] ? ` · Bag ${bags[0]}` : ''}
                    </span>
                    <StatusPill tone={pay.tone} label={pay.label} size="xs" />
                  </div>
                </div>
              );
            })}
          </div>
          )}

          <div style={{ fontSize: 12, color: 'var(--ck-text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px' }}>
            <span className="tabular">Showing {filtered.length} of {baseRows.length} outlet orders</span>
            <span>Tap any row to open Order Workbench</span>
          </div>
        </>
      )}
    </div>
  );
}
