import React from 'react';

export default function CockpitSkeleton({ variant = 'page', rows = 6 }) {
  if (variant === 'kpis') {
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 12,
        }}
        aria-busy="true"
        aria-label="Loading metrics"
      >
        {Array.from({ length: Math.min(rows, 8) }).map((_, i) => (
          <div key={i} className="ck-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="ck-skeleton" style={{ width: '48%', height: 11 }} />
            <div className="ck-skeleton" style={{ width: '64%', height: 26 }} />
            <div className="ck-skeleton" style={{ width: '78%', height: 10 }} />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'cards') {
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
          gap: 12,
        }}
        aria-busy="true"
        aria-label="Loading cards"
      >
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="ck-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <div className="ck-skeleton" style={{ width: '55%', height: 14 }} />
              <div className="ck-skeleton" style={{ width: 64, height: 18, borderRadius: 999 }} />
            </div>
            <div className="ck-skeleton" style={{ width: '82%', height: 12 }} />
            <div className="ck-skeleton" style={{ width: '40%', height: 12 }} />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div className="ck-table-wrap" aria-busy="true" aria-label="Loading table">
        <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--ck-border)', display: 'flex', gap: 16 }}>
          <div className="ck-skeleton" style={{ width: '16%', height: 11 }} />
          <div className="ck-skeleton" style={{ width: '24%', height: 11 }} />
          <div className="ck-skeleton" style={{ width: '18%', height: 11 }} />
          <div className="ck-skeleton" style={{ width: '14%', height: 11 }} />
          <div className="ck-skeleton" style={{ width: '12%', height: 11 }} />
        </div>
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            style={{
              padding: '13px 14px',
              borderBottom: i === rows - 1 ? 'none' : '1px solid var(--ck-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 16,
            }}
          >
            <div className="ck-skeleton" style={{ width: '16%', height: 13 }} />
            <div className="ck-skeleton" style={{ width: '24%', height: 13 }} />
            <div className="ck-skeleton" style={{ width: '18%', height: 13 }} />
            <div className="ck-skeleton" style={{ width: '14%', height: 18, borderRadius: 999 }} />
            <div className="ck-skeleton" style={{ width: '12%', height: 13 }} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} aria-busy="true" aria-label="Loading page">
      <CockpitSkeleton variant="kpis" rows={4} />
      <CockpitSkeleton variant="table" rows={rows} />
    </div>
  );
}
