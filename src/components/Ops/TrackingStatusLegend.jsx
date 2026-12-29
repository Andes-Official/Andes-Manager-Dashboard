import React, { useState } from 'react';
import { HelpCircle, Info, X } from 'lucide-react';

const STORAGE_KEY = 'andes_mgr_tracking_legend_dismissed_v1';

const LEGEND_ITEMS = [
  {
    badge: 'IN TRANSIT · 2m',
    pillClass: 'ck-pill-violet',
    desc: 'Auto-ON when a rider starts a pickup or delivery leg (Pickup Partner On The Way, Delivery Partner On The Way, Out For Delivery). Pings GPS every 2 min. Auto-OFF back to On Duty once no stop is en route.',
  },
  {
    badge: 'ON DUTY · LIVE',
    pillClass: 'ck-pill-blue',
    desc: 'Rider is On Duty and sent a GPS ping inside the last 12 min (standard 5 min cadence).',
  },
  {
    badge: 'STANDBY',
    pillClass: 'ck-pill-warn',
    desc: 'Rider is On Duty, but the last GPS ping is over 12 min old (app closed, background GPS off, or network dropped).',
  },
  {
    badge: 'OFFLINE',
    pillClass: 'ck-pill-neutral',
    desc: 'Rider is Off Duty or signed out and not broadcasting live location.',
  },
  {
    badge: 'STORE WORKER',
    pillClass: 'ck-pill-sky',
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
          className="ck-btn-secondary"
          style={{
            borderRadius: 999,
            borderColor: 'var(--ck-accent-border)',
            background: 'var(--ck-accent-soft)',
            color: 'var(--ck-accent-2)',
            padding: '4px 11px',
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          <HelpCircle size={12} /> Status &amp; In Transit Guide
        </button>
      </div>
    );
  }

  return (
    <div
      className="ck-bento"
      style={{
        padding: compact ? '10px 12px' : '12px 14px',
        marginBottom: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>
          <Info size={14} style={{ color: 'var(--ck-accent-2)' }} />
          <span>Tracking Status &amp; In Transit Guide</span>
        </div>
        <button
          type="button"
          onClick={() => toggle(true)}
          aria-label="Dismiss status guide"
          className="ck-btn-ghost"
          style={{
            borderRadius: 8,
            border: '1px solid var(--ck-border)',
            padding: '3px 8px',
            fontSize: 10.5,
            fontWeight: 700,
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
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
              borderRadius: 10,
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
            }}
          >
            <span
              className={`ck-pill ck-pill-xs ${item.pillClass}`}
              style={{ alignSelf: 'flex-start', letterSpacing: '0.03em' }}
            >
              {item.badge}
            </span>
            <span style={{ fontSize: 11, color: 'var(--ck-text-dim)', lineHeight: 1.42 }}>{item.desc}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
