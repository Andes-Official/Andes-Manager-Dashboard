import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import * as echarts from 'echarts';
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
  Zap,
} from 'lucide-react';
import { db } from '../../firebase';
import { fmtKg } from './shared';
import { isActiveDispatchRider, isActivePriorityOrder, partitionRangeOrders, receiptTotals } from '../../lib/orders';
import { classifyOrderDelay, summarizeLiveDelays } from '../../lib/delayClassification';
import { summarizeDarkStoreFloor } from '../../lib/darkStore';
import { CockpitChart, CockpitSkeleton, MetricFormulaEye, RollingNumber, StatusPill } from '../ui';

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

const DOT_CLASS = {
  blue: 'ck-dot-blue',
  rose: 'ck-dot-rose',
  amber: 'ck-dot-amber',
  ok: 'ck-dot-ok',
  violet: 'ck-dot-violet',
  neutral: 'ck-dot-neutral',
};

function KpiCard({
  icon: Icon,
  label,
  value,
  prefix = '',
  suffix = '',
  formatINR = false,
  sub,
  subTone = 'neutral',
  dotTone = 'blue',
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
          : 'var(--ck-text-muted)';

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
      className="ck-bento ck-bento-interactive"
      style={{
        textAlign: 'left',
        padding: '15px 16px',
        borderRadius: 12,
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 7,
        width: '100%',
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className={`ck-dot ${DOT_CLASS[dotTone] || 'ck-dot-neutral'}`} />
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.045em',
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
        <Icon size={14} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
      </div>
      <div
        style={{
          fontSize: 27,
          fontWeight: 700,
          letterSpacing: '-0.025em',
          color: 'var(--ck-text)',
          lineHeight: 1.08,
        }}
      >
        <RollingNumber value={value} prefix={prefix} suffix={suffix} formatINR={formatINR} />
      </div>
      <div className="tabular" style={{ fontSize: 11.5, fontWeight: 500, color: subColor }}>
        {sub}
      </div>
    </div>
  );
}

function ChannelThroughputChart({ metric, b2cVal, b2bVal, subVal, passVal, theme, onBarClick }) {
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
    const textPrimary = isLight ? '#111318' : '#f0f1f4';
    const textMuted = isLight ? '#525866' : '#9ba1ad';
    const splitLine = isLight ? 'rgba(17, 19, 24, 0.07)' : 'rgba(255, 255, 255, 0.06)';
    const trackBg = isLight ? 'rgba(17, 19, 24, 0.04)' : 'rgba(255, 255, 255, 0.035)';
    const tooltipBg = isLight ? '#ffffff' : '#14161a';
    const tooltipBorder = isLight ? 'rgba(17, 19, 24, 0.14)' : 'rgba(255, 255, 255, 0.14)';

    const isRevenue = metric === 'revenue';
    const categories = isRevenue
      ? ['Andes Pass', 'Subscriptions', 'B2B Batches', 'B2C Retail']
      : ['B2B Batches', 'B2C Retail'];
    const values = isRevenue
      ? [
        { value: Math.max(0, passVal), itemStyle: { color: '#38bdf8' }, target: 'subscribers_pass' },
        { value: Math.max(0, subVal), itemStyle: { color: '#a78bfa' }, target: 'subscribers' },
        { value: Math.max(0, b2bVal), itemStyle: { color: '#58a6ff' }, target: 'b2b' },
        { value: Math.max(0, b2cVal), itemStyle: { color: '#2589f5' }, target: 'all_orders' },
      ]
      : [
        { value: Math.max(0, b2bVal), itemStyle: { color: '#58a6ff' }, target: 'b2b' },
        { value: Math.max(0, b2cVal), itemStyle: { color: '#2589f5' }, target: 'all_orders' },
      ];

    const fmtVal = (v) => (
      isRevenue
        ? `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`
        : `${fmtKg(v)}`
    );

    chart.setOption({
      animationDuration: 320,
      animationEasing: 'cubicOut',
      backgroundColor: 'transparent',
      grid: {
        top: 10,
        bottom: 28,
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
        textStyle: { color: textPrimary, fontSize: 12, fontWeight: 500 },
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params;
          if (!item) return '';
          return `<span style="color:${textMuted}">${item.name}</span><br/><strong>${fmtVal(item.value)}</strong>`;
        },
      },
      xAxis: {
        type: 'value',
        splitNumber: 3,
        minInterval: 1,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitLine } },
        axisLabel: {
          color: textMuted,
          fontSize: 10.5,
          hideOverlap: true,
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
          color: textMuted,
          fontSize: 11.5,
          fontWeight: 600,
          margin: 12,
        },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 20,
          showBackground: true,
          backgroundStyle: {
            color: trackBg,
            borderRadius: 999,
          },
          itemStyle: {
            borderRadius: [3, 999, 999, 3],
          },
          label: {
            show: true,
            position: 'right',
            distance: 10,
            color: textPrimary,
            fontSize: 11.5,
            fontWeight: 600,
            formatter: (params) => fmtVal(params.value),
          },
          data: values,
        },
      ],
    }, true);
  }, [metric, b2cVal, b2bVal, subVal, passVal, theme]);

  return (
    <div
      ref={hostRef}
      style={{
        width: '100%',
        height: metric === 'revenue' ? 198 : 134,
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
  partition = null,
  receipt = null,
  liveDelays = null,
  range,
  onGo,
  subscriptions = { amount: 0, count: 0, loaded: true },
  andesPass = { amount: 0, count: 0, loaded: true },
}) {
  const theme = useConsoleTheme();
  const vpWidth = useViewportWidth();
  const isDesktopDeck = vpWidth >= 980;
  const isWidePipeline = vpWidth >= 1020;
  const isMediumPipeline = vpWidth >= 600 && vpWidth < 1020;
  const [chartMetric, setChartMetric] = useState('revenue');
  const [pipelineView, setPipelineView] = useState('grid'); // 'grid' | 'chart'

  const effectivePartition = useMemo(
    () => partition || partitionRangeOrders(rows, range),
    [partition, rows, range],
  );
  const t = useMemo(
    () => receipt || receiptTotals(rows, range || { from: '', to: '' }),
    [receipt, rows, range],
  );
  const bagText = t.missingBags > 0 ? ` · ${t.missingBags} bag${t.missingBags === 1 ? '' : 's'} missing` : '';

  const walkInCount = effectivePartition.walkInActiveCount;

  // Live Shift Pipeline counts derived from the single partition shared with Orders tabs
  const pipeline = useMemo(() => ({
    counts: effectivePartition.pipelineCounts,
    total: effectivePartition.pipelineCounts.total,
  }), [effectivePartition.pipelineCounts]);

  const subRevenue = Number(subscriptions.amount) || 0;
  const passRevenue = Number(andesPass.amount) || 0;
  const b2cOrderRevenue = Number(b2c.totalRevenue) || 0;
  const b2cRetailKg = Number(b2c.retailKg ?? b2c.kg) || 0;
  const b2cRetailClothes = Number(b2c.retailClothes ?? b2c.clothes) || 0;
  const subKg = Number(b2c.subKg) || 0;
  const subClothes = Number(b2c.subClothes) || 0;
  const subOrderCount = Number(b2c.subOrders) || 0;
  const passKg = Number(b2c.passKg) || 0;
  const passClothes = Number(b2c.passClothes) || 0;
  const passOrderCount = Number(b2c.passOrders) || 0;
  const b2cKg = Number(b2c.kg) || 0;
  const b2cClothes = Number(b2c.clothes) || 0;
  const b2bKg = Number(b2bSum.kg) || 0;
  const b2bClothes = Number(b2bSum.clothes) || 0;
  const b2bRevenue = Number(b2bSum.totalRevenue) || 0;
  const overallKg = Math.round((b2bKg + b2cRetailKg + subKg + passKg) * 100) / 100;
  const overallClothes = b2bClothes + b2cRetailClothes + subClothes + passClothes;
  const overallRevenue = b2bRevenue + b2cOrderRevenue + subRevenue + passRevenue;

  const activePriorityCount = useMemo(() => {
    const src = liveDelays?.orders?.length ? liveDelays.orders : (rows || []);
    return src.filter((item) => isActivePriorityOrder(item)).length;
  }, [liveDelays?.orders, rows]);

  const delayCounts = useMemo(() => {
    if (liveDelays?.counts) return liveDelays.counts;
    return summarizeLiveDelays((rows || []).map((r) => r.order || r)).counts;
  }, [liveDelays, rows]);

  const footwearInRows = useMemo(() => {
    if (liveDelays?.loading) {
      return { count: 0, overdue: 0, loading: true };
    }
    if (liveDelays?.footwearStats) {
      return { ...liveDelays.footwearStats, loading: false };
    }
    let count = 0;
    let overdue = 0;
    for (const r of rows || []) {
      const lines = r.lines || [];
      const hasShoe = lines.some((l) => {
        const nm = String(l.name || '');
        if (/laundry\s*bag|jute\s*bag|garment\s*bag/i.test(nm)) return false;
        return l.group === 'shoes' || /shoe|sneaker|bag|boot/i.test(nm);
      });
      if (!hasShoe || r.isDelivered || /cancel/i.test(String(r.orderStatus || ''))) continue;
      count += 1;
      const d = classifyOrderDelay(r.order || r);
      if (d.isOperationalDelay) overdue += 1;
    }
    return { count, overdue, loading: false };
  }, [liveDelays, rows]);

  const unassignedCount = liveDelays?.unassignedCount ?? 0;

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

  const pulseBagsRef = useRef([]);
  const pulseSlotsRef = useRef([]);
  const pulseReadyRef = useRef({ bags: false, slots: false, workers: false, shifts: false, riders: false });

  useEffect(() => {
    const unsubs = [];
    const today = todayIst();
    const markReady = (key) => {
      pulseReadyRef.current[key] = true;
      const r = pulseReadyRef.current;
      if (r.bags && r.slots && r.workers && r.shifts && r.riders) {
        setPulse((p) => (p.loaded ? p : { ...p, loaded: true }));
      }
    };
    const syncFloorPulse = () => {
      const floor = summarizeDarkStoreFloor(pulseBagsRef.current, pulseSlotsRef.current);
      setPulse((p) => ({
        ...p,
        rackBags: floor.rackBags,
        totalRackBags: floor.totalRackBags,
        crateBags: floor.crateBags,
        activeCrateBags: floor.activeCrateBags,
        conflictBags: floor.conflictBags,
        outBags: floor.outBags,
        freeBags: floor.freeBags,
        totalFreeBags: floor.totalFreeBags,
        totalSlots: floor.activeSlots,
        occupiedSlots: floor.occupiedSlots,
      }));
    };

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'jute_bags'),
          (snap) => {
            if (snap.metadata?.fromCache && snap.empty && navigator.onLine !== false) return;
            pulseBagsRef.current = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
            syncFloorPulse();
            markReady('bags');
          },
          () => { markReady('bags'); },
        ),
      );
    } catch { markReady('bags'); }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'dark_store_slots'),
          (snap) => {
            if (snap.metadata?.fromCache && snap.empty && navigator.onLine !== false) return;
            pulseSlotsRef.current = snap.docs.map((d) => ({ slotId: d.id, ...(d.data() || {}) }));
            syncFloorPulse();
            markReady('slots');
          },
          () => { markReady('slots'); },
        ),
      );
    } catch { markReady('slots'); }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'salary_workers'),
          (snap) => {
            if (snap.metadata?.fromCache && snap.empty && navigator.onLine !== false) return;
            const active = snap.docs.filter((d) => d.data()?.active !== false).length;
            setPulse((p) => ({ ...p, workersTotal: active }));
            markReady('workers');
          },
          () => { markReady('workers'); },
        ),
      );
    } catch { markReady('workers'); }

    try {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'worker_shifts'), where('date', '==', today), limit(100)),
          (snap) => {
            const onFloor = snap.docs.filter((d) => {
              const s = d.data() || {};
              const st = String(s.status || '').toLowerCase();
              if (st === 'on_break' || st === 'between_blocks' || st === 'checked_out' || st === 'completed') return false;
              return st === 'checked_in' || st === 'active' || st === 'working' || (!s.check_out_at && Boolean(s.check_in_at));
            }).length;
            setPulse((p) => ({ ...p, workersActive: onFloor }));
            markReady('shifts');
          },
          () => { markReady('shifts'); },
        ),
      );
    } catch { markReady('shifts'); }

    try {
      unsubs.push(
        onSnapshot(
          collection(db, 'riders'),
          (snap) => {
            if (snap.metadata?.fromCache && snap.empty && navigator.onLine !== false) return;
            let ridersTotal = 0;
            let ridersOnDuty = 0;
            snap.docs.forEach((d) => {
              const r = { id: d.id, ...(d.data() || {}) };
              if (!isActiveDispatchRider(r)) return;
              ridersTotal += 1;
              if (r.onDuty === true || r.isOnline === true || String(r.dutyStatus || '').toLowerCase() === 'on_duty') {
                ridersOnDuty += 1;
              }
            });
            setPulse((p) => ({ ...p, ridersTotal, ridersOnDuty }));
            markReady('riders');
          },
          () => { markReady('riders'); },
        ),
      );
    } catch { markReady('riders'); }

    return () => {
      unsubs.forEach((u) => {
        try { u?.(); } catch { /* ignore */ }
      });
    };
  }, []);

  const rackPct = pulse.totalSlots > 0 ? Math.min(100, Math.round((pulse.occupiedSlots / pulse.totalSlots) * 100)) : 0;

  const pipelineChartOption = useMemo(() => {
    const stages = [
      { label: 'Placed', val: pipeline.counts.placed, color: '#2589f5' },
      { label: 'Picked Up (Transit)', val: pipeline.counts.picked_up, color: '#38bdf8' },
      { label: 'At Store', val: pipeline.counts.at_store, color: '#a78bfa' },
      { label: 'Ready', val: pipeline.counts.ready, color: '#f59e0b' },
      { label: 'Out for Deliv.', val: pipeline.counts.out_for_delivery, color: '#60a5fa' },
      { label: 'Delivered', val: pipeline.counts.delivered, color: '#10b981' },
    ];
    return {
      grid: { left: 10, right: 64, top: 14, bottom: 18, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const p = params?.[0];
          if (!p) return '';
          const pct = pipeline.total > 0 ? Math.round((p.value / pipeline.total) * 100) : 0;
          return `<b>${p.name}</b><br/>${p.value} orders (${pct}%)`;
        },
      },
      xAxis: { type: 'value', minInterval: 1, max: (v) => (v.max > 0 ? Math.ceil(v.max * 1.15) : 1) },
      yAxis: { type: 'category', data: [...stages].reverse().map((s) => s.label) },
      series: [
        {
          name: 'Orders',
          type: 'bar',
          barMaxWidth: 16,
          data: [...stages].reverse().map((s) => ({ value: s.val, itemStyle: { color: s.color, borderRadius: [0, 6, 6, 0] } })),
          label: {
            show: true,
            position: 'right',
            distance: 8,
            formatter: '{c}',
            fontSize: 11,
            fontWeight: 600,
            color: theme === 'light' ? '#111318' : '#f0f1f4',
          },
        },
      ],
    };
  }, [pipeline, theme]);

  const rackGaugeOption = useMemo(() => {
    const col = rackPct >= 90 ? '#ef4444' : rackPct >= 70 ? '#f59e0b' : '#2589f5';
    return {
      series: [
        {
          type: 'gauge',
          startAngle: 205,
          endAngle: -25,
          min: 0,
          max: 100,
          radius: '88%',
          center: ['50%', '55%'],
          progress: { show: true, roundCap: true, width: 9, itemStyle: { color: col } },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 9,
              color: [[1, theme === 'light' ? 'rgba(17,19,24,0.08)' : 'rgba(255,255,255,0.09)']],
            },
          },
          pointer: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          title: { show: true, offsetCenter: [0, '42%'], fontSize: 10.5, fontWeight: 500, color: theme === 'light' ? '#525866' : '#9ba1ad' },
          detail: {
            offsetCenter: [0, '-8%'],
            fontSize: 19,
            fontWeight: 700,
            color: theme === 'light' ? '#111318' : '#f0f1f4',
            formatter: '{value}%',
          },
          data: [{ value: rackPct, name: `${pulse.occupiedSlots}/${pulse.totalSlots || 0} slots` }],
        },
      ],
    };
  }, [rackPct, pulse.occupiedSlots, pulse.totalSlots, theme]);

  const bagDonutOption = useMemo(() => {
    const items = [
      { name: 'Racks', value: pulse.rackBags, color: '#2589f5' },
      { name: 'Crates', value: pulse.crateBags, color: '#a78bfa' },
      { name: 'Free', value: pulse.freeBags, color: theme === 'light' ? '#cbd5e1' : '#3f4552' },
      { name: 'Conflicts', value: pulse.conflictBags, color: '#ef4444' },
    ].filter((x) => x.value > 0);
    if (!items.length) return null;
    return {
      tooltip: { trigger: 'item', formatter: (p) => `<b>${p.name}</b>: ${p.value} bags (${p.percent}%)` },
      series: [
        {
          type: 'pie',
          radius: ['52%', '80%'],
          center: ['50%', '50%'],
          itemStyle: { borderColor: theme === 'light' ? '#ffffff' : '#14161a', borderWidth: 2 },
          label: { show: false },
          data: items.map((x) => ({ name: x.name, value: x.value, itemStyle: { color: x.color } })),
        },
      ],
    };
  }, [pulse.rackBags, pulse.crateBags, pulse.freeBags, pulse.conflictBags, theme]);

  const pipelineStages = [
    {
      id: 'placed',
      label: 'Placed',
      count: pipeline.counts.placed,
      dotClass: 'ck-dot-blue',
      action: () => onGo('b2c', null, 'all'),
    },
    {
      id: 'picked_up',
      label: 'Picked Up (Transit)',
      count: pipeline.counts.picked_up,
      dotClass: 'ck-dot-blue',
      action: () => onGo('b2c', null, 'picked_only'),
    },
    {
      id: 'at_store',
      label: 'At Store',
      count: pipeline.counts.at_store,
      dotClass: 'ck-dot-violet',
      action: () => onGo('b2c', null, 'at_store'),
    },
    {
      id: 'ready',
      label: 'Ready',
      count: pipeline.counts.ready,
      dotClass: 'ck-dot-amber',
      action: () => onGo('b2c', null, 'ready'),
    },
    {
      id: 'out_for_delivery',
      label: 'Out for Delivery',
      count: pipeline.counts.out_for_delivery,
      dotClass: 'ck-dot-blue',
      action: () => onGo('b2c', null, 'out_for_delivery'),
    },
    {
      id: 'delivered',
      label: 'Delivered',
      count: pipeline.counts.delivered,
      dotClass: 'ck-dot-ok',
      action: () => onGo('b2c', null, 'delivered'),
    },
  ];

  const showAlertBar = delayCounts.opsTotal > 0 || delayCounts.customer > 0 || delayCounts.stuck > 0 || unassignedCount > 0 || t.mismatched > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {/* 1. Compact Utilitarian Shift Pipeline Strip */}
      <section className="ck-bento" style={{ borderRadius: 12, overflow: 'hidden' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--ck-border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <h2 style={{ margin: 0, fontSize: 12.5, fontWeight: 600, letterSpacing: '-0.01em', color: 'var(--ck-text)' }}>
              Shift Pipeline (Cohort)
            </h2>
            <MetricFormulaEye
              title="Shift Pipeline Stages"
              formula="Placed -> Picked Up -> At Store -> Ready -> Out for Delivery -> Delivered"
              algorithm="Each non-cancelled, non-rewash order maps into exactly one live stage from effectiveOrderStatus and storeReceipt."
              rules={[
                'Cancelled and rewash orders are omitted from stage totals.',
                'Picked Up promotes to At Store when a store receipt is recorded.',
              ]}
              source="Loaded order rows in selected range"
              note="Computed strictly in-memory (zero extra reads). Click any stage to jump to Orders."
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
            <div style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 7, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)' }}>
              {[
                { id: 'grid', label: 'Cards' },
                { id: 'chart', label: 'Funnel' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPipelineView(m.id)}
                  style={{
                    padding: '2px 8px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    borderRadius: 5,
                    border: 'none',
                    cursor: 'pointer',
                    background: pipelineView === m.id ? 'var(--ck-surface)' : 'transparent',
                    color: pipelineView === m.id ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                    fontFamily: 'var(--ck-font)',
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <span className="tabular">
              <strong style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{pipeline.total}</strong> in range
            </span>
            <span style={{ color: 'var(--ck-border-strong)' }}>·</span>
            <button
              type="button"
              onClick={() => onGo('walkins')}
              className="ck-link-btn"
              title="Open Walk-In Orders tab"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--ck-text-muted)', textDecoration: 'none' }}
            >
              <Store size={12} style={{ color: 'var(--ck-text-dim)' }} />
              <strong className="tabular" style={{ color: 'var(--ck-text)', fontWeight: 600 }}>{walkInCount}</strong> walk-in{walkInCount === 1 ? '' : 's'}
            </button>
          </div>
        </div>

        {pipelineView === 'chart' ? (
          <div style={{ padding: '10px 14px 12px' }}>
            <CockpitChart
              option={pipelineChartOption}
              height={186}
              empty={pipeline.total === 0}
              emptyText="No active orders in range to plot pipeline."
              style={{ border: 'none', padding: 0, boxShadow: 'none', background: 'transparent' }}
              onChartClick={(params) => {
                const hit = pipelineStages.find((s) => {
                  const lbl = s.label === 'Out for Delivery' ? 'Out for Deliv.' : s.label;
                  return lbl === params?.name || s.label === params?.name;
                });
                hit?.action?.();
              }}
            />
          </div>
        ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isWidePipeline
              ? 'repeat(6, minmax(0, 1fr))'
              : isMediumPipeline
                ? 'repeat(3, minmax(0, 1fr))'
                : 'repeat(2, minmax(0, 1fr))',
          }}
        >
          {pipelineStages.map((stage, idx) => {
            const cols = isWidePipeline ? 6 : isMediumPipeline ? 3 : 2;
            const hasRightBorder = (idx + 1) % cols !== 0;
            const hasBottomBorder = idx < pipelineStages.length - cols;

            return (
              <button
                key={stage.id}
                type="button"
                onClick={stage.action}
                style={{
                  position: 'relative',
                  textAlign: 'left',
                  padding: '12px 14px',
                  border: 'none',
                  borderRight: hasRightBorder ? '1px solid var(--ck-border)' : 'none',
                  borderBottom: hasBottomBorder ? '1px solid var(--ck-border)' : 'none',
                  background: 'transparent',
                  color: 'var(--ck-text)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  minWidth: 0,
                  fontFamily: 'var(--ck-font)',
                  transition: 'background 130ms var(--ck-ease)',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--ck-surface-2)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span className={`ck-dot ${stage.dotClass}`} />
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.045em',
                      color: 'var(--ck-text-dim)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {stage.label}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 }}>
                  <span className="tabular" style={{ fontSize: 23, fontWeight: 700, lineHeight: 1.05, color: 'var(--ck-text)' }}>
                    <RollingNumber value={stage.count} />
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--ck-accent-2)' }}>
                    Open →
                  </span>
                </div>
              </button>
            );
          })}
        </div>
        )}
      </section>

      {/* 2. Primary 4 KPI Cards (Refined Hairline Bento + Quiet Status Dots) */}
      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 165px), 1fr))',
          gap: 10,
        }}
      >
        <KpiCard
          icon={Truck}
          label="Pickups Completed"
          value={t.pickedUp}
          dotTone={t.awaiting > 0 ? 'amber' : 'blue'}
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
          dotTone={t.mismatched > 0 ? 'rose' : t.awaiting > 0 ? 'amber' : 'ok'}
          sub={
            t.mismatched > 0
              ? `${t.mismatched} bag mismatch${t.mismatched === 1 ? '' : 'es'}${bagText}`
              : t.awaiting > 0
                ? `${t.awaiting} still pending`
                : 'Zero bag discrepancies'
          }
          subTone={t.mismatched > 0 ? 'danger' : t.awaiting > 0 ? 'warn' : 'ok'}
          formula="count(picked-up orders with storeReceipt.bags recorded)"
          source="managerVerifications.storeReceipt"
          note="Bag mismatches flag orders where store receipt bag count differs from rider picked bags."
          onClick={() => onGo('b2c', null, t.mismatched > 0 ? 'bagdiff' : t.awaiting > 0 ? 'awaiting' : 'all')}
        />
        <KpiCard
          icon={Users}
          label="Deliveries Completed"
          value={t.delivered}
          dotTone="blue"
          sub={
            t.walkInsDelivered > 0
              ? `Plus ${t.walkInsDelivered} walk-in${t.walkInsDelivered === 1 ? '' : 's'} collected`
              : walkInCount > 0
                ? `Plus ${walkInCount} store walk-in${walkInCount === 1 ? '' : 's'}`
                : 'Completed in range'
          }
          subTone="neutral"
          formula="count(rider orders where isDelivered && actualDeliveredDay in range)"
          source="cartdetails via receiptTotals()"
          note="Matches Delivered pipeline stage 1-to-1; walk-in pickups are tracked in their own Walk-Ins tab."
          onClick={() => onGo('b2c', null, 'delivered')}
        />
        <KpiCard
          icon={IndianRupee}
          label="UPI & Payments"
          value={t.collected}
          prefix="₹"
          formatINR
          dotTone={t.due > 0 ? 'amber' : 'ok'}
          sub={[
            t.nonRevenueCollected > 0
              ? `Rev ₹${b2cOrderRevenue.toLocaleString('en-IN')} (₹${(t.revenueCollected ?? 0).toLocaleString('en-IN')} paid · ₹${(t.revenueDue ?? t.due).toLocaleString('en-IN')} due)`
              : `Rev ₹${b2cOrderRevenue.toLocaleString('en-IN')}`,
            t.nonRevenueCollected <= 0 && (t.due > 0 ? `UPI due ₹${t.due.toLocaleString('en-IN')}` : 'Zero unpaid ready/delivered'),
            t.nonRevenueCollected > 0 && `+₹${t.nonRevenueCollected.toLocaleString('en-IN')} prepaid/prior`,
          ].filter(Boolean).join(' · ')}
          subTone={t.due > 0 ? 'warn' : 'ok'}
          formula="Collected = paid UPI orders · Revenue & Due = Ready, Out for Delivery & Delivered orders in selected range"
          source="orders.js · isRevenueEligibleOrder() / getCollectedPaymentRows()"
          note="Pending, unweighed, cancelled, and out-of-range orders are excluded from Revenue, Collected, and Due."
          onClick={() => onGo('collected')}
        />
      </section>

      {/* 3. Needs Attention Now */}
      {showAlertBar && (
        <section
          className="ck-bento"
          style={{
            borderRadius: 12,
            overflow: 'hidden',
            background: 'var(--ck-surface)',
            border: '1px solid var(--ck-border-strong)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              padding: '10px 15px',
              borderBottom: '1px solid var(--ck-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} style={{ color: delayCounts.opsTotal > 0 ? 'var(--ck-danger)' : 'var(--ck-warn)', flexShrink: 0 }} />
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)' }}>
                Needs attention now
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {activePriorityCount > 0 && (
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 8, borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)' }}
                  onClick={() => onGo('orders_priority')}
                >
                  <Zap size={12} /> {activePriorityCount} Priority
                </button>
              )}
              {t.mismatched > 0 && (
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ padding: '5px 10px', fontSize: 11.5, borderRadius: 8 }}
                  onClick={() => onGo('b2c', null, 'bagdiff')}
                >
                  Review Bags ({t.mismatched})
                </button>
              )}
              <button
                type="button"
                className="ck-btn-danger"
                style={{ padding: '5px 11px', fontSize: 11.5, borderRadius: 8, boxShadow: 'none' }}
                onClick={() => onGo('delays_issues')}
              >
                Open Delays &amp; Issues <ArrowRight size={12.5} />
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {delayCounts.opsTotal > 0 && (
              <button
                type="button"
                onClick={() => onGo('delays_issues')}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '9px 15px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', color: 'var(--ck-text)', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--ck-font)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <StatusPill tone="danger" size="xs" label="Ops delayed" />
                  <span className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>{delayCounts.opsTotal} active</span>
                  <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>
                    Pickup {delayCounts.pickup} · Processing {delayCounts.processing} · Delivery {delayCounts.delivery}
                  </span>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>Open →</span>
              </button>
            )}
            {delayCounts.stuck > 0 && (
              <button
                type="button"
                onClick={() => onGo('delays_issues', null, 'stuck')}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '9px 15px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', color: 'var(--ck-text)', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--ck-font)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <StatusPill tone="danger" size="xs" label="Stuck >3d" />
                  <span className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>{delayCounts.stuck} order{delayCounts.stuck === 1 ? '' : 's'}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Needs immediate escalation or close</span>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>Review →</span>
              </button>
            )}
            {delayCounts.customer > 0 && (
              <button
                type="button"
                onClick={() => onGo('delays_issues', null, 'customer_delayed')}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '9px 15px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', color: 'var(--ck-text)', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--ck-font)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <StatusPill tone="amber" size="xs" label="Customer delayed" />
                  <span className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>{delayCounts.customer} order{delayCounts.customer === 1 ? '' : 's'}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Waiting on customer, excluded from ops delays</span>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>Open →</span>
              </button>
            )}
            {unassignedCount > 0 && (
              <button
                type="button"
                onClick={() => onGo('dispatch', null, 'unassigned')}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '9px 15px', border: 'none', borderBottom: t.mismatched > 0 ? '1px solid var(--ck-border)' : 'none', background: 'transparent', color: 'var(--ck-text)', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--ck-font)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <StatusPill tone="amber" size="xs" label="Unassigned" />
                  <span className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>{unassignedCount} order{unassignedCount === 1 ? '' : 's'}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>Active leg with no rider assigned</span>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>Assign →</span>
              </button>
            )}
            {t.mismatched > 0 && (
              <button
                type="button"
                onClick={() => onGo('b2c', null, 'bagdiff')}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '9px 15px', border: 'none', background: 'transparent', color: 'var(--ck-text)', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--ck-font)' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                  <StatusPill tone="danger" size="xs" label="Bag mismatch" />
                  <span className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>{t.mismatched} order{t.mismatched === 1 ? '' : 's'}{bagText}</span>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-accent-2)' }}>Review →</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* 4. 2-Column Operations Deck */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isDesktopDeck ? 'minmax(0, 1.38fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
          gap: 12,
          alignItems: 'start',
        }}
      >
        {/* Left Column: Channel & Throughput Visual Card + Unified Table */}
        <section className="ck-bento" style={{ padding: '15px 16px', borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
                Channel &amp; Throughput
              </h2>
              <MetricFormulaEye
                title="Channel Breakdown"
                formula="Combined = B2C Retail + B2B Batches + Subscriptions + Andes Pass"
                source="b2cTotals, b2bTotals, subscriptions, andesPass"
                note="Monthly laundry plans (Subscriptions) and perks passes (Andes Pass) are tracked separately by their exact purchase date."
              />
            </div>

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 2,
                borderRadius: 8,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
              }}
              role="group"
              aria-label="Chart metric toggle"
            >
              {[
                { id: 'revenue', label: 'Revenue (₹)' },
                { id: 'kg', label: 'Weight (kg)' },
              ].map((m) => {
                const active = chartMetric === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setChartMetric(m.id)}
                    style={{
                      padding: '4px 10px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      borderRadius: 6,
                      border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                      background: active ? 'var(--ck-surface)' : 'transparent',
                      color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                      cursor: 'pointer',
                      fontFamily: 'var(--ck-font)',
                      boxShadow: active ? 'var(--ck-sheen)' : 'none',
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <ChannelThroughputChart
            metric={chartMetric}
            b2cVal={chartMetric === 'revenue' ? b2cOrderRevenue : b2cRetailKg}
            b2bVal={chartMetric === 'revenue' ? b2bRevenue : b2bKg}
            subVal={subRevenue}
            passVal={passRevenue}
            theme={theme}
            onBarClick={(target) => onGo(target)}
          />

          <div className="ck-table-wrap" style={{ boxShadow: 'none', borderRadius: 10 }}>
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
                      <Users size={13.5} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>B2C Retail Orders</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Ready, out for delivery &amp; delivered</div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 500 }}>{fmtKg(b2cRetailKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{b2cRetailClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                    ₹{b2cOrderRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
                <tr onClick={() => onGo('b2b')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Building2 size={13.5} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>B2B Batches</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>Hostels &amp; commercial</div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 500 }}>{fmtKg(b2bKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{b2bClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                    ₹{b2bRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
                <tr onClick={() => onGo('subscribers')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IndianRupee size={13.5} style={{ color: 'var(--ck-violet)', flexShrink: 0 }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>Subscriptions</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                          {subscriptions.loaded
                            ? `${subscriptions.count} plan${subscriptions.count === 1 ? '' : 's'} started · ${subOrderCount} order${subOrderCount === 1 ? '' : 's'}`
                            : 'Loading…'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 500 }}>{fmtKg(subKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{subClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                    {subscriptions.loaded ? `₹${subRevenue.toLocaleString('en-IN')}` : '…'}
                  </td>
                </tr>
                <tr onClick={() => onGo('subscribers_pass')} style={{ cursor: 'pointer' }}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <IndianRupee size={13.5} style={{ color: '#38bdf8', flexShrink: 0 }} />
                      <div>
                        <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>Andes Pass</div>
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                          {andesPass.loaded
                            ? `${andesPass.count} pass${andesPass.count === 1 ? '' : 'es'} started · ${passOrderCount} order${passOrderCount === 1 ? '' : 's'}`
                            : 'Loading…'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 500 }}>{fmtKg(passKg)}</td>
                  <td className="tabular" style={{ textAlign: 'right' }}>{passClothes.toLocaleString('en-IN')}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>
                    {andesPass.loaded ? `₹${passRevenue.toLocaleString('en-IN')}` : '…'}
                  </td>
                </tr>
                <tr style={{ background: 'var(--ck-surface-2)' }}>
                  <td style={{ fontWeight: 700, color: 'var(--ck-text)' }}>Combined Total</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-text)' }}>
                    {fmtKg(overallKg)}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--ck-text)' }}>
                    {overallClothes.toLocaleString('en-IN')}
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, fontSize: 13.5, color: 'var(--ck-accent-2)' }}>
                    ₹{overallRevenue.toLocaleString('en-IN')}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Right Column: Live Floor & Fleet Telemetry */}
        <section className="ck-bento" style={{ padding: '15px 16px', borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Grid3X3 size={14.5} style={{ color: 'var(--ck-text-muted)' }} />
              <h2 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
                Live Floor &amp; Fleet Telemetry
              </h2>
            </div>
            <StatusPill tone={pulse.loaded ? 'ok' : 'blue'} size="xs" label={pulse.loaded ? 'LIVE' : 'SYNCING'} />
          </div>

          {/* Rack Occupancy Gauge + Bag Circulation Donut (skeleton while loading, zero fake zeros) */}
          {!pulse.loaded ? (
            <CockpitSkeleton variant="cards" count={2} />
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                <CockpitChart
                  title="Racks A–J"
                  explainer={{
                    title: 'Rack Occupancy %',
                    formula: 'occupiedSlots / totalActiveSlots * 100',
                    algorithm: 'Excludes crates CR1/CR2 and excluded slots so free bags never inflate shelf usage.',
                  }}
                  option={rackGaugeOption}
                  height={144}
                  style={{ padding: '10px 10px 6px', background: 'var(--ck-surface-2)' }}
                />
                <CockpitChart
                  title="Bag Mix"
                  explainer={{
                    title: 'Bag Circulation Rule',
                    formula: 'In circulation = linked active order && status not free/returned/retired',
                    algorithm: 'Splits active rack bags, unassigned crate bags, free bags, and flagged conflicts.',
                  }}
                  option={bagDonutOption}
                  height={144}
                  empty={!bagDonutOption}
                  emptyText="No bags"
                  style={{ padding: '10px 10px 6px', background: 'var(--ck-surface-2)' }}
                />
              </div>

              {/* Rack Occupancy Bar */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 6 }}>
                  <span style={{ color: 'var(--ck-text-dim)', fontWeight: 500 }}>Racks A–J Occupancy</span>
                  <span className="tabular" style={{ color: 'var(--ck-text)', fontWeight: 600 }}>
                    {pulse.occupiedSlots}/{pulse.totalSlots || '—'} slots ({rackPct}%)
                  </span>
                </div>
                <div
                  style={{
                    height: 6,
                    borderRadius: 999,
                    background: 'var(--ck-surface-2)',
                    overflow: 'hidden',
                  }}
                >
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

              {/* Bag Circulation Indicators */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.055em', color: 'var(--ck-text-muted)' }}>
                  Bag Circulation
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, color: 'var(--ck-text-dim)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className="ck-dot ck-dot-blue" /> Racks: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{pulse.totalRackBags ?? pulse.rackBags}</strong>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className="ck-dot ck-dot-violet" /> Crates: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{pulse.crateBags ?? 0}</strong>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className="ck-dot ck-dot-neutral" /> Free: <strong className="tabular" style={{ color: 'var(--ck-text)' }}>{pulse.totalFreeBags ?? pulse.freeBags}</strong>
                  </span>
                  {pulse.conflictBags > 0 && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--ck-danger)' }}>
                      <span className="ck-dot ck-dot-rose" /> Conflicts: <strong className="tabular">{pulse.conflictBags}</strong>
                    </span>
                  )}
                </div>
              </div>
            </>
          )}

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
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Workers on Floor</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                {pulse.loaded ? <RollingNumber value={pulse.workersActive} /> : '…'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 1 }}>
                {pulse.loaded ? `of ${pulse.workersTotal} active staff` : 'Loading staff…'}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Riders on Duty</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                {pulse.loaded ? <RollingNumber value={pulse.ridersOnDuty} /> : '…'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 1 }}>
                {pulse.loaded ? `of ${pulse.ridersTotal} fleet riders` : 'Loading fleet…'}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Footwear &amp; Bags 48h SLA</div>
              <div
                className="tabular"
                style={{
                  fontSize: 19,
                  fontWeight: 700,
                  color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-text)',
                  marginTop: 2,
                }}
              >
                {footwearInRows.loading ? '…' : <RollingNumber value={footwearInRows.count} suffix=" active" />}
              </div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: footwearInRows.overdue > 0 ? 600 : 500,
                  color: footwearInRows.overdue > 0 ? 'var(--ck-danger)' : 'var(--ck-ok)',
                  marginTop: 1,
                }}
              >
                {footwearInRows.overdue > 0 ? `${footwearInRows.overdue} past 48h SLA` : 'Within 2-day SLA'}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onGo('walkins')}
              style={{
                textAlign: 'left',
                border: 'none',
                background: 'transparent',
                padding: 0,
                cursor: 'pointer',
                fontFamily: 'var(--ck-font)',
              }}
              title="Open Walk-In Orders tab"
            >
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', fontWeight: 500 }}>Store Walk-Ins</div>
              <div className="tabular" style={{ fontSize: 19, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
                <RollingNumber value={walkInCount} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-accent-2)', marginTop: 1 }}>
                View Walk-Ins →
              </div>
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, paddingTop: 10, borderTop: '1px solid var(--ck-border)', flexWrap: 'wrap' }}>
            <button type="button" className="ck-btn-secondary" style={{ flex: 1, borderRadius: 8, padding: '7px 12px' }} onClick={() => onGo('floor')}>
              <Footprints size={13.5} /> Open Floor Map
            </button>
            <button type="button" className="ck-btn-ghost" style={{ borderRadius: 8, padding: '7px 12px' }} onClick={() => onGo('team_live')}>
              <Radio size={13.5} /> Live Team
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
