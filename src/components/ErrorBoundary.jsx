import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadError, triggerSafeReload } from '../lib/lazyWithRetry';
import { classifyError } from '../lib/errorGuidance';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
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
    this.setState({ hasError: false, error: null });
    if (typeof this.props.onReset === 'function') {
      try { this.props.onReset(); } catch { /* ignore */ }
    }
  };

  render() {
    if (this.state.hasError) {
      const chunkErr = isChunkLoadError(this.state.error);
      const label = this.props.fallbackLabel || 'This view';
      const hasOnReset = typeof this.props.onReset === 'function';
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
            {!chunkErr && (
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
                ANDES-UI-500
              </span>
            )}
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
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
