import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import jsQR from 'jsqr';
import { parseBagCode } from '../../lib/darkStore';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  Camera,
  CameraOff,
  Flashlight,
  FlashlightOff,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  SwitchCamera,
  X,
} from 'lucide-react';

function extractScanCode(rawValue) {
  const s = String(rawValue || '').trim();
  if (!s) return '';
  // Handle deep-link URLs like https://manager.andes.co.in/?bag=3DXY or ?code=...
  try {
    if (/^https?:\/\//i.test(s)) {
      const url = new URL(s);
      const param =
        url.searchParams.get('bag') ||
        url.searchParams.get('code') ||
        url.searchParams.get('qr') ||
        url.searchParams.get('order');
      if (param) return param.trim().toUpperCase();
      const lastSeg = url.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) return decodeURIComponent(lastSeg).trim().toUpperCase();
    }
  } catch {
    // not a URL, treat as literal code
  }
  return parseBagCode(s) || s.toUpperCase();
}

export default function CameraQrScannerModal({
  open,
  onClose,
  onScan,
  title = 'Scan Bag QR',
  subtitle = 'Point camera at a jute bag QR sticker or barcode',
}) {
  const [facingMode, setFacingMode] = useState('environment');
  const [status, setStatus] = useState('idle'); // idle | starting | live | error
  const [errorMsg, setErrorMsg] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const detectorRef = useRef(null);
  const lastFrameMsRef = useRef(0);
  const handledRef = useRef(false);
  const startRunIdRef = useRef(0);
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const openRef = useRef(open);
  const facingModeRef = useRef(facingMode);

  useEffect(() => { onScanRef.current = onScan; }, [onScan]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { facingModeRef.current = facingMode; }, [facingMode]);

  const stopCamera = useCallback(() => {
    startRunIdRef.current += 1;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
    }
    setTorchSupported(false);
    setTorchOn(false);
  }, []);

  const handleDecoded = useCallback(
    (rawText) => {
      if (handledRef.current) return;
      const code = extractScanCode(rawText);
      if (!code) return;
      handledRef.current = true;
      try {
        navigator.vibrate?.(40);
      } catch {
        // ignore
      }
      stopCamera();
      onScanRef.current?.(code);
      onCloseRef.current?.();
    },
    [stopCamera],
  );

  useOverlayEscape(open, () => {
    stopCamera();
    onCloseRef.current?.();
  });

  const startCamera = useCallback(
    async (mode = facingModeRef.current) => {
      stopCamera();
      const myRunId = startRunIdRef.current;
      handledRef.current = false;
      setPhotoError('');
      setErrorMsg('');

      if (typeof window === 'undefined' || !navigator?.mediaDevices?.getUserMedia) {
        setStatus('error');
        setErrorMsg(
          window.isSecureContext === false
            ? `Camera requires HTTPS. Open ${window.location.host || 'manager.andes.co.in'} over https:// or use Photo / Manual entry.`
            : 'Camera access is not available in this browser. Use Photo capture or enter the code below.',
        );
        return;
      }

      setStatus('starting');
      let stream = null;
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch (err) {
          const name = String(err?.name || '');
          if (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'AbortError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw err;
          }
        }

        if (myRunId !== startRunIdRef.current) {
          stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stopCamera();
          return;
        }
        video.setAttribute('playsinline', 'true');
        video.muted = true;
        video.srcObject = stream;
        await video.play();

        const track = stream.getVideoTracks?.()[0];
        const caps = track?.getCapabilities?.();
        setTorchSupported(Boolean(caps && caps.torch));
        setTorchOn(false);
        setStatus('live');
        if (myRunId !== startRunIdRef.current) {
          stopCamera();
          return;
        }

        if (typeof window.BarcodeDetector === 'function' && !detectorRef.current) {
          try {
            detectorRef.current = new window.BarcodeDetector({
              formats: ['qr_code', 'code_128', 'code_39', 'ean_13'],
            });
          } catch {
            detectorRef.current = null;
          }
        }

        const tick = async (nowMs) => {
          if (!streamRef.current || handledRef.current) return;
          if (nowMs - lastFrameMsRef.current >= 120) {
            lastFrameMsRef.current = nowMs;
            const el = videoRef.current;
            if (el && el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
              if (detectorRef.current) {
                try {
                  const codes = await detectorRef.current.detect(el);
                  if (codes && codes.length > 0 && codes[0]?.rawValue) {
                    handleDecoded(codes[0].rawValue);
                    return;
                  }
                } catch {
                  // fall back to jsQR below
                }
              }
              try {
                const canvas = canvasRef.current || document.createElement('canvas');
                canvasRef.current = canvas;
                const scale = el.videoWidth > 720 ? 720 / el.videoWidth : 1;
                const w = Math.max(1, Math.round(el.videoWidth * scale));
                const h = Math.max(1, Math.round(el.videoHeight * scale));
                if (canvas.width !== w) canvas.width = w;
                if (canvas.height !== h) canvas.height = h;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(el, 0, 0, w, h);
                  const imageData = ctx.getImageData(0, 0, w, h);
                  const decodeQr = typeof jsQR === 'function' ? jsQR : jsQR?.default;
                  const hit = typeof decodeQr === 'function'
                    ? decodeQr(imageData.data, w, h, { inversionAttempts: 'dontInvert' })
                    : null;
                  if (hit?.data) {
                    handleDecoded(hit.data);
                    return;
                  }
                }
              } catch {
                // ignore frame decode glitches
              }
            }
          }
          rafRef.current = requestAnimationFrame(tick);
        };

        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        if (myRunId !== startRunIdRef.current) return;
        stopCamera();
        setStatus('error');
        const name = String(err?.name || '');
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setErrorMsg('Camera permission was blocked. Allow camera access in your browser site settings, then tap Start Camera.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setErrorMsg('No camera detected on this device. Use Photo capture or type the bag code below.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setErrorMsg('Camera is busy in another app. Close it and tap Start Camera.');
        } else {
          setErrorMsg('Could not open camera. Tap Start Camera, snap a photo, or type the bag code below.');
        }
      }
    },
    [handleDecoded, stopCamera],
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      setManualCode('');
      setPhotoError('');
      setErrorMsg('');
      setStatus('idle');
      return undefined;
    }

    startCamera(facingMode);

    const onVisibility = () => {
      if (document.hidden) {
        stopCamera();
      } else if (openRef.current && !handledRef.current) {
        startCamera(facingModeRef.current);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopCamera();
    };
  }, [open, facingMode, startCamera, stopCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      // ignore unsupported torch flip
    }
  };

  const handlePhotoScan = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const url = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not read photo.'));
        image.src = url;
      });
      try {
        const maxSide = 1280;
        const scale = Math.max(img.width, img.height) > maxSide ? maxSide / Math.max(img.width, img.height) : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const decodeQr = typeof jsQR === 'function' ? jsQR : jsQR?.default;
        const hit = typeof decodeQr === 'function'
          ? decodeQr(imageData.data, w, h, { inversionAttempts: 'attemptBoth' })
          : null;
        if (hit?.data) {
          handleDecoded(hit.data);
          return;
        }
        setPhotoError('No QR code found in that photo. Try getting closer with good lighting.');
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      setPhotoError('Could not scan that photo. Please try again or type the code below.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const submitManual = (e) => {
    e.preventDefault();
    const cleaned = extractScanCode(manualCode);
    if (!cleaned) return;
    handleDecoded(cleaned);
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={() => {
        stopCamera();
        onClose?.();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9850,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 460,
          background: 'var(--ck-surface)',
          color: 'var(--ck-text)',
          border: '1px solid var(--ck-border-strong)',
          borderRadius: 18,
          overflow: 'hidden',
          boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '13px 16px',
            borderBottom: '1px solid var(--ck-border)',
            background: 'var(--ck-rail)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 9,
                background: 'var(--ck-accent-soft)',
                border: '1px solid var(--ck-accent-border)',
                color: 'var(--ck-accent-2)',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <Camera size={16} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)', lineHeight: 1.2 }}>{title}</div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 1 }}>{subtitle}</div>
            </div>
          </div>
          <button
            type="button"
            className="ck-icon-btn"
            style={{ width: 30, height: 30 }}
            onClick={() => {
              stopCamera();
              onClose?.();
            }}
            aria-label="Close scanner"
          >
            <X size={16} />
          </button>
        </div>

        {/* Camera Viewport */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            aspectRatio: '4 / 3',
            background: '#050608',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: status === 'live' || status === 'starting' ? 'block' : 'none',
            }}
          />

          {/* Scan reticle */}
          {status === 'live' && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  width: '62%',
                  aspectRatio: '1 / 1',
                  maxWidth: 220,
                  borderRadius: 16,
                  border: '2px solid rgba(88, 166, 255, 0.9)',
                  boxShadow: '0 0 0 9999px rgba(5, 6, 8, 0.42)',
                }}
              />
            </div>
          )}

          {status === 'starting' && (
            <div
              style={{
                position: 'absolute',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8,
                color: '#f0f1f4',
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              <Loader2 size={22} className="spin" style={{ color: '#58a6ff' }} />
              <span>Opening camera…</span>
            </div>
          )}

          {status === 'error' && (
            <div
              style={{
                padding: 20,
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10,
                maxWidth: 320,
              }}
            >
              <CameraOff size={28} style={{ color: '#f06a78' }} />
              <div style={{ fontSize: 12.5, lineHeight: 1.45, color: '#d0d4dc' }}>{errorMsg}</div>
              <button
                type="button"
                className="ck-btn-primary"
                onClick={() => startCamera(facingMode)}
                style={{ fontSize: 12, padding: '7px 14px' }}
              >
                <RefreshCw size={13} /> Start Camera
              </button>
            </div>
          )}

          {/* Live Overlay Controls */}
          {status === 'live' && (
            <div
              style={{
                position: 'absolute',
                bottom: 10,
                left: 10,
                right: 10,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  background: 'rgba(11, 12, 15, 0.72)',
                  color: '#f0f1f4',
                  border: '1px solid rgba(255,255,255,0.16)',
                  borderRadius: 999,
                  padding: '4px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                Live · Hold QR inside box
              </span>
              <div style={{ display: 'flex', gap: 6, pointerEvents: 'auto' }}>
                {torchSupported && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 999,
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: torchOn ? '#e5a93c' : 'rgba(11, 12, 15, 0.72)',
                      color: torchOn ? '#0b0c0f' : '#f0f1f4',
                      display: 'grid',
                      placeItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {torchOn ? <FlashlightOff size={15} /> : <Flashlight size={15} />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                  aria-label="Switch camera"
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 999,
                    border: '1px solid rgba(255,255,255,0.2)',
                    background: 'rgba(11, 12, 15, 0.72)',
                    color: '#f0f1f4',
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <SwitchCamera size={15} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Photo Capture Fallback + Manual Code Entry */}
        <div
          style={{
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            background: 'var(--ck-surface)',
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <label
              className="ck-btn-secondary"
              style={{
                flex: 1,
                cursor: 'pointer',
                fontSize: 12,
                padding: '8px 12px',
              }}
            >
              {photoBusy ? <Loader2 size={14} className="spin" /> : <ImageIcon size={14} />}
              <span>{photoBusy ? 'Reading photo…' : 'Scan from Photo'}</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={handlePhotoScan}
              />
            </label>
            {status !== 'live' && status !== 'starting' && (
              <button
                type="button"
                className="ck-btn-primary"
                style={{ fontSize: 12, padding: '8px 12px' }}
                onClick={() => startCamera(facingMode)}
              >
                <Camera size={14} /> Open Camera
              </button>
            )}
          </div>

          {photoError && (
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ck-danger)', padding: '6px 9px', borderRadius: 8, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)' }}>
              {photoError}
            </div>
          )}

          <form onSubmit={submitManual} style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="ck-input"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value.toUpperCase())}
              placeholder="Or type bag code (e.g. 3DXY, ANDES-12)…"
              style={{
                flex: 1,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontWeight: 700,
                fontSize: 12.5,
              }}
            />
            <button type="submit" className="ck-btn-primary" disabled={!manualCode.trim()} style={{ padding: '8px 14px', fontSize: 12 }}>
              Lookup
            </button>
          </form>
        </div>
      </div>
    </div>,
    document.body,
  );
}
