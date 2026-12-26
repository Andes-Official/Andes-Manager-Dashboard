const loaderState = {
  key: '',
  promise: null,
  loaded: false,
  failed: false,
};

const CALLBACK_NAME = '__andesGoogleMapsInitCb';

/**
 * Dynamically loads Google Maps JavaScript API strictly when a valid API key is supplied.
 * Uses a singleton promise per key and surfaces auth/load failures cleanly so callers
 * can fall back seamlessly to Leaflet without crashing.
 */
export function loadGoogleMapsApi(apiKey, { timeoutMs = 10000 } = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    return Promise.reject(new Error('No Google Maps API key configured.'));
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Browser environment required for Google Maps.'));
  }

  if (window.google?.maps?.Map && loaderState.key === cleanKey && !loaderState.failed) {
    return Promise.resolve(window.google);
  }
  if (loaderState.promise && loaderState.key === cleanKey) {
    return loaderState.promise;
  }

  // If key changed, remove any old Google Maps script tag before reloading.
  if (loaderState.key && loaderState.key !== cleanKey) {
    const oldScript = document.querySelector('script[data-andes-gmaps="1"]');
    if (oldScript) oldScript.remove();
    loaderState.loaded = false;
    loaderState.failed = false;
    loaderState.promise = null;
  }

  loaderState.key = cleanKey;
  loaderState.failed = false;

  loaderState.promise = new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const prevAuthFailure = window.gm_authFailure;

    const cleanup = () => {
      if (timer !== null) window.clearTimeout(timer);
      if (window[CALLBACK_NAME]) {
        try { delete window[CALLBACK_NAME]; } catch { window[CALLBACK_NAME] = undefined; }
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      loaderState.failed = true;
      loaderState.promise = null;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err || 'Google Maps failed to load.')));
    };

    timer = window.setTimeout(() => {
      fail(new Error('Google Maps API load timed out.'));
    }, timeoutMs);

    window.gm_authFailure = () => {
      if (typeof prevAuthFailure === 'function') {
        try { prevAuthFailure(); } catch { /* ignore */ }
      }
      fail(new Error('Google Maps API authentication failed (check key/referrer restrictions).'));
    };

    if (window.google?.maps?.Map && loaderState.key === cleanKey) {
      settled = true;
      loaderState.loaded = true;
      cleanup();
      resolve(window.google);
      return;
    }

    window[CALLBACK_NAME] = () => {
      if (settled) return;
      if (window.google?.maps?.Map) {
        settled = true;
        loaderState.loaded = true;
        cleanup();
        resolve(window.google);
      } else {
        fail(new Error('Google Maps initialized without maps library.'));
      }
    };

    const existing = document.querySelector('script[data-andes-gmaps="1"]');
    if (existing) existing.remove();

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(cleanKey)}&libraries=geometry&callback=${CALLBACK_NAME}&loading=async`;
    script.async = true;
    script.defer = true;
    script.setAttribute('data-andes-gmaps', '1');
    script.onerror = () => fail(new Error('Failed to fetch Google Maps script.'));
    document.head.appendChild(script);
  });

  return loaderState.promise;
}

export function isGoogleMapsReady() {
  return typeof window !== 'undefined' && Boolean(window.google?.maps?.Map) && !loaderState.failed;
}
