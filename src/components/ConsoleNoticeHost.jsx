import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  X,
} from 'lucide-react';
import { useConsoleNotice, useConsoleNoticeList } from '../context/ConsoleNoticeContext';

const SEVERITY_META = {
  error: {
    Icon: AlertCircle,
    iconColor: '#fb7185',
    codeBg: 'rgba(244, 63, 94, 0.14)',
    codeColor: '#fb7185',
    border: 'rgba(244, 63, 94, 0.35)',
  },
  warn: {
    Icon: AlertTriangle,
    iconColor: '#fbbf24',
    codeBg: 'rgba(245, 158, 11, 0.14)',
    codeColor: '#fbbf24',
    border: 'rgba(245, 158, 11, 0.35)',
  },
  success: {
    Icon: CheckCircle2,
    iconColor: '#34d399',
    codeBg: 'rgba(16, 185, 129, 0.14)',
    codeColor: '#34d399',
    border: 'rgba(16, 185, 129, 0.32)',
  },
  info: {
    Icon: Info,
    iconColor: '#38a4f8',
    codeBg: 'rgba(19, 144, 241, 0.14)',
    codeColor: '#38a4f8',
    border: 'rgba(19, 144, 241, 0.34)',
  },
};

function NoticeCard({ notice, onDismiss }) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const meta = SEVERITY_META[notice.severity] || SEVERITY_META.info;
  const Icon = meta.Icon;
  const hasDevDetails = Boolean(
    notice.diagnosticsJson
    || notice.rawCode
    || notice.rawMessage
    || notice.stack
    || notice.action,
  );

  const handleCopy = async () => {
    const text =
      notice.diagnosticsJson
      || JSON.stringify(
        {
          code: notice.code,
          title: notice.title,
          message: notice.message,
          rawCode: notice.rawCode,
          rawMessage: notice.rawMessage,
          route: notice.route,
          action: notice.action,
          actorRole: notice.actorRole,
          timestamp: notice.timestamp,
          stack: notice.stack,
        },
        null,
        2,
      );
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  return (
    <div
      role={notice.severity === 'error' ? 'alert' : 'status'}
      style={{
        pointerEvents: 'auto',
        width: '100%',
        borderRadius: 16,
        border: `1px solid ${meta.border}`,
        background: 'var(--ck-surface)',
        color: 'var(--ck-text)',
        boxShadow: 'var(--ck-shadow-lg)',
        fontFamily: 'var(--ck-font)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '13px 14px' }}>
        <span style={{ marginTop: 2, flexShrink: 0, color: meta.iconColor }}>
          <Icon size={16} />
        </span>

        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.35, color: 'var(--ck-text)' }}>
              {notice.title}
            </span>
            {notice.code && (
              <span
                style={{
                  borderRadius: 5,
                  padding: '2px 6px',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                  background: meta.codeBg,
                  color: meta.codeColor,
                }}
              >
                {notice.code}
              </span>
            )}
          </div>

          {notice.message && (
            <p style={{ margin: '4px 0 0', fontSize: 12, lineHeight: 1.45, color: 'var(--ck-text-dim)' }}>
              {notice.message}
            </p>
          )}

          {notice.hint && (
            <p style={{ margin: '4px 0 0', fontSize: 11, lineHeight: 1.4, color: 'var(--ck-text-muted)' }}>
              {notice.hint}
            </p>
          )}

          {(notice.cta || hasDevDetails) && (
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {notice.cta && typeof notice.cta.onClick === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    notice.cta.onClick();
                    onDismiss(notice.id);
                  }}
                  style={{
                    height: 28,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: 'none',
                    background: '#1390f1',
                    color: '#ffffff',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {notice.cta.label}
                </button>
              )}

              {hasDevDetails && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    height: 28,
                    padding: '0 9px',
                    borderRadius: 8,
                    border: '1px solid var(--ck-border-strong)',
                    background: 'var(--ck-surface-2)',
                    color: 'var(--ck-text-dim)',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  Developer details
                </button>
              )}
            </div>
          )}

          {expanded && hasDevDetails && (
            <div
              style={{
                marginTop: 10,
                borderRadius: 11,
                border: '1px solid var(--ck-border)',
                background: 'var(--ck-canvas)',
                padding: 10,
                fontSize: 10.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span
                  style={{
                    fontFamily: 'ui-monospace, monospace',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--ck-text-muted)',
                  }}
                >
                  Diagnostics
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    borderRadius: 6,
                    border: '1px solid var(--ck-border-strong)',
                    background: 'var(--ck-surface-2)',
                    color: 'var(--ck-text)',
                    padding: '3px 8px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                  {copied ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <dl
                style={{
                  margin: 0,
                  display: 'grid',
                  gridTemplateColumns: '64px 1fr',
                  gap: '4px 8px',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10,
                }}
              >
                <dt style={{ color: 'var(--ck-text-muted)' }}>Code</dt>
                <dd style={{ margin: 0, wordBreak: 'break-all', color: 'var(--ck-text)' }}>
                  {notice.code || '-'}{notice.rawCode ? ` (${notice.rawCode})` : ''}
                </dd>
                <dt style={{ color: 'var(--ck-text-muted)' }}>Route</dt>
                <dd style={{ margin: 0, wordBreak: 'break-all', color: 'var(--ck-text-dim)' }}>{notice.route || '-'}</dd>
                <dt style={{ color: 'var(--ck-text-muted)' }}>Action</dt>
                <dd style={{ margin: 0, wordBreak: 'break-all', color: 'var(--ck-text-dim)' }}>{notice.action || '-'}</dd>
                <dt style={{ color: 'var(--ck-text-muted)' }}>Actor</dt>
                <dd style={{ margin: 0, wordBreak: 'break-all', color: 'var(--ck-text-dim)' }}>
                  {notice.actorRole || 'unknown'}{notice.actorEmail ? ` · ${notice.actorEmail}` : ''}
                </dd>
                <dt style={{ color: 'var(--ck-text-muted)' }}>Time</dt>
                <dd style={{ margin: 0, wordBreak: 'break-all', color: 'var(--ck-text-dim)' }}>{notice.timestamp}</dd>
                {notice.rawMessage && (
                  <>
                    <dt style={{ color: 'var(--ck-text-muted)' }}>Raw</dt>
                    <dd style={{ margin: 0, wordBreak: 'break-word', color: 'var(--ck-text)' }}>{notice.rawMessage}</dd>
                  </>
                )}
              </dl>
              {notice.stack && (
                <pre
                  style={{
                    margin: '8px 0 0',
                    maxHeight: 110,
                    overflow: 'auto',
                    borderRadius: 8,
                    border: '1px solid var(--ck-border)',
                    background: 'var(--ck-surface)',
                    padding: 8,
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 9.5,
                    lineHeight: 1.45,
                    color: 'var(--ck-text-muted)',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {notice.stack}
                </pre>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onDismiss(notice.id)}
          aria-label="Dismiss notification"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 24,
            height: 24,
            flexShrink: 0,
            border: 'none',
            borderRadius: 6,
            background: 'transparent',
            color: 'var(--ck-text-muted)',
            cursor: 'pointer',
          }}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

export default function ConsoleNoticeHost() {
  const notices = useConsoleNoticeList();
  const { dismiss } = useConsoleNotice();
  if (!notices.length) return null;

  return (
    <div
      aria-live="polite"
      style={{
        pointerEvents: 'none',
        position: 'fixed',
        right: 16,
        top: 'calc(62px + env(safe-area-inset-top, 0px))',
        maxHeight: 'calc(100dvh - 150px)',
        overflowY: 'auto',
        zIndex: 11000,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        width: 'min(calc(100vw - 24px), 392px)',
      }}
    >
      {notices.map((notice) => (
        <NoticeCard key={notice.id} notice={notice} onDismiss={dismiss} />
      ))}
    </div>
  );
}
