import React, { useState } from 'react';
import { HelpCircle, Info, X } from 'lucide-react';

const STORAGE_KEY = 'andes_mgr_tracking_legend_dismissed_v1';

const LEGEND_ITEMS = [
  {
    badge: 'IN TRANSIT · 2m',
    bg: '#1d4ed8',
    fg: '#ffffff',
    desc: 'Auto-ON when a rider starts a pickup or delivery leg (Pickup Partner On The Way, Delivery Partner On The Way, Out For Delivery). Pings GPS every 2 min. Auto-OFF back to On Duty once no stop is en route.',
  },
  {
    badge: 'ON DUTY · LIVE',
    bg: '#dbeafe',
    fg: '#1e3a8a',
    desc: 'Rider is On Duty and sent a GPS ping inside the last 12 min (standard 5 min cadence).',
  },
  {
    badge: 'STANDBY',
    bg: '#e2e8f0',
    fg: '#334155',
    desc: 'Rider is On Duty, but the last GPS ping is over 12 min old (app closed, background GPS off, or network dropped).',
  },
  {
    badge: 'OFFLINE',
    bg: '#f1f5f9',
    fg: '#64748b',
    desc: 'Rider is Off Duty or signed out and not broadcasting live location.',
  },
  {
    badge: 'STORE WORKER',
    bg: '#e0f2fe',
    fg: '#075985',
    desc: 'On Shift · Live uses 15 min shift GPS pings (25 min live window). Shows On Break or Checked Out as shift state changes.',
  },
];

export default function TrackingStatusLegend({ compact = false }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const toggle = (next) => {
    setDismissed(next);
    try {
      if (next) window.localStorage.setItem(STORAGE_KEY, '1');
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage failure
    }
  };

  if (dismissed) {
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <button
          type="button"
          onClick={() => toggle(false)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            borderRadius: 999,
            border: '1px solid #bfdbfe',
            background: '#eff6ff',
            color: '#1e3a8a',
            padding: '4px 10px',
            fontSize: 11,
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          <HelpCircle size={12} /> Status &amp; In Transit Guide
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        background: '#eff6ff',
        border: '1px solid #bfdbfe',
        borderRadius: 12,
        padding: compact ? '10px 12px' : '12px 14px',
        marginBottom: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#0b1329' }}>
          <Info size={14} style={{ color: '#2563eb' }} />
          <span>Tracking Status &amp; In Transit Guide</span>
        </div>
        <button
          type="button"
          onClick={() => toggle(true)}
          aria-label="Dismiss status guide"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            background: '#dbeafe',
            color: '#1e3a8a',
            border: 'none',
            borderRadius: 7,
            padding: '3px 8px',
            fontSize: 10.5,
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          <X size={11} /> Dismiss
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
        {LEGEND_ITEMS.map((item) => (
          <div
            key={item.badge}
            style={{
              background: '#ffffff',
              border: '1px solid #dbeafe',
              borderRadius: 9,
              padding: '7px 9px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <span
              style={{
                alignSelf: 'flex-start',
                background: item.bg,
                color: item.fg,
                borderRadius: 6,
                padding: '1px 7px',
                fontSize: 10,
                fontWeight: 900,
                letterSpacing: '0.02em',
              }}
            >
              {item.badge}
            </span>
            <span style={{ fontSize: 11, color: '#334155', lineHeight: 1.4 }}>{item.desc}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
