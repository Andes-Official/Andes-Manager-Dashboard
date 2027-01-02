export const PRICES_CATALOG_CACHE_KEY = 'andes_mgr_prices_catalog_v1';
export const PRICES_CATALOG_TTL_MS = 4 * 60 * 60 * 1000;
export const PRICES_CATALOG_REVALIDATE_MS = 5 * 60 * 1000;

let _memEntry = null; // { at: number, data: Object }
let _inflight = null;

function safeLocalStorage() {
  try {
    return typeof window !== 'undefined' && window.localStorage
      ? window.localStorage
      : (typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null);
  } catch {
    return null;
  }
}

function readStoredEntry(now, ttlMs) {
  const ls = safeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(PRICES_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed
      && typeof parsed === 'object'
      && parsed.data
      && typeof parsed.data === 'object'
      && Number.isFinite(Number(parsed.at))
      && now - Number(parsed.at) < ttlMs
    ) {
      return { at: Number(parsed.at), data: parsed.data };
    }
  } catch {
    // ignore storage parse error
  }
  return null;
}

function writeStoredEntry(entry) {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(PRICES_CATALOG_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // ignore storage quota errors
  }
}

export function clearPricesCatalogCache() {
  _memEntry = null;
  _inflight = null;
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.removeItem(PRICES_CATALOG_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * True stale-while-revalidate cache for the `prices` catalog:
 * - Serves fresh/stale cached data immediately (0ms) within `ttlMs` (4h).
 * - Past `revalidateMs` (5m), triggers a single background refresh so updated
 *   rates from Admin -> Services appear without waiting 4 hours.
 * - Deduplicates concurrent fetches and supports `force: true` and logout clearing.
 */
export async function loadPricesCatalogSwr(
  fetcher,
  {
    force = false,
    now = Date.now(),
    nowFn = () => Date.now(),
    ttlMs = PRICES_CATALOG_TTL_MS,
    revalidateMs = PRICES_CATALOG_REVALIDATE_MS,
    onRevalidated = null,
  } = {},
) {
  const startFetch = () => {
    const p = Promise.resolve()
      .then(() => fetcher())
      .then((data) => {
        const entry = { at: nowFn(), data };
        _memEntry = entry;
        writeStoredEntry(entry);
        if (typeof onRevalidated === 'function') {
          try { onRevalidated(data); } catch { /* ignore */ }
        }
        return data;
      })
      .finally(() => {
        if (_inflight === p) _inflight = null;
      });
    _inflight = p;
    return p;
  };

  if (force) {
    return startFetch();
  }

  let entry = _memEntry && now - _memEntry.at < ttlMs ? _memEntry : null;
  if (!entry) {
    entry = readStoredEntry(now, ttlMs);
    if (entry) _memEntry = entry;
  }

  if (entry) {
    if (now - entry.at >= revalidateMs && !_inflight) {
      startFetch().catch(() => {
        // Keep serving stale entry on transient background refresh failures.
      });
    }
    return entry.data;
  }

  if (_inflight) return _inflight;
  return startFetch();
}
