export const PWA_DISMISS_KEY = 'andes_mgr_pwa_banner_dismissed_until';
export const PWA_DEFAULT_DISMISS_DAYS = 7;

const listeners = new Set();

let initialized = false;
let deferredPrompt = null;
let waitingWorker = null;
let state = {
  installed: false,
  canInstall: false,
  ios: false,
  online: true,
  justReconnected: false,
  updateReady: false,
  dismissed: false,
  bannerOpen: false,
};
let reconnectTimer = null;

export function isStandaloneMode(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  try {
    if (win.navigator && win.navigator.standalone === true) return true;
    if (typeof win.matchMedia === 'function') {
      if (win.matchMedia('(display-mode: standalone)').matches) return true;
      if (win.matchMedia('(display-mode: minimal-ui)').matches) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function isIosSafari(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) return false;
  const ua = String(nav.userAgent || '');
  const platform = String(nav.platform || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);
  const isIosDevice = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  if (!isIosDevice) return false;
  // Exclude third-party iOS browsers that use Chrome/Firefox/Edge tokens where Share->Add to Home differs or is less common
  const isOtherBrowser = /CriOS|FxiOS|OPiOS|EdgiOS|DuckDuckGo/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !isOtherBrowser;
  return isSafari;
}

function getSafeStorage(storage) {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function isPwaBannerDismissed(storage = null, now = Date.now()) {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    const raw = store.getItem(PWA_DISMISS_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until)) return false;
    return until > now;
  } catch {
    return false;
  }
}

export function dismissPwaBanner(days = PWA_DEFAULT_DISMISS_DAYS, storage = null, now = Date.now()) {
  const store = getSafeStorage(storage);
  const safeDays = Number.isFinite(days) && days > 0 ? days : PWA_DEFAULT_DISMISS_DAYS;
  const until = now + safeDays * 24 * 60 * 60 * 1000;
  try {
    store?.setItem(PWA_DISMISS_KEY, String(until));
  } catch {
    // ignore storage errors
  }
  updateState({ dismissed: true });
  return until;
}

function emit() {
  for (const fn of listeners) {
    try {
      fn(state);
    } catch {
      // ignore subscriber errors
    }
  }
}

function updateState(patch) {
  state = { ...state, ...patch };
  emit();
}

export function setPwaBannerOpen(open) {
  if (typeof document !== 'undefined') {
    if (open) document.documentElement.setAttribute('data-pwa-banner', 'open');
    else document.documentElement.removeAttribute('data-pwa-banner');
  }
  if (state.bannerOpen !== Boolean(open)) {
    updateState({ bannerOpen: Boolean(open) });
  }
}

export function getPwaSnapshot() {
  return state;
}

export function subscribePwa(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function promptPwaInstall() {
  if (!deferredPrompt) return { outcome: 'unavailable' };
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  updateState({ canInstall: false });
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    const outcome = choice?.outcome || 'dismissed';
    if (outcome === 'accepted') {
      updateState({ installed: true, canInstall: false });
      setPwaBannerOpen(false);
    }
    return { outcome };
  } catch {
    return { outcome: 'error' };
  }
}

export function applyWaitingPwaUpdate() {
  if (waitingWorker) {
    try {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      // ignore
    }
  }
}

function notifyDeployUpdate() {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('andes:deploy-update', { detail: { source: 'sw' } }));
  } catch {
    // ignore
  }
}

export function initPwa() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  state = {
    installed: isStandaloneMode(window),
    canInstall: false,
    ios: isIosSafari(window.navigator),
    online: window.navigator?.onLine !== false,
    justReconnected: false,
    updateReady: false,
    dismissed: isPwaBannerDismissed(),
    bannerOpen: false,
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    updateState({ canInstall: true, installed: isStandaloneMode(window) });
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    updateState({ installed: true, canInstall: false });
    setPwaBannerOpen(false);
  });

  window.addEventListener('online', () => {
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    updateState({ online: true, justReconnected: true });
    reconnectTimer = window.setTimeout(() => {
      updateState({ justReconnected: false });
    }, 3200);
  });

  window.addEventListener('offline', () => {
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    updateState({ online: false, justReconnected: false });
  });

  try {
    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onModeChange = () => {
      const installed = isStandaloneMode(window);
      updateState({ installed });
      if (installed) setPwaBannerOpen(false);
    };
    if (mq?.addEventListener) mq.addEventListener('change', onModeChange);
    else if (mq?.addListener) mq.addListener(onModeChange);
  } catch {
    // ignore
  }

  if ('serviceWorker' in window.navigator) {
    const registerSw = () => {
      window.navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          if (registration.waiting) {
            waitingWorker = registration.waiting;
            updateState({ updateReady: true });
            notifyDeployUpdate();
          }
          registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && window.navigator.serviceWorker.controller) {
                waitingWorker = installing;
                updateState({ updateReady: true });
                notifyDeployUpdate();
              }
            });
          });
        })
        .catch(() => {
          // Ignore registration errors in unsupported environments
        });
    };

    if (document.readyState === 'complete') registerSw();
    else window.addEventListener('load', registerSw, { once: true });
  }
}
