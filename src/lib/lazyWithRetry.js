import { lazy } from 'react';

const RELOAD_KEY = 'andes_mgr_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15000;

export function isChunkLoadError(err) {
  const msg = String(err?.message || err || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk [\w-]+ failed|Unable to preload CSS|error loading dynamically imported module/i.test(msg);
}

export function emitDeployUpdateEvent(detail = {}) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('andes:deploy-update', { detail }));
  } catch {
    // ignore
  }
}

export function triggerSafeReload() {
  if (typeof window === 'undefined') return false;
  emitDeployUpdateEvent({ reloading: true, reason: 'chunk_skew' });
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0);
    if (last && Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    window.location.reload();
    return true;
  }
}

/**
 * Wraps React.lazy so a browser holding an older index.html after a new deploy
 * retries once briefly, notifies the deploy banner, and reloads once safely
 * instead of crashing or forcing a sign-out.
 */
export function lazyWithRetry(importer) {
  return lazy(async () => {
    try {
      const mod = await importer();
      try {
        window.sessionStorage.removeItem(RELOAD_KEY);
      } catch {
        // ignore
      }
      return mod;
    } catch (firstErr) {
      if (!isChunkLoadError(firstErr)) throw firstErr;
      emitDeployUpdateEvent({ reloading: false, reason: 'retry' });
      await new Promise((resolve) => window.setTimeout(resolve, 400));
      try {
        const mod = await importer();
        return mod;
      } catch (err) {
        if (isChunkLoadError(err) && triggerSafeReload()) {
          return new Promise(() => {});
        }
        throw err;
      }
    }
  });
}
