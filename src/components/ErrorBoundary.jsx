import React from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronUp, Copy, RefreshCw } from 'lucide-react';
import { isChunkLoadError, triggerSafeReload } from '../lib/lazyWithRetry';
import { inferErrorCode } from '../lib/consoleErrors';
import { classifyError } from '../lib/errorGuidance';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, showDetails: false, copied: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error, showDetails: false, copied: false };
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && this.props.resetKey !== undefined && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null, showDetails: false, copied: false });
    }
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary] Tab render error:', error, info);
    if (isChunkLoadError(error)) {
      triggerSafeReload();
    }
  }

  handleReset = () => {
    if (isChunkLoadError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, error: null, showDetails: false, copied: false });
    if (typeof this.props.onReset === 'function') {
      try { this.props.onReset(); } catch { /* ignore */ }
    }
  };

  handleCopyDetails = async (code, raw) => {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            code,
            section: this.props.fallbackLabel || 'This view',
            raw,
            stack: String(this.state.error?.stack || '').slice(0, 1200) || undefined,
            timestamp: new Date().toISOString(),
          },
          null,
          2,
        ),
      );
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  render() {
    if (this.state.hasError) {
      const chunkErr = isChunkLoadError(this.state.error);
      const label = this.props.fallbackLabel || 'This view';
      const hasOnReset = typeof this.props.onReset === 'function';
      const errorCode = chunkErr ? 'ANDES-UI-CHUNK' : inferErrorCode(this.state.error);
      const info = chunkErr ? null : classifyError(this.state.error, label);
      return (
        <div
          className="ck-bento"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '44px 24px',
            gap: 14,
            color: 'var(--ck-text-dim)',
            textAlign: 'center',
            margin: '16px auto',
            maxWidth: 560,
          }}
        >
          <AlertTriangle size={34} color="#fb7185" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <h2 style={{ margin: 0, color: 'var(--ck-text)', fontSize: 18, fontWeight: 700 }}>
              {chunkErr ? 'App updated, refreshing view' : info.title}
            </h2>
            <span
              style={{
                borderRadius: 5,
                padding: '2px 7px',
                background: 'var(--ck-danger-soft)',
                color: 'var(--ck-danger)',
                fontFamily: 'ui-monospace, monospace',
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              {errorCode}
            </span>
          </div>
          <p style={{ margin: 0, maxWidth: 460, fontSize: 13.5, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
            {chunkErr
              ? 'A newer version of the dashboard was deployed. Click Reload page if it does not refresh automatically.'
              : info.explanation}
          </p>
          {!chunkErr && info?.suggestions?.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, maxWidth: 440, textAlign: 'left', fontSize: 12.5, color: 'var(--ck-text-muted)', lineHeight: 1.55 }}>
              {info.suggestions.map((s, idx) => <li key={idx}>{s}</li>)}
            </ul>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
            <button type="button" className="ck-btn-primary" onClick={this.handleReset}>
              <RefreshCw size={14} />
              {chunkErr ? 'Reload page' : (hasOnReset ? 'Close & Recover' : 'Try again')}
            </button>
            <button type="button" className="ck-btn-secondary" onClick={() => window.location.reload()}>
              Reload page
            </button>
            {!chunkErr && (
              <button
                type="button"
                className="ck-btn-ghost"
                onClick={() => this.setState((s) => ({ showDetails: !s.showDetails }))}
              >
                Technical details {this.state.showDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            )}
          </div>
          {!chunkErr && this.state.showDetails && (
            <div style={{ width: '100%', maxWidth: 480, textAlign: 'left', padding: '10px 12px', background: 'var(--ck-canvas)', border: '1px solid var(--ck-border)', borderRadius: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                <button
                  type="button"
                  onClick={() => this.handleCopyDetails(errorCode, info?.raw || String(this.state.error || ''))}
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
                  {this.state.copied ? <Check size={11} /> : <Copy size={11} />}
                  {this.state.copied ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <pre style={{ margin: 0, fontSize: 10.5, color: 'var(--ck-text-dim)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'ui-monospace, monospace' }}>
                {info?.raw || String(this.state.error || '')}
              </pre>
            </div>
          )}
        </div>
      );
    }

    return this.props.children;
  }
}
