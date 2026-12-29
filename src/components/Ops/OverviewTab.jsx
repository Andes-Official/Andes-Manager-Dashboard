import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import * as echarts from 'echarts';
import {
  AlertTriangle,
  ArrowRight,
  Bike,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Footprints,
  Grid3X3,
  IndianRupee,
  Package,
  Radio,
  Sparkles,
  Store,
  Truck,
  Users,
  WashingMachine,
} from 'lucide-react';
import { db } from '../../firebase';
import { fmtKg } from './shared';
import { isCancelledOrder, receiptTotals } from '../../lib/orders';
import { classifyOrderDelay } from '../../lib/delayClassification';
import { bagIsInCirculation } from '../../lib/darkStore';
import { isPureStoreWalkIn } from '../../lib/dispatchTracker';
import { MetricFormulaEye, RollingNumber, StatusPill } from '../ui';

const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function useViewportWidth() {
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function useConsoleTheme() {
  const readTheme = () => {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  };
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    setTheme(readTheme());
    const observer = new MutationObserver(() => {
      setTheme(readTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

function classifyPipelineStage(r) {
  if (!r) return null;
  if (r.status === 'cancelled' || isCancelledOrder(r.order || {})) return null;
  if (r.rewash?.isRewash) return null;
  if (r.isDelivered) return 'delivered';
  const st = String(r.effectiveOrderStatus || r.orderStatus || r.order?.zoneStatus || r.order?.status || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .trim();
  if (/out for delivery|delivery partner|dispatched for delivery/.test(st)) return 'out_for_delivery';
  if (/ready for delivery|ready for dispatch|ready for pickup|\border ready\b|^ready$/.test(st)) return 'ready';
  if (/reached laundry|reached store|at store|in store|washing|drying|ironing|folding|processing|tagging|sorting|quality check|\bqc\b|partial/.test(st)) return 'at_store';
  if (r.pickedUp || /picked up|order picked/.test(st)) {
    return r.receipt ? 'at_store' : 'picked_up';
  }
  return 'placed';
}

function KpiCard({
  icon: Icon,
  label,
  value,
  prefix = '',
  suffix = '',
  formatINR = false,
  sub,
  subTone = 'neutral',
  railClass = 'ck-urgency-rail-blue',
  formula,
  source,
  note,
  onClick,
}) {
  const subColor =
    subTone === 'danger'
      ? 'var(--ck-danger)'
      : subTone === 'warn'
        ? 'var(--ck-warn)'
        : subTone === 'ok'
          ? 'var(--ck-ok)'
          : 'var(--ck-text-dim)';

  const iconColors =
    railClass === 'ck-urgency-rail-rose'
      ? { bg: 'var(--ck-danger-soft)', border: 'var(--ck-danger-border)', fg: 'var(--ck-danger)' }
      : railClass === 'ck-urgency-rail-amber'
        ? { bg: 'var(--ck-warn-soft)', border: 'var(--ck-warn-border)', fg: 'var(--ck-warn)' }
        : railClass === 'ck-urgency-rail-emerald'
          ? { bg: 'var(--ck-ok-soft)', border: 'var(--ck-ok-border)', fg: 'var(--ck-ok)' }
          : railClass === 'ck-urgency-rail-violet'
            ? { bg: 'var(--ck-violet-soft)', border: 'var(--ck-violet-border)', fg: 'var(--ck-violet)' }
            : { bg: 'var(--ck-accent-soft)', border: 'var(--ck-accent-border)', fg: 'var(--ck-accent-2)' };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      className={`ck-bento ck-bento-interactive ${railClass}`}
      style={{
        textAlign: 'left',
        padding: '16px 18px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
        width: '100%',
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--ck-text-dim)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {label}
          </span>
          <MetricFormulaEye title={label} formula={formula} source={source} note={note} />
        </div>
        <span
          style={{
            width: 30,
            height: 30,
            borderRadius: 9,
            background: iconColors.bg,
            border: `1px solid ${iconColors.border}`,
            color: iconColors.fg,
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          <Icon size={15} />
        </span>
      </div>
      <div
        style={{
          fontSize: 28,
          fontWeight: 700,
          letterSpacing: '-0.025em',
          color: 'var(--ck-text)',
          lineHeight: 1.08,
        }}
      >
        <RollingNumber value={value} prefix={prefix} suffix={suffix} formatINR={formatINR} />
      </div>
      <div className="tabular" style={{ fontSize: 12, fontWeight: 500, color: subColor }}>
        {sub}
      </div>
    </div>
  );
}

function ChannelThroughputChart({ metric, b2cVal, b2bVal, subVal, theme, onBarClick }) {
  const hostRef = useRef(null);
  const chartRef = useRef(null);
  const onBarClickRef = useRef(onBarClick);
  onBarClickRef.current = onBarClick;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('click', (params) => {
      const target = params?.data?.target;
      if (target) onBarClickRef.current?.(target);
    });

    const ro = new ResizeObserver(() => {
      try { chart.resize(); } catch { /* ignore */ }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chartRef.current = null;
      try { chart.dispose(); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const isLight = theme === 'light';
    const textPrimary = isLight ? '#09090b' : '#fafafa';
    const textMuted = isLight ? '#52525b' : '#a1a1aa';
    const splitLine = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    const trackBg = isLight ? 'rgba(15, 23, 42, 0.04)' : 'rgba(255, 255, 255, 0.04)';
    const tooltipBg = isLight ? '#ffffff' : '#18181b';
    const tooltipBorder = isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.16)';

    const isRevenue = metric === 'revenue';
    const categories = isRevenue
      ? ['Andes Pass', 'B2B Batches', 'B2C Retail']
      : ['B2B Batches', 'B2C Retail'];
    const values = isRevenue
      ? [
        { value: Math.max(0, subVal), itemStyle: { color: '#8b5cf6' }, target: 'orders' },
        { value: Math.max(0, b2bVal), itemStyle: { color: '#38bdf8' }, target: 'b2b' },
        { value: Math.max(0, b2cVal), itemStyle: { color: '#1390f1' }, target: 'all_orders' },
      ]
      : [
        { value: Math.max(0, b2bVal), itemStyle: { color: '#38bdf8' }, target: 'b2b' },
        { value: Math.max(0, b2cVal), itemStyle: { color: '#1390f1' }, target: 'all_orders' },
      ];

    const fmtVal = (v) => (
      isRevenue
        ? `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`
        : `${fmtKg(v)}`
    );

    chart.setOption({
      animationDuration: 360,
      animationEasing: 'cubicOut',
      backgroundColor: 'transparent',
      grid: {
        top: 10,
        bottom: 24,
        left: 10,
        right: 84,
        containLabel: true,
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'none' },
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        borderWidth: 1,
        textStyle: { color: textPrimary, fontSize: 12, fontWeight: 600 },
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params;
          if (!item) return '';
          return `${item.name}: <strong>${fmtVal(item.value)}</strong>`;
        },
      },
      xAxis: {
        type: 'value',
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitLine } },
        axisLabel: {
          color: textMuted,
          fontSize: 10.5,
          formatter: (val) => {
            if (isRevenue) {
              if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
              if (val >= 1000) return `₹${(val / 1000).toFixed(0)}k`;
              return `₹${val}`;
            }
            return `${val}kg`;
          },
        },
      },
      yAxis: {
        type: 'category',
        data: categories,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: textPrimary,
          fontSize: 12,
          fontWeight: 600,
          margin: 12,
        },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 22,
          showBackground: true,
          backgroundStyle: {
            color: trackBg,
            borderRadius: 999,
          },
          itemStyle: {
            borderRadius: [4, 999, 999, 4],
          },
          label: {
            show: true,
            position: 'right',
            distance: 10,
            color: textPrimary,
            fontSize: 12,
            fontWeight: 700,
            formatter: (params) => fmtVal(params.value),
          },
          data: values,
        },
      ],
    }, true);
  }, [metric, b2cVal, b2bVal, subVal, theme]);

  return (
    <div
      ref={hostRef}
      style={{
        width: '100%',
        height: metric === 'revenue' ? 176 : 138,
        minWidth: 0,
      }}
      aria-label={`Channel ${metric} horizontal bar chart`}
    />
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
  const theme = useConsoleTheme();
  const vpWidth = useViewportWidth();
  const isDesktopDeck = vpWidth >= 980;
  const isWidePipeline = vpWidth >= 1020;
  const isMediumPipeline = vpWidth >= 600 && vpWidth < 1020;
  const [chartMetric, setChartMetric] = useState('revenue');

  const t = useMemo(() => receiptTotals(rows, range || { from: '', to: '' }), [rows, range]);
  const bagText = t.missingBags > 0 ? ` · ${t.missingBags} bag${t.missingBags === 1 ? '' : 's'} missing` : '';

  const walkInCount = useMemo(
    () => (rows || []).filter((r) => isPureStoreWalkIn(r.order || r)).length,
    [rows],
  );

  // Live Shift Pipeline counts derived strictly from `rows` (zero extra Firestore reads)
  const pipeline = useMemo(() => {
    const counts = {
      placed: 0,
      picked_up: 0,
      at_store: 0,
      ready: 0,
      out_for_delivery: 0,
      delivered: 0,
    };
    for (const r of rows || []) {
      const stage = classifyPipelineStage(r);
      if (stage && counts[stage] !== undefined) {
        counts[stage] += 1;
      }
    }
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return { counts, total };
  }, [rows]);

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

  const pipelineStages = [
    {
      id: 'placed',
      label: 'Placed',
      count: pipeline.counts.placed,
      icon: ClipboardCheck,
      rail: 'ck-urgency-rail-blue',
      accent: 'var(--ck-accent-2)',
      action: () => onGo('b2c', null, 'all'),
    },
    {
      id: 'picked_up',
      label: 'Picked Up',
      count: pipeline.counts.picked_up,
      icon: Truck,
      rail: 'ck-urgency-rail-sky',
      accent: 'var(--ck-accent-2)',
      action: () => onGo('b2c', null, 'pickedup'),
    },
    {
      id: 'at_store',
      label: 'At Store',
      count: pipeline.counts.at_store,
      icon: WashingMachine,
      rail: 'ck-urgency-rail-violet',
      accent: 'var(--ck-violet)',
      action: () => onGo('b2c', null, 'pickedup'),
    },
    {
      id: 'ready',
      label: 'Ready',
      count: pipeline.counts.ready,
      icon: Sparkles,
      rail: 'ck-urgency-rail-amber',
      accent: 'var(--ck-warn)',
      action: () => onGo('all_orders'),
    },
    {
      id: 'out_for_delivery',
      label: 'Out for Delivery',
      count: pipeline.counts.out_for_delivery,
      icon: Bike,
      rail: 'ck-urgency-rail-sky',
      accent: 'var(--ck-accent-2)',
      action: () => onGo('all_orders'),
    },
    {
      id: 'delivered',
      label: 'Delivered',
      count: pipeline.counts.delivered,
      icon: CheckCircle2,
      rail: 'ck-urgency-rail-emerald',
      accent: 'var(--ck-ok)',
      action: () => onGo('b2c', null, 'delivered'),
    },
  ];

  const showAlertBar = delayCounts.opsTotal > 0 || delayCounts.customer > 0 || t.mismatched > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, color: 'var(--ck-text)' }}>
      {/* 1. Interactive Shift Pipeline Strip (zero extra Firestore reads) */}
      <section className="ck-bento" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 700, letterSpacing: '-0.01em', color: 'var(--ck-text)' }}>
              Shift Pipeline
            </h2>
            <MetricFormulaEye
              title="Shift Pipeline Stages"
              formula="Placed → Picked Up → At Store → Ready → Out for Delivery → Delivered"
              source="Loaded order rows in selected range"
              note="Computed strictly in-memory from non-cancelled, non-rewash orders (zero extra Firestore reads). Click any stage to jump to Orders."
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
            <span className="tabular">
              <strong style={{ color: 'var(--ck-text)' }}>{pipeline.total}</strong> active &amp; completed in range
            </span>
            <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Store size={12.5} style={{ color: 'var(--ck-accent-2)' }} />
              <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{walkInCount}</strong> walk-in{walkInCount === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isWidePipeline
              ? 'repeat(6, minmax(0, 1fr))'
              : isMediumPipeline
                ? 'repeat(3, minmax(0, 1fr))'
                : 'repeat(2, minmax(0, 1fr))',
            gap: 8,
          }}
        >
          {pipelineStages.map((stage, idx) => {
            const Icon = stage.icon;
            const sharePct = pipeline.total > 0 ? Math.round((stage.count / pipeline.total) * 100) : 0;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={stage.action}
                className={stage.rail}
                style={{
                  position: 'relative',
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 11,
                  border: '1px solid var(--ck-border)',
                  background: 'var(--ck-surface-2)',
                  color: 'var(--ck-text)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  minWidth: 0,
                  transition: 'border-color 140ms var(--ck-ease), background 140ms var(--ck-ease)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ck-text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {stage.label}
                  </span>
                  <Icon size={13} style={{ color: stage.accent, flexShrink: 0 }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 }}>
                  <span className="tabular" style={{ fontSize: 21, fontWeight: 700, lineHeight: 1.05, color: 'var(--ck-text)' }}>
                    <RollingNumber value={stage.count} />
                  </span>
                  <span className="tabular" style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>
                    {sharePct}%
                  </span>
                </div>
                {isWidePipeline && idx < pipelineStages.length - 1 && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      right: -8,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      zIndex: 2,
                      width: 14,
                      height: 14,
                      borderRadius: 999,
                      background: 'var(--ck-surface)',
                      border: '1px solid var(--ck-border-strong)',
                      display: 'grid',
                      placeItems: 'center',
                      color: 'var(--ck-text-muted)',
                      pointerEvents: 'none',
                    }}
                  >
                    <ArrowRight size={8.5} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Primary 4 KPI Cards (Sculpted Bento + Urgency Rails + Formula Eyes) */}
      <section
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
          railClass={t.awaiting > 0 ? 'ck-urgency-rail-amber' : 'ck-urgency-rail-blue'}
          sub={t.awaiting > 0 ? `${t.awaiting} awaiting store receipt` : 'All confirmed at store'}
          subTone={t.awaiting > 0 ? 'warn' : 'ok'}
          formula="count(live orders where pickedUp && pickupDay in range)"
          source="cartdetails via receiptTotals()"
          note="Each non-rewash order is counted once regardless of rider pickup attempts."
          onClick={() => onGo('b2c', null, 'pickedup')}
        />
        <KpiCard
          icon={Package}
          label="Received at Store"
          value={t.received}
          railClass={t.mismatched > 0 ? 'ck-urgency-rail-rose' : t.awaiting > 0 ? 'ck-urgency-rail-amber' : 'ck-urgency-rail-emerald'}
          sub={
            t.mismatched > 0
              ? `${t.mismatched} bag mismatch${t.mismatched === 1 ? '' : 'es'}${bagText}`
              : t.awaiting > 0
                ? `${t.awaiting} still pending`
                : 'Zero bag discrepancies'
          }
          subTone={t.mismatched > 0 ? 'danger' : t.awaiting > 0 ? 'warn' : 'ok'}
          formula="count(picked-up orders with storeReceipt.bags recorded)"
          source="order_verifications.storeReceipt"
          note="Bag mismatches flag orders where store receipt bag count differs from rider picked bags."
          onClick={() => onGo('b2c', null, t.mismatched > 0 ? 'bagdiff' : 'awaiting')}
        />
        <KpiCard
          icon={Users}
          label="Deliveries Completed"
          value={t.delivered}
          railClass="ck-urgency-rail-sky"
          sub={walkInCount > 0 ? `Plus ${walkInCount} store walk-in${walkInCount === 1 ? '' : 's'}` : 'Completed in range'}
          subTone="neutral"
          formula="count(live orders where isDelivered && (dropDay || pickupDay) in range)"
          source="cartdetails via receiptTotals()"
          note="Includes rider deliveries completed in the active date window; excludes cancelled and rewash orders."
          onClick={() => onGo('b2c', null, 'delivered')}
        />
        <KpiCard
          icon={IndianRupee}
          label="UPI Collected"
          value={t.collected}
          prefix="₹"
          formatINR
          railClass={t.due > 0 ? 'ck-urgency-rail-amber' : 'ck-urgency-rail-emerald'}
          sub={t.due > 0 ? `₹${t.due.toLocaleString('en-IN')} UPI due` : 'All orders settled'}
          subTone={t.due > 0 ? 'warn' : 'ok'}
          formula="sum(payment.amount for live in-scope orders where payment.isPaid)"
          source="cartdetails + verification payment status"
          note="In-scope orders have either pickupDay or dropDay inside the active range."
          onClick={() => onGo('all_orders')}
        />
      </section>

      {/* 3. High-Signal Delay & Bag-Mismatch Alert Bar */}
      {showAlertBar && (
        <div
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
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--ck-surface)',
                border: '1px solid var(--ck-danger-border)',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <AlertTriangle size={17} style={{ color: 'var(--ck-danger)' }} />
            </span>
            <div>
              <div className="tabular" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                {delayCounts.opsTotal > 0
                  ? `${delayCounts.opsTotal} Operational Delay${delayCounts.opsTotal === 1 ? '' : 's'}`
                  : 'Action Required'}
                {delayCounts.customer > 0 ? ` · ${delayCounts.customer} Customer Hold${delayCounts.customer === 1 ? '' : 's'}` : ''}
                {t.mismatched > 0 ? ` · ${t.mismatched} Bag Mismatch${t.mismatched === 1 ? '' : 'es'}` : ''}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {delayCounts.pickup > 0 && <StatusPill tone="danger" size="xs" label={`Pickup: ${delayCounts.pickup}`} />}
                {delayCounts.processing > 0 && <StatusPill tone="warn" size="xs" label={`Processing: ${delayCounts.processing}`} />}
                {delayCounts.delivery > 0 && <StatusPill tone="warn" size="xs" label={`Delivery: ${delayCounts.delivery}`} />}
                {t.mismatched > 0 && <StatusPill tone="danger" size="xs" label={`Bag Diff: ${t.mismatched}${bagText}`} />}
                {delayCounts.customer > 0 && <StatusPill tone="violet" size="xs" label={`Hold: ${delayCounts.customer}`} />}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {t.mismatched > 0 && (
              <button
                type="button"
                className="ck-btn-secondary"
                onClick={() => onGo('b2c', null, 'bagdiff')}
              >
                Review Bags
              </button>
            )}
            <button
              type="button"
              className="ck-btn-danger"
              onClick={() => onGo('delays_issues')}
            >
              Open Delays &amp; Issues <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 4. 2-Column Operations Deck */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isDesktopDeck ? 'minmax(0, 1.38fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
          gap: 14,
          alignItems: 'start',
        }}
      >
        {/* Left Column: Channel & Throughput Visual Card + Unified Table */}
        <section className="ck-bento" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                Channel &amp; Throughput
              </h2>
              <MetricFormulaEye
                title="Channel Breakdown"
                formula="Combined = B2C Retail + B2B Batches + Andes Pass"
                source="b2cTotals, b2bTotals, subscriptions"
                note="Click any bar or table row to jump to that channel's ledger."
              />
            </div>

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: 3,
                borderRadius: 10,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
              }}
              role="group"
              aria-label="Chart metric toggle"
            >
              <button
                type="button"
                className={chartMetric === 'revenue' ? 'ck-btn-primary' : 'ck-btn-ghost'}
                style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 7 }}
                onClick={() => setChartMetric('revenue')}
              >
                Revenue (₹)
              </button>
              <button
                type="button"
                className={chartMetric === 'kg' ? 'ck-btn-primary' : 'ck-btn-ghost'}
                style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 7 }}
                onClick={() => setChartMetric('kg')}
              >
                Weight (kg)
              </button>
            </div>
          </div>

          <ChannelThroughputChart
            metric={chartMetric}
            b2cVal={chartMetric === 'revenue' ? b2cOrderRevenue : b2cKg}
            b2bVal={chartMetric === 'revenue' ? b2bRevenue : b2bKg}
            subVal={subRevenue}
            theme={theme}
            onBarClick={(target) => onGo(target)}
          />

          <div className="ck-table-wrap" style={{ boxShadow: 'none' }}>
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
                      <Users size={14} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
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
                      <Building2 size={14} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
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
                      <IndianRupee size={14} style={{ color: 'var(--ck-violet)', flexShrink: 0 }} />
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
                <tr style={{ background: 'var(--ck-surface-2)' }}>
                  <td style={{ fontWeight: 700, color: 'var(--ck-text)' }}>Combined Total</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    {fmtKg(overallKg)}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    {overallClothes.toLocaleString('en-IN')}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, fontSize: 14, color: 'var(--ck-accent-2)' }}>
                    ₹{overallRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Right Column: Upgraded Live Floor & Fleet Telemetry */}
        <section className="ck-bento" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 15, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Grid3X3 size={16} style={{ color: 'var(--ck-accent-2)' }} />
              <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                Live Floor &amp; Fleet Telemetry
              </h2>
            </div>
            <StatusPill tone={pulse.loaded ? 'ok' : 'blue'} size="xs" label={pulse.loaded ? 'LIVE' : 'SYNCING'} />
          </div>

          {/* Rack Occupancy Bar */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 7 }}>
              <span style={{ color: 'var(--ck-text-dim)', fontWeight: 600 }}>Racks A–J Occupancy</span>
              <span className="tabular" style={{ color: 'var(--ck-text)', fontWeight: 700 }}>
                {pulse.occupiedSlots}/{pulse.totalSlots || '—'} slots ({rackPct}%)
              </span>
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 999,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${rackPct}%`,
                  height: '100%',
                  background: rackPct >= 90 ? 'var(--ck-danger-solid)' : rackPct >= 70 ? 'var(--ck-warn)' : 'var(--ck-accent)',
                  borderRadius: 999,
                  transition: 'width 300ms var(--ck-ease)',
                }}
              />
            </div>
          </div>

          {/* Bag Circulation Chips */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ck-text-muted)' }}>
              Bag Circulation
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <span className="ck-pill ck-pill-sm ck-pill-blue">Racks: {pulse.rackBags}</span>
              <span className="ck-pill ck-pill-sm ck-pill-sky">Crates: {pulse.crateBags}</span>
              <span className="ck-pill ck-pill-sm ck-pill-neutral">Free: {pulse.freeBags}</span>
              {pulse.conflictBags > 0 && (
                <span className="ck-pill ck-pill-sm ck-pill-danger">
                  Conflicts: {pulse.conflictBags}
                </span>
              )}
            </div>
          </div>

          {/* Hairline Telemetry Grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              borderTop: '1px solid var(--ck-border)',
              paddingTop: 14,
              gap: '14px 16px',
            }}
          >
            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Workers on Floor</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 3 }}>
                <RollingNumber value={pulse.workersActive} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                of {pulse.workersTotal} active staff
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Riders on Duty</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 3 }}>
                <RollingNumber value={pulse.ridersOnDuty} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                of {pulse.ridersTotal} fleet riders
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Footwear &amp; Bags 48h SLA</div>
              <div
                className="tabular"
                style={{
                  fontSize: 19,
                  fontWeight: 700,
                  color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-text)',
                  marginTop: 3,
                }}
              >
                <RollingNumber value={footwearInRows.count} suffix=" active" />
              </div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: footwearInRows.overdue > 0 ? 600 : 500,
                  color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-ok)',
                  marginTop: 2,
                }}
              >
                {footwearInRows.overdue > 0 ? `${footwearInRows.overdue} past 48h SLA` : 'Within 2-day SLA'}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 600 }}>Store Walk-Ins</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 3 }}>
                <RollingNumber value={walkInCount} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                Counter &amp; self-pickup
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, paddingTop: 6, borderTop: '1px solid var(--ck-border)', flexWrap: 'wrap' }}>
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
