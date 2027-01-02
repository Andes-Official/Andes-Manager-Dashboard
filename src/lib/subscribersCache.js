export const SUBS_UNIFIED_CACHE_KEY = 'andes_mgr_subs_unified_v3';
export const SUBS_UNIFIED_TTL_MS = 15 * 60 * 1000;

let memEntry = null; // { at, mode: 'light' | 'full', data: { subscribers, passHolders } }
let inflightLight = null;
let inflightFull = null;

function safeSessionStorage() {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function isValidEntry(entry) {
  return Boolean(
    entry
    && entry.data
    && Array.isArray(entry.data.subscribers)
    && Array.isArray(entry.data.passHolders)
    && (entry.mode === 'light' || entry.mode === 'full'),
  );
}

export function readUnifiedSubscribersCache({ requireFull = false, now = Date.now(), ttlMs = SUBS_UNIFIED_TTL_MS } = {}) {
  if (isValidEntry(memEntry)) {
    const fresh = now - (memEntry.at || 0) < ttlMs;
    if (fresh && (!requireFull || memEntry.mode === 'full')) {
      return memEntry;
    }
  }
  const ss = safeSessionStorage();
  if (ss) {
    try {
      const raw = ss.getItem(SUBS_UNIFIED_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isValidEntry(parsed) && now - (parsed.at || 0) < ttlMs) {
          memEntry = parsed;
          if (!requireFull || parsed.mode === 'full') return parsed;
        }
      }
    } catch {
      // ignore storage parse error
    }
  }
  return null;
}

export function writeUnifiedSubscribersCache(data, mode = 'light', now = Date.now()) {
  const entry = { at: now, mode: mode === 'full' ? 'full' : 'light', data };
  memEntry = entry;
  const ss = safeSessionStorage();
  if (ss) {
    try {
      ss.setItem(SUBS_UNIFIED_CACHE_KEY, JSON.stringify(entry));
    } catch {
      // ignore storage quota errors
    }
  }
  return entry;
}

export function clearUnifiedSubscribersCache() {
  memEntry = null;
  inflightLight = null;
  inflightFull = null;
  const ss = safeSessionStorage();
  if (ss) {
    try {
      ss.removeItem(SUBS_UNIFIED_CACHE_KEY);
      ss.removeItem('andes_mgr_subs_light_v1');
      ss.removeItem('andes_mgr_subs_pass_light_v2');
      ss.removeItem('andes_mgr_subscribers_full_v2');
      ss.removeItem('andes_mgr_subscribers_cache_v1');
    } catch {
      // ignore storage errors
    }
    try {
      window.localStorage?.removeItem('andes_mgr_subscribers_cache_v1');
    } catch {
      // ignore
    }
  }
}

/**
 * Single deduplicated Cloud Function loader for `managerSubscribers`.
 * - If `full` is fresh, BOTH `{ light: true }` and `{ light: false }` return immediately (0 CF calls).
 * - If `light` is fresh, `{ light: true }` returns immediately (0 CF calls).
 * - Concurrent callers share the exact same in-flight promise.
 */
export async function loadUnifiedSubscribers(fetcher, { light = false, force = false } = {}) {
  const requireFull = !light;
  if (!force) {
    const hit = readUnifiedSubscribersCache({ requireFull });
    if (hit) return hit.data;
    if (inflightFull) return inflightFull;
    if (light && inflightLight) return inflightLight;
  }

  const promise = Promise.resolve()
    .then(() => fetcher({ light }))
    .then((data) => {
      writeUnifiedSubscribersCache(data, light ? 'light' : 'full');
      return data;
    })
    .finally(() => {
      if (light) {
        if (inflightLight === promise) inflightLight = null;
      } else if (inflightFull === promise) {
        inflightFull = null;
      }
    });

  if (light) inflightLight = promise;
  else inflightFull = promise;
  return promise;
}
