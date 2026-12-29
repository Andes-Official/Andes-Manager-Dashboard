import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Copy, Check, RefreshCw, X } from 'lucide-react';
import { inferErrorCode } from '../lib/consoleErrors';
import { classifyError } from '../lib/errorGuidance';

export default function ErrorAlertCard({ error, context = '', code = '', onRetry, onDismiss, compact = false }) {
  const [showTech, setShowTech] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!error) return null;
  const info = classifyError(error, context);
  const errorCode = inferErrorCode(error, code);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ code: errorCode, context, raw: info.raw, timestamp: new Date().toISOString() }, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      role="alert"
      style={{
        background: 'var(--ck-danger-soft)',
        border: '1px solid var(--ck-danger-border)',
        borderRadius: compact ? 12 : 14,
        padding: compact ? '12px 14px' : '15px 17px',
        color: 'var(--ck-text)',
        margin: compact ? '8px 0' : '12px 0',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: 2, color: 'var(--ck-danger)' }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7 }}>
            <span style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--ck-text)' }}>{info.title}</span>
            <span
              style={{
                borderRadius: 5,
                padding: '1px 6px',
                background: 'rgba(244, 63, 94, 0.16)',
                color: 'var(--ck-danger)',
                fontFamily: 'ui-monospace, monospace',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              {errorCode}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', marginTop: 4, lineHeight: 1.45 }}>{info.explanation}</div>
          {info.suggestions?.length > 0 && (
            <ul style={{ margin: '7px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--ck-text-dim)', lineHeight: 1.5 }}>
              {info.suggestions.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}>
            {onRetry && (
              <button
                type="button"
                className="ck-btn-danger"
                onClick={onRetry}
                style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8 }}
              >
                <RefreshCw size={12.5} /> Retry
              </button>
            )}
            <button
              type="button"
              className="ck-btn-ghost"
              onClick={() => setShowTech((v) => !v)}
              style={{ fontSize: 11.5, padding: '5px 8px' }}
            >
              Developer details {showTech ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
          {showTech && (
            <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--ck-canvas)', border: '1px solid var(--ck-border)', borderRadius: 9 }}>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
                <button
                  type="button"
                  onClick={handleCopy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    border: '1px solid var(--ck-border-strong)',
                    borderRadius: 6,
                    background: 'var(--ck-surface)',
                    color: 'var(--ck-text)',
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '2px 7px',
                    cursor: 'pointer',
                  }}
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                  {copied ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  fontSize: 10.5,
                  color: 'var(--ck-text-dim)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'ui-monospace, monospace',
                }}
              >
                {info.raw}
              </pre>
            </div>
          )}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            style={{ background: 'transparent', border: 'none', color: 'var(--ck-text-muted)', cursor: 'pointer', padding: 4 }}
          >
            <X size={15} />
          </button>
        )}
      </div>
    </div>
  );
}
