import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadError, triggerSafeReload } from '../lib/lazyWithRetry';
import { classifyError } from '../lib/errorGuidance';

/**
 * ErrorBoundary — wraps each tab so that an unhandled render error
 * shows a friendly message instead of blanking the entire screen.
 *
 * Use `key={tab}` on this component so React resets the boundary
 * (clears the error state) whenever the user switches tabs.
 */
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
  };

  render() {
    if (this.state.hasError) {
      const chunkErr = isChunkLoadError(this.state.error);
      const info = chunkErr ? null : classifyError(this.state.error, 'This view');
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '48px 24px',
            gap: 14,
            color: '#64748b',
            textAlign: 'center',
          }}
        >
          <AlertTriangle size={40} color="#dc2626" />
          <h2 style={{ margin: 0, color: '#dc2626', fontSize: 20 }}>
            {chunkErr ? 'App updated, refreshing view' : info.title}
          </h2>
          <p style={{ margin: 0, maxWidth: 460, fontSize: 14 }}>
            {chunkErr
              ? 'A newer version of the dashboard was deployed. Click Reload page if it does not refresh automatically.'
              : info.explanation}
          </p>
          {!chunkErr && info?.suggestions?.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, maxWidth: 440, textAlign: 'left', fontSize: 13, color: '#475569', lineHeight: 1.5 }}>
              {info.suggestions.map((s, idx) => <li key={idx}>{s}</li>)}
            </ul>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              onClick={this.handleReset}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 20px',
                background: '#2563eb',
                color: '#fff',
                border: 'none',
                borderRadius: 8,
                cursor: 'pointer',
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              <RefreshCw size={16} />
              {chunkErr ? 'Reload page' : 'Try again'}
            </button>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 16px',
                background: '#fff',
                color: '#334155',
                border: '1px solid #cbd5e1',
                borderRadius: 8,
                cursor: 'pointer',
                fontSize: 14,
                fontWeight: 600,
              }}
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
