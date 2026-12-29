import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts';
import MetricFormulaEye from './MetricFormulaEye';

function readTheme() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function mergeAxis(axis, palette) {
  if (!axis) return axis;
  const apply = (ax) => {
    if (!ax || typeof ax !== 'object') return ax;
    return {
      ...ax,
      axisLine: {
        ...(ax.axisLine || {}),
        lineStyle: { color: palette.border, ...(ax.axisLine?.lineStyle || {}) },
      },
      axisTick: { show: false, ...(ax.axisTick || {}) },
      axisLabel: {
        color: palette.muted,
        fontFamily: 'Inter, "Plus Jakarta Sans", system-ui, sans-serif',
        fontSize: 10.5,
        ...(ax.axisLabel || {}),
      },
      splitLine: {
        ...(ax.splitLine || {}),
        lineStyle: { color: palette.gridLine, type: 'dashed', ...(ax.splitLine?.lineStyle || {}) },
      },
    };
  };
  return Array.isArray(axis) ? axis.map(apply) : apply(axis);
}

/**
 * Theme-aware reusable ECharts surface for Andes Manager Cockpit.
 */
export default function CockpitChart({
  title,
  subtitle,
  option,
  height = 220,
  empty = false,
  emptyText = 'No data available.',
  explainer = null,
  actions = null,
  onChartClick = null,
  style = {},
}) {
  const hostRef = useRef(null);
  const chartRef = useRef(null);
  const onClickRef = useRef(onChartClick);
  onClickRef.current = onChartClick;
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => setTheme(readTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  const themedOption = useMemo(() => {
    if (!option || typeof option !== 'object') return null;
    const isLight = theme === 'light';
    const palette = isLight
      ? {
          text: '#111318',
          muted: '#525866',
          border: 'rgba(17,19,24,0.10)',
          gridLine: 'rgba(17,19,24,0.06)',
          tooltipBg: '#ffffff',
          tooltipBorder: 'rgba(17,19,24,0.14)',
        }
      : {
          text: '#e3e6ed',
          muted: '#9399a6',
          border: 'rgba(255,255,255,0.09)',
          gridLine: 'rgba(255,255,255,0.06)',
          tooltipBg: '#181a20',
          tooltipBorder: 'rgba(255,255,255,0.14)',
        };
    const out = {
      ...option,
      backgroundColor: 'transparent',
      textStyle: {
        fontFamily: 'Inter, "Plus Jakarta Sans", system-ui, sans-serif',
        ...(option.textStyle || {}),
        color: option.textStyle?.color || palette.text,
      },
      tooltip: {
        ...(option.tooltip || {}),
        backgroundColor: option.tooltip?.backgroundColor || palette.tooltipBg,
        borderColor: option.tooltip?.borderColor || palette.tooltipBorder,
        borderWidth: option.tooltip?.borderWidth ?? 1,
        textStyle: {
          fontSize: 12,
          ...(option.tooltip?.textStyle || {}),
          color: option.tooltip?.textStyle?.color || palette.text,
        },
      },
      legend: option.legend
        ? {
            ...(option.legend || {}),
            textStyle: {
              fontSize: 11,
              ...(option.legend?.textStyle || {}),
              color: option.legend?.textStyle?.color || palette.muted,
            },
          }
        : undefined,
      grid: option.grid || (option.xAxis || option.yAxis ? { left: 10, right: 16, top: 18, bottom: 26, containLabel: true } : undefined),
    };
    if (option.xAxis) out.xAxis = mergeAxis(option.xAxis, palette);
    if (option.yAxis) out.yAxis = mergeAxis(option.yAxis, palette);
    return out;
  }, [option, theme]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || empty || !themedOption) {
      if (chartRef.current && !chartRef.current.isDisposed()) {
        chartRef.current.dispose();
        chartRef.current = null;
      }
      return undefined;
    }
    let chart = chartRef.current;
    if (!chart || chart.isDisposed() || (typeof chart.getDom === 'function' && chart.getDom() !== el)) {
      if (chart && !chart.isDisposed()) chart.dispose();
      chart = echarts.init(el, undefined, { renderer: 'canvas' });
      chartRef.current = chart;
    }
    chart.setOption(themedOption, { notMerge: true });
    if (typeof chart.off === 'function') chart.off('click');
    if (typeof chart.on === 'function') chart.on('click', (params) => onClickRef.current?.(params));
    return undefined;
  }, [themedOption, empty]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || empty || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      try { if (chartRef.current && !chartRef.current.isDisposed()) chartRef.current.resize(); } catch { /* ignore */ }
    });
    ro.observe(el);
    return () => { ro.disconnect(); };
  }, [empty]);

  useEffect(() => () => {
    if (chartRef.current && !chartRef.current.isDisposed()) {
      chartRef.current.dispose();
      chartRef.current = null;
    }
  }, []);

  return (
    <div
      className="ck-bento"
      style={{
        padding: '13px 15px',
        borderRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
        ...style,
      }}
    >
      {(title || subtitle || explainer || actions) && (
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {title && (
                <h3 style={{ margin: 0, fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', letterSpacing: '-0.01em' }}>
                  {title}
                </h3>
              )}
              {explainer && <MetricFormulaEye {...explainer} />}
            </div>
            {subtitle && (
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                {subtitle}
              </div>
            )}
          </div>
          {actions && <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>{actions}</div>}
        </div>
      )}
      {empty || !themedOption ? (
        <div
          style={{
            height,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 10,
            border: '1px dashed var(--ck-border-strong)',
            color: 'var(--ck-text-muted)',
            fontSize: 12,
            textAlign: 'center',
            padding: 12,
          }}
        >
          {emptyText}
        </div>
      ) : (
        <div ref={hostRef} style={{ width: '100%', height, minWidth: 0 }} aria-label={title || 'Chart'} />
      )}
    </div>
  );
}
