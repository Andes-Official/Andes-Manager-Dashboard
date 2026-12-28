import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Footprints,
  Grid3X3,
  IndianRupee,
  Package,
  Radio,
  Store,
  Truck,
  Users,
} from 'lucide-react';
import { db } from '../../firebase';
import { fmtKg } from './shared';
import { receiptTotals } from '../../lib/orders';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { bagIsInCirculation } from '../../lib/darkStore';
import { isPureStoreWalkIn } from '../../lib/dispatchTracker';
import { RollingNumber, StatusPill } from '../ui';

const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function KpiCard({ icon: Icon, label, value, prefix = '', suffix = '', formatINR = false, sub, subTone = 'neutral', onClick }) {
  const subColor =
    subTone === 'danger'
      ? 'var(--ck-danger)'
      : subTone === 'warn'
        ? 'var(--ck-warn)'
        : subTone === 'ok'
          ? 'var(--ck-ok)'
          : 'var(--ck-text-dim)';

  return (
    <button
      type="button"
      onClick={onClick}
      className="ck-card"
      style={{
        textAlign: 'left',
        padding: '16px 18px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        width: '100%',
        transition: 'border-color 150ms var(--ck-ease), background 150ms var(--ck-ease)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-text-dim)' }}>{label}</span>
        <span
          style={{
            width: 30,
            height: 30,
            borderRadius: 9,
            background: 'var(--ck-accent-soft)',
            border: '1px solid var(--ck-accent-border)',
            color: 'var(--ck-accent-2)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          <Icon size={15} />
        </span>
      </div>
      <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: '-0.025em', color: 'var(--ck-text)', lineHeight: 1.1 }}>
        <RollingNumber value={value} prefix={prefix} suffix={suffix} formatINR={formatINR} />
      </div>
      <div className="tabular" style={{ fontSize: 12, fontWeight: 500, color: subColor }}>
        {sub}
      </div>
    </button>
  );
}

