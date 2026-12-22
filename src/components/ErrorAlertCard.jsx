import React, { useState } from 'react';
import { AlertTriangle, RefreshCw, X, ChevronDown, ChevronUp } from 'lucide-react';
import { classifyError } from '../lib/errorGuidance';

export default function ErrorAlertCard({ error, context = '', onRetry, onDismiss, compact = false }) {
  const [showTech, setShowTech] = useState(false);
  if (!error) return null;
  const info = classifyError(error, context);

  return (
    <div
      role="alert"
      style={{
        background: '#fef2f2',
        border: '1px solid #fecaca',
        borderRadius: compact ? 12 : 16,
        padding: compact ? '12px 14px' : '16px 18px',
        color: '#7f1d1d',
        margin: compact ? '8px 0' : '12px 0',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2, color: '#b91c1c' }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: '#991b1b' }}>{info.title}</div>
          <div style={{ fontSize: 13, color: '#7f1d1d', marginTop: 3, lineHeight: 1.4 }}>{info.explanation}</div>
          {info.suggestions?.length > 0 && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12.5, color: '#991b1b', lineHeight: 1.5 }}>
              {info.suggestions.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}>
            {onRetry && (
              <button
                type="button"
                className="btn-ghost"
                onClick={onRetry}
                style={{
                  background: '#b91c1c',
                  color: '#fff',
                  borderColor: '#b91c1c',
                  fontSize: 12,
                  padding: '6px 12px',
                  borderRadius: 8,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <RefreshCw size={13} /> Retry
              </button>
            )}
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setShowTech((v) => !v)}
              style={{ fontSize: 11.5, color: '#991b1b', padding: '5px 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              Technical details {showTech ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
          {showTech && (
            <pre
              style={{
                marginTop: 8,
                padding: '8px 10px',
                background: '#fff',
                border: '1px solid #fecaca',
                borderRadius: 8,
                fontSize: 11,
                color: '#475569',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {info.raw}
            </pre>
          )}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#991b1b',
              cursor: 'pointer',
              padding: 4,
            }}
          >
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
