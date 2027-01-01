import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../..');

test('CameraQrScannerModal declares facingMode state before facingModeRef (prevents ANDES-UI-500 TDZ crash)', () => {
  const src = fs.readFileSync(
    path.join(ROOT, 'src/components/StoreView/CameraQrScannerModal.jsx'),
    'utf8',
  );
  const stateIdx = src.indexOf("useState('environment')");
  const refIdx = src.indexOf('useRef(facingMode)');
  assert.ok(stateIdx > 0, 'facingMode useState must exist');
  assert.ok(refIdx > 0, 'facingModeRef useRef(facingMode) must exist');
  assert.ok(
    stateIdx < refIdx,
    `facingMode useState (${stateIdx}) must appear BEFORE useRef(facingMode) (${refIdx})`,
  );
  assert.match(src, /typeof jsQR === 'function' \? jsQR : jsQR\?\.default/, 'jsQR default interop guard must be present');
});

test('App.jsx wraps CameraQrScannerModal inside its own ErrorBoundary', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  const marker = src.indexOf('<CameraQrScannerModal');
  assert.ok(marker > 0, 'CameraQrScannerModal mount must exist in App.jsx');
  const before = src.slice(Math.max(0, marker - 260), marker);
  assert.match(before, /<ErrorBoundary\b[^>]*fallbackLabel="QR Scanner"/, 'CameraQrScannerModal must be wrapped in a local ErrorBoundary');
});