export default function OverviewTab({
  b2c = {},
  b2bSum = {},
  rows = [],
  range,
  onGo,
  subscriptions = { amount: 0, count: 0, loaded: true },
}) {
  const t = useMemo(() => receiptTotals(rows, range || { from: '', to: '' }), [rows, range]);
  const bagText = t.missingBags > 0 ? ` · ${t.missingBags} bag${t.missingBags === 1 ? '' : 's'} missing` : '';

  const walkInCount = useMemo(
    () => (rows || []).filter((r) => isPureStoreWalkIn(r.order || r)).length,
    [rows],
  );

  const subRevenue = Number(subscriptions.amount) || 0;
  const b2cOrderRevenue = Number(b2c.totalRevenue) || 0;
  const b2cKg = Number(b2c.kg) || 0;
  const b2cClothes = Number(b2c.clothes) || 0;
  const b2bKg = Number(b2bSum.kg) || 0;
  const b2bClothes = Number(b2bSum.clothes) || 0;
  const b2bRevenue = Number(b2bSum.totalRevenue) || 0;
  const overallKg = Math.round((b2bKg + b2cKg) * 100) / 100;
  const overallClothes = b2bClothes + b2cClothes;
  const overallRevenue = b2bRevenue + b2cOrderRevenue + subRevenue;

  const delayCounts = useMemo(() => {
    const out = { pickup: 0, processing: 0, delivery: 0, customer: 0, opsTotal: 0 };
    for (const r of rows || []) {
      const info = classifyOrderDelay(r.order || r);
      if (info.category === 'pickup_delay') { out.pickup += 1; out.opsTotal += 1; }
      else if (info.category === 'processing_delay') { out.processing += 1; out.opsTotal += 1; }
      else if (info.category === 'delivery_delay') { out.delivery += 1; out.opsTotal += 1; }
      else if (info.category === 'customer_delay') { out.customer += 1; }
    }
    return out;
  }, [rows]);

  const footwearInRows = useMemo(() => {
    let count = 0;
    let overdue = 0;
    for (const r of rows || []) {
      const lines = r.lines || [];
      const hasShoe = lines.some((l) => l.group === 'shoes' || /shoe|sneaker|bag|boot/i.test(String(l.name || '')));
      if (!hasShoe || r.isDelivered || /cancel/i.test(String(r.orderStatus || ''))) continue;
      count += 1;
      const d = classifyOrderDelay(r.order || r);
      if (d.isOperationalDelay) overdue += 1;
    }
    return { count, overdue };
  }, [rows]);

  // Live Floor Pulse read-only subscriptions
  const [pulse, setPulse] = useState({
    rackBags: 0,
    crateBags: 0,
    conflictBags: 0,
    freeBags: 0,
    totalSlots: 0,
    occupiedSlots: 0,
    workersActive: 0,
    workersTotal: 0,
    ridersOnDuty: 0,
    ridersTotal: 0,
    loaded: false,
  });

  useEffect(() => {
    const unsubs = [];
    const today = todayIst();

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'jute_bags'),
          (snap) => {
            let rackBags = 0;
            let crateBags = 0;
            let conflictBags = 0;
            let freeBags = 0;
            snap.docs.forEach((d) => {
              const b = d.data() || {};
              const slot = String(b.slot_id || '').toUpperCase().trim();
              if (b.conflict_flag) conflictBags += 1;
              if (slot === 'CR1' || slot === 'CR2') crateBags += 1;
              else if (slot) rackBags += 1;
              if (!bagIsInCirculation({ id: d.id, ...b })) freeBags += 1;
            });
            setPulse((p) => ({ ...p, rackBags, crateBags, conflictBags, freeBags, loaded: true }));
          },
          () => {},
        ),
      );
    } catch { /* ignore */ }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'dark_store_slots'),
          (snap) => {
            let totalSlots = 0;
            let occupiedSlots = 0;
            snap.docs.forEach((d) => {
              const s = d.data() || {};
              if (s.excluded) return;
              const id = String(d.id || '').toUpperCase();
              if (id === 'CR1' || id === 'CR2') return;
              totalSlots += 1;
              const bagIds = Array.isArray(s.bagIds) ? s.bagIds : [];
              if (bagIds.length > 0 || Number(s.usedUnits || 0) > 0) occupiedSlots += 1;
            });
            setPulse((p) => ({ ...p, totalSlots, occupiedSlots, loaded: true }));
          },
          () => {},
        ),
      );
    } catch { /* ignore */ }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'salary_workers'),
          (snap) => {
            const active = snap.docs.filter((d) => d.data()?.active !== false).length;
            setPulse((p) => ({ ...p, workersTotal: active }));
          },
          () => {},
        ),
      );
    } catch { /* ignore */ }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'store_shifts'),
          (snap) => {
            const onFloor = snap.docs.filter((d) => {
              const s = d.data() || {};
              const dt = String(s.date || s.shift_date || '').slice(0, 10);
              const st = String(s.status || '').toLowerCase();
              return dt === today && (st === 'checked_in' || st === 'active' || st === 'on_break' || (!s.check_out_at && s.check_in_at));
            }).length;
            setPulse((p) => ({ ...p, workersActive: onFloor }));
          },
          () => {},
        ),
      );
    } catch { /* ignore */ }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'riders'),
          (snap) => {
            let ridersTotal = 0;
            let ridersOnDuty = 0;
            snap.docs.forEach((d) => {
              const r = d.data() || {};
              if (r.deleted === true || r.active === false) return;
              ridersTotal += 1;
              if (r.onDuty === true || r.isOnline === true || String(r.dutyStatus || '').toLowerCase() === 'on_duty') {
                ridersOnDuty += 1;
              }
            });
            setPulse((p) => ({ ...p, ridersTotal, ridersOnDuty }));
          },
          () => {},
        ),
      );
    } catch { /* ignore */ }

    return () => {
      unsubs.forEach((u) => {
        try { u?.(); } catch { /* ignore */ }
      });
    };
  }, []);

  const rackPct = pulse.totalSlots > 0 ? Math.min(100, Math.round((pulse.occupiedSlots / pulse.totalSlots) * 100)) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, color: 'var(--ck-text)' }}>
      {/* 1. Primary KPI Strip (4 RollingNumber KPIs) */}
      <section>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          <KpiCard
            icon={Truck}
            label="Pickups Completed"
            value={t.pickedUp}
            sub={t.awaiting > 0 ? `${t.awaiting} awaiting store receipt` : 'All confirmed at store'}
            subTone={t.awaiting > 0 ? 'warn' : 'ok'}
            onClick={() => onGo('b2c', null, 'pickedup')}
          />
          <KpiCard
            icon={Package}
            label="Received at Store"
            value={t.received}
            sub={
              t.mismatched > 0
                ? `${t.mismatched} bag mismatch${t.mismatched === 1 ? '' : 'es'}${bagText}`
                : t.awaiting > 0
                  ? `${t.awaiting} still pending`
                  : 'Zero bag discrepancies'
            }
            subTone={t.mismatched > 0 ? 'danger' : t.awaiting > 0 ? 'warn' : 'ok'}
            onClick={() => onGo('b2c', null, t.mismatched > 0 ? 'bagdiff' : 'awaiting')}
          />
          <KpiCard
            icon={Users}
            label="Deliveries Completed"
            value={t.delivered}
            sub={walkInCount > 0 ? `Plus ${walkInCount} store walk-in${walkInCount === 1 ? '' : 's'}` : 'Completed in range'}
            subTone="neutral"
            onClick={() => onGo('b2c', null, 'delivered')}
          />
          <KpiCard
            icon={IndianRupee}
            label="UPI Collected"
            value={t.collected}
            prefix="₹"
            formatINR
            sub={t.due > 0 ? `₹${t.due.toLocaleString('en-IN')} UPI due` : 'All orders settled'}
            subTone={t.due > 0 ? 'warn' : 'ok'}
            onClick={() => onGo('all_orders')}
          />
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            marginTop: 10,
            fontSize: 12,
            color: 'var(--ck-text-dim)',
          }}
        >
          <span className="tabular">
            <strong style={{ color: 'var(--ck-text)' }}>{t.pickedUp}</strong> picked up ·{' '}
            <strong style={{ color: 'var(--ck-text)' }}>{t.received}</strong> received ·{' '}
            <strong style={{ color: 'var(--ck-text)' }}>{t.awaiting}</strong> awaiting receipt
          </span>
          <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Store size={13} style={{ color: 'var(--ck-accent-2)' }} />
            <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{walkInCount}</strong> store walk-in{walkInCount === 1 ? '' : 's'}
          </span>
        </div>
      </section>

      {/* 2. Crisp Delay Alert Banner */}
      {(delayCounts.opsTotal > 0 || delayCounts.customer > 0) && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => onGo('delays_issues')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onGo('delays_issues');
            }
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
            padding: '13px 16px',
            borderRadius: 14,
            background: 'var(--ck-danger-soft)',
            border: '1px solid var(--ck-danger-border)',
            cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <AlertTriangle size={18} style={{ color: 'var(--ck-danger)', flexShrink: 0 }} />
            <div>
              <div className="tabular" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                {delayCounts.opsTotal} Operational Delay{delayCounts.opsTotal === 1 ? '' : 's'}
                {delayCounts.customer > 0 ? ` · ${delayCounts.customer} Customer Hold${delayCounts.customer === 1 ? '' : 's'}` : ''}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <StatusPill tone="danger" size="xs" label={`Pickup: ${delayCounts.pickup}`} />
                <StatusPill tone="warn" size="xs" label={`Processing: ${delayCounts.processing}`} />
                <StatusPill tone="warn" size="xs" label={`Delivery: ${delayCounts.delivery}`} />
                {delayCounts.customer > 0 && (
                  <StatusPill tone="blue" size="xs" label={`Hold: ${delayCounts.customer}`} />
                )}
              </div>
            </div>
          </div>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 12px',
              borderRadius: 9,
              background: 'var(--ck-surface)',
              border: '1px solid var(--ck-danger-border)',
              color: 'var(--ck-danger)',
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}
          >
            Open Delays &amp; Issues <ArrowRight size={13} />
          </span>
        </div>
      )}

      {/* 3. Main Split: Unified Volume Table + Live Floor Pulse */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
          gap: 14,
          alignItems: 'start',
        }}
      >
        {/* Single Unified B2C / B2B / Pass Volume Table (eliminates triple-repeated cards) */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, gridColumn: 'span 1' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              Unified Volume &amp; Revenue
            </h2>
            <span style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>B2C · B2B · Subscriptions</span>
          </div>

          <div className="ck-table-wrap">
            <table className="ck-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th style={{ textAlign: 'right' }}>Weight (kg)</th>
                  <th style={{ textAlign: 'right' }}>Pieces</th>
                  <th style={{ textAlign: 'right' }}>Revenue (₹)</th>
                </tr>
              </thead>
              <tbody>
                <tr onClick={() => onGo('all_orders')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Users size={14} style={{ color: 'var(--ck-accent-2)' }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>B2C Retail Orders</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Delivered regular orders</div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>{fmtKg(b2cKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{b2cClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700 }}>
                    ₹{b2cOrderRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
                <tr onClick={() => onGo('b2b')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Building2 size={14} style={{ color: 'var(--ck-accent-2)' }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>B2B Batches</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Hostels &amp; commercial</div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>{fmtKg(b2bKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{b2bClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700 }}>
                    ₹{b2bRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
                <tr onClick={() => onGo('orders')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IndianRupee size={14} style={{ color: 'var(--ck-violet)' }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>Andes Pass / Subscriptions</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                          {subscriptions.loaded
                            ? `${subscriptions.count} plan${subscriptions.count === 1 ? '' : 's'} started`
                            : 'Loading…'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', color: 'var(--ck-text-muted)' }}>—</td>
                  <td className="tabular" style={{ textAlign: 'right', color: 'var(--ck-text-muted)' }}>
                    {subscriptions.loaded ? subscriptions.count : '…'}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700 }}>
                    {subscriptions.loaded ? `₹${subRevenue.toLocaleString('en-IN')}` : '…'}
                  </td>
                </tr>
                <tr style={{ background: 'var(--ck-surface)' }}>
                  <td style={{ fontWeight: 700, color: 'var(--ck-text)' }}>Combined Total</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    {fmtKg(overallKg)}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    {overallClothes.toLocaleString('en-IN')}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, fontSize: 14.5, color: 'var(--ck-accent-2)' }}>
                    ₹{overallRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Live Floor Pulse Panel */}
        <section className="ck-card" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Grid3X3 size={16} style={{ color: 'var(--ck-accent-2)' }} />
              <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                Live Floor Pulse
              </h2>
            </div>
            <StatusPill tone="blue" size="xs" label={pulse.loaded ? 'LIVE' : 'SYNCING'} />
          </div>

          {/* Rack Occupancy Progress Bar */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
              <span style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>Racks A–J Occupancy</span>
              <span className="tabular" style={{ color: 'var(--ck-text)', fontWeight: 700 }}>
                {pulse.occupiedSlots}/{pulse.totalSlots || '—'} slots ({rackPct}%)
              </span>
            </div>
            <div style={{ height: 7, borderRadius: 999, background: 'var(--ck-surface)', border: '1px solid var(--ck-border)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${rackPct}%`,
                  height: '100%',
                  background: rackPct >= 90 ? 'var(--ck-danger-solid)' : rackPct >= 70 ? 'var(--ck-warn)' : 'var(--ck-accent)',
                  borderRadius: 999,
                  transition: 'width 280ms var(--ck-ease)',
                }}
              />
            </div>
          </div>

          {/* Compact Pulse Metrics Grid (hairline rows, zero nested cards!) */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', borderTop: '1px solid var(--ck-border)', paddingTop: 12, gap: '12px 16px' }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Racks A–J / Crates</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                {pulse.rackBags} <span style={{ fontSize: 12, color: 'var(--ck-text-dim)', fontWeight: 500 }}>· CR {pulse.crateBags}</span>
              </div>
              <div style={{ fontSize: 11, color: pulse.conflictBags > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)', marginTop: 2 }}>
                {pulse.conflictBags > 0 ? `${pulse.conflictBags} bag conflict${pulse.conflictBags === 1 ? '' : 's'}` : `${pulse.freeBags} free bags`}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Active Team Now</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                {pulse.workersActive} <span style={{ fontSize: 12, color: 'var(--ck-text-dim)', fontWeight: 500 }}>floor · {pulse.ridersOnDuty} riders</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                {pulse.workersTotal} staff · {pulse.ridersTotal} fleet
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Footwear &amp; Bags SLA</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-text)', marginTop: 2 }}>
                {footwearInRows.count} active
              </div>
              <div style={{ fontSize: 11, color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)', marginTop: 2 }}>
                {footwearInRows.overdue > 0 ? `${footwearInRows.overdue} past 48h SLA` : 'Within 2-day SLA'}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Walk-Ins (Range)</div>
              <div className="tabular" style={{ fontSize: 16, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                {walkInCount}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                Counter &amp; store pickup
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, paddingTop: 4, flexWrap: 'wrap' }}>
            <button type="button" className="ck-btn-secondary" style={{ flex: 1 }} onClick={() => onGo('floor')}>
              <Footprints size={14} /> Open Floor Map
            </button>
            <button type="button" className="ck-btn-ghost" onClick={() => onGo('team_live')}>
              <Radio size={14} /> Live Team
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
