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
      axisLine: {
        lineStyle: { color: palette.border, ...(ax.axisLine?.lineStyle || {}) },
        ...(ax.axisLine || {}),
      },
      axisTick: { show: false, ...(ax.axisTick || {}) },
      axisLabel: {
        color: palette.muted,
        fontFamily: 'var(--ck-font), Inter, system-ui, sans-serif',
        fontSize: 10.5,
        ...(ax.axisLabel || {}),
      },
      splitLine: {
        lineStyle: { color: palette.gridLine, type: 'dashed', ...(ax.splitLine?.lineStyle || {}) },
        ...(ax.splitLine || {}),
      },
      ...ax,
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
          text: '#f0f1f4',
          muted: '#9ba1ad',
          border: 'rgba(255,255,255,0.09)',
          gridLine: 'rgba(255,255,255,0.06)',
          tooltipBg: '#14161a',
          tooltipBorder: 'rgba(255,255,255,0.14)',
        };
    const out = {
      backgroundColor: 'transparent',
      textStyle: {
        color: palette.text,
        fontFamily: 'Inter, system-ui, sans-serif',
        ...(option.textStyle || {}),
      },
      tooltip: {
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        textStyle: { color: palette.text, fontSize: 12, ...(option.tooltip?.textStyle || {}) },
        ...(option.tooltip || {}),
      },
      legend: option.legend
        ? {
            textStyle: { color: palette.muted, fontSize: 11, ...(option.legend?.textStyle || {}) },
            ...(option.legend || {}),
          }
        : undefined,
      grid: option.grid || (option.xAxis || option.yAxis ? { left: 10, right: 16, top: 18, bottom: 26, containLabel: true } : undefined),
      ...option,
    };
    if (option.xAxis) out.xAxis = mergeAxis(option.xAxis, palette);
    if (option.yAxis) out.yAxis = mergeAxis(option.yAxis, palette);
    return out;
  }, [option, theme]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || empty || !themedOption) return undefined;
    let chart = chartRef.current;
    if (!chart || chart.isDisposed()) {
      chart = echarts.init(el, undefined, { renderer: 'canvas' });
      chartRef.current = chart;
    }
    chart.setOption(themedOption, { notMerge: true });
    chart.off('click');
    chart.on('click', (params) => onClickRef.current?.(params));

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          try { if (chartRef.current && !chartRef.current.isDisposed()) chartRef.current.resize(); } catch { /* ignore */ }
        })
      : null;
    ro?.observe(el);

    return () => { ro?.disconnect(); };
  }, [themedOption, empty]);

  useEffect(() => {
    if (empty && chartRef.current && !chartRef.current.isDisposed()) {
      chartRef.current.dispose();
      chartRef.current = null;
    }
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
