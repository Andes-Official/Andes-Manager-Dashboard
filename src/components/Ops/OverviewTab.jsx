import React, { useMemo } from 'react';
import { Building2, Users, Package, Shirt, IndianRupee, AlertTriangle, ArrowRight, Sigma } from 'lucide-react';
import { fmtKg, Tile } from './shared';
import { receiptTotals } from '../../lib/orders';
import { classifyOrderDelay } from '../../lib/delayClassification';

const rupees = (n) => `₹${(n || 0).toLocaleString('en-IN')}`;

/** The three numbers the manager needs, for one side of the business. */
function Totals({ kg, clothes, revenue }) {
  return (
    <div className="overview-widgets-grid ops-grid-3">
      <Tile tone="blue" icon={<Package size={16} />} label="KG processed" value={fmtKg(kg)} />
      <Tile tone="purple" icon={<Shirt size={16} />} label="Clothes processed" value={clothes} />
      <Tile tone="sky" icon={<IndianRupee size={16} />} label="Total Revenue" value={rupees(revenue)} />
    </div>
  );
}

function SectionHead({ icon, title }) {
  return (
    <div className="ops-section-head">
      <h2 className="ops-h2">{icon} {title}</h2>
    </div>
  );
}

function BigTile({ tone, label, value, sub, subTone, onClick }) {
  return (
    <button type="button" className={`widget-card widget-${tone} ops-tile ops-tile-btn`} onClick={onClick}>
      <div className="widget-header"><span className="widget-label">{label}</span></div>
      <div className="widget-value">{value}</div>
      <div className={`ops-tile-sub ${subTone === 'bad' ? 'ops-sub-bad' : subTone === 'warn' ? 'ops-sub-warn' : ''}`}>{sub}</div>
    </button>
  );
}

// The red "N Active B2C Orders Delayed" banner is hidden for now. Set to true to show it again.
const SHOW_DELAYED_BANNER = false;

export default function OverviewTab({ b2c, b2bSum, rows = [], range, onGo, subscriptions = { amount: 0, count: 0, loaded: true } }) {
  const t = receiptTotals(rows, range || { from: '', to: '' });
  const bagText = t.missingBags > 0 ? ` · ${t.missingBags} bag${t.missingBags === 1 ? '' : 's'} missing` : '';
  const overallKg = Math.round(((b2bSum.kg || 0) + (b2c.kg || 0)) * 100) / 100;
  const overallClothes = (b2bSum.clothes || 0) + (b2c.clothes || 0);
  const subRevenue = subscriptions.amount || 0;
  const b2cTotalRevenue = (b2c.totalRevenue || 0) + subRevenue; // orders + subscriptions bought
  const overallRevenue = (b2bSum.totalRevenue || 0) + b2cTotalRevenue;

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

  return (
    <div className="ops-overview">
      <section>
        <div className="overview-widgets-grid ops-grid-4">
          <BigTile tone="blue" label="Pickups completed" value={t.pickedUp}
            sub={t.awaiting > 0 ? `${t.awaiting} awaiting store confirmation` : 'All confirmed by the store'}
            subTone={t.awaiting > 0 ? 'warn' : ''} onClick={() => onGo('b2c', null, 'pickedup')} />
          <BigTile tone="purple" label="Received at store" value={t.received}
            sub={t.mismatched > 0 ? `${t.mismatched} bag difference${t.mismatched === 1 ? '' : 's'}${bagText}` : t.awaiting > 0 ? `${t.awaiting} still to confirm` : 'Nothing waiting'}
            subTone={t.mismatched > 0 ? 'bad' : t.awaiting > 0 ? 'warn' : ''}
            onClick={() => onGo('b2c', null, t.mismatched > 0 ? 'bagdiff' : 'awaiting')} />
          <BigTile tone="sky" label="Deliveries completed" value={t.delivered} sub="Delivered in these dates"
            onClick={() => onGo('b2c', null, 'delivered')} />
          <BigTile tone="amber" label="Money collected" value={`₹${t.collected.toLocaleString('en-IN')}`}
            sub={t.due > 0 ? `₹${t.due.toLocaleString('en-IN')} still due` : 'Nothing due'}
            subTone={t.due > 0 ? 'warn' : ''} onClick={() => onGo('b2c', null, 'all')} />
        </div>
        <p className="ops-receipt-summary">
          <strong>{t.pickedUp}</strong> picked up · <strong>{t.received}</strong> received · <strong>{t.awaiting}</strong> awaiting receipt
          <span className="ops-muted"> — B2C customer orders. B2B batches are below.</span>
        </p>
      </section>

      <section>
        <SectionHead icon={<Building2 size={18} />} title="B2B Overview" />
        <Totals kg={b2bSum.kg} clothes={b2bSum.clothes} revenue={b2bSum.totalRevenue} />
      </section>

      <section>
        <SectionHead icon={<Users size={18} />} title="B2C Overview" />
        <Totals kg={b2c.kg} clothes={b2c.clothes} revenue={b2cTotalRevenue} />
        <div className="overview-widgets-grid ops-grid-3" style={{ marginTop: 12 }}>
          <Tile tone="amber" icon={<IndianRupee size={16} />} label="B2C order revenue" value={rupees(b2c.totalRevenue)} sub="Delivered regular orders in these dates" />
          <Tile tone="purple" icon={<IndianRupee size={16} />} label="Subscriptions bought"
            value={subscriptions.loaded ? rupees(subRevenue) : '…'}
            sub={subscriptions.loaded ? `${subscriptions.count} plan${subscriptions.count === 1 ? '' : 's'} started in these dates` : 'Loading…'} />
        </div>

        {(delayCounts.opsTotal > 0 || delayCounts.customer > 0) && (
          <div className="delayed-banner" style={{ marginTop: 14, cursor: 'pointer', flexWrap: 'wrap', gap: 10 }} onClick={() => onGo('delayed_hold')}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <AlertTriangle size={20} />
              <div>
                <div className="delayed-banner-title">
                  {delayCounts.opsTotal} Operational Delay{delayCounts.opsTotal === 1 ? '' : 's'}
                  {delayCounts.customer > 0 ? ` · ${delayCounts.customer} Customer Hold${delayCounts.customer === 1 ? '' : 's'}` : ''}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 5, fontSize: 11.5, fontWeight: 700 }}>
                  <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: 999 }}>Pickup: {delayCounts.pickup}</span>
                  <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: 999 }}>Processing: {delayCounts.processing}</span>
                  <span style={{ background: '#ffedd5', color: '#9a3412', padding: '2px 8px', borderRadius: 999 }}>Delivery: {delayCounts.delivery}</span>
                  <span style={{ background: '#dbeafe', color: '#1e3a8a', padding: '2px 8px', borderRadius: 999 }}>Customer Hold: {delayCounts.customer}</span>
                </div>
              </div>
            </div>
            <button type="button" className="btn-ghost btn-ghost-red" style={{ background: '#fff', fontSize: 13 }}>
              Open Delayed &amp; On Hold <ArrowRight size={14} />
            </button>
          </div>
        )}
      </section>

      <section>
        <SectionHead icon={<Sigma size={18} />} title="Overall Revenue & Processing Summary" />
        <Totals kg={overallKg} clothes={overallClothes} revenue={overallRevenue} />
      </section>
    </div>
  );
}
