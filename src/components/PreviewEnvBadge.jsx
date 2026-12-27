import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, X } from 'lucide-react';
import { applyPreviewHeadMeta, isPortalPreviewHost } from '../lib/portalEnv';

const CURRENT_BUILD_ID = typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';

export default function PreviewEnvBadge() {
  const isPreview = isPortalPreviewHost();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (isPreview) {
      applyPreviewHeadMeta('Andes Manager');
    }
  }, [isPreview]);

  if (!isPreview || dismissed) return null;

  const host = typeof window !== 'undefined' ? window.location.hostname : '';

  return (
    <div className="preview-env-badge" aria-live="polite">
      {open && (
        <div
          className="preview-env-card"
          role="dialog"
          aria-label="Preview environment details"
        >
          <div className="preview-env-card-head">
            <div className="preview-env-card-title">
              <AlertTriangle size={13} style={{ flexShrink: 0 }} />
              <span>Preview Environment</span>
            </div>
            <button
              type="button"
              className="preview-env-icon-btn"
              onClick={() => setOpen(false)}
              aria-label="Collapse preview details"
            >
              <ChevronDown size={14} />
            </button>
          </div>
          <p className="preview-env-card-desc">
            Preview branch. Changes write to the live Andes database.
          </p>
          <div className="preview-env-meta">
            <div className="preview-env-meta-row">
              <span className="preview-env-meta-key">Host</span>
              <span className="preview-env-meta-val" title={host}>
                {host || 'unknown'}
              </span>
            </div>
            <div className="preview-env-meta-row">
              <span className="preview-env-meta-key">Build</span>
              <span className="preview-env-meta-val preview-env-build">{CURRENT_BUILD_ID}</span>
            </div>
          </div>
          <div className="preview-env-card-actions">
            <button
              type="button"
              className="preview-env-hide-btn"
              onClick={() => setDismissed(true)}
              aria-label="Hide preview badge for this session"
            >
              <X size={12} />
              <span>Hide</span>
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        className="preview-env-pill"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Preview environment indicator, click for details"
      >
        <span className="preview-env-dot" aria-hidden="true" />
        <span>PREVIEW</span>
        <span className="preview-env-sep" aria-hidden="true">·</span>
        <span className="preview-env-db">Live DB</span>
      </button>
    </div>
  );
}
