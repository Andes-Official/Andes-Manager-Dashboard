import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dismissPwaBanner,
  getPwaSnapshot,
  isIosSafari,
  isPwaBannerDismissed,
  isStandaloneMode,
  promptPwaInstall,
  PWA_DISMISS_KEY,
} from '../pwa.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('isIosSafari detects iPhone/iPad Safari and excludes Android & Chrome iOS', () => {
  assert.equal(
    isIosSafari({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    }),
    true,
  );
  assert.equal(
    isIosSafari({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    }),
    true,
  );
  assert.equal(
    isIosSafari({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    }),
    false,
  );
  assert.equal(
    isIosSafari({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
    }),
    false,
  );
  assert.equal(isIosSafari(null), false);
});

test('isStandaloneMode detects iOS standalone and display-mode media query safely', () => {
  assert.equal(isStandaloneMode(null), false);
  assert.equal(isStandaloneMode({ navigator: { standalone: true } }), true);
  assert.equal(
    isStandaloneMode({
      navigator: { standalone: false },
      matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
    }),
    true,
  );
  assert.equal(
    isStandaloneMode({
      navigator: { standalone: false },
      matchMedia: () => ({ matches: false }),
    }),
    false,
  );
});

test('dismissPwaBanner enforces TTL expiration', () => {
  const storage = createMemoryStorage();
  const t0 = 1_700_000_000_000;
  assert.equal(isPwaBannerDismissed(storage, t0), false);
  dismissPwaBanner(7, storage, t0);
  assert.ok(storage.getItem(PWA_DISMISS_KEY));
  assert.equal(isPwaBannerDismissed(storage, t0 + 1000), true);
  assert.equal(isPwaBannerDismissed(storage, t0 + 6 * 86_400_000), true);
  assert.equal(isPwaBannerDismissed(storage, t0 + 8 * 86_400_000), false);
});

test('PWA helpers are safe in Node/SSR environment', async () => {
  const snap = getPwaSnapshot();
  assert.equal(typeof snap.installed, 'boolean');
  assert.equal(typeof snap.online, 'boolean');
  const res = await promptPwaInstall();
  assert.equal(res.outcome, 'unavailable');
});
