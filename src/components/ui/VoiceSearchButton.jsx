import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { normalizeVoiceSearchText } from '../../lib/voiceSearch';

function getSpeechCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export default function VoiceSearchButton({
  onResult,
  lang = 'en-IN',
  size = 14,
  style = undefined,
}) {
  const recRef = useRef(null);
  const hintTimerRef = useRef(null);
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState('');
  const supported = Boolean(getSpeechCtor());

  useEffect(() => {
    return () => {
      try { recRef.current?.abort?.(); } catch { /* ignore */ }
      recRef.current = null;
      if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
    };
  }, []);

  const flashHint = (msg) => {
    setHint(msg);
    if (hintTimerRef.current) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      setHint((cur) => (cur === msg ? '' : cur));
    }, 3200);
  };

  const stop = () => {
    try { recRef.current?.stop?.(); } catch { /* ignore */ }
    setListening(false);
  };

  const start = () => {
    const SpeechCtor = getSpeechCtor();
    if (!SpeechCtor) {
      flashHint('Voice search is not supported in this browser.');
      return;
    }
    try {
      const rec = new SpeechCtor();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        setListening(true);
        setHint('');
      };
      rec.onresult = (event) => {
        let transcript = '';
        for (let i = 0; i < event.results.length; i += 1) {
          transcript += event.results[i][0]?.transcript || '';
        }
        const cleaned = normalizeVoiceSearchText(transcript);
        if (cleaned) onResult?.(cleaned);
      };
      rec.onerror = (event) => {
        setListening(false);
        const code = String(event?.error || '');
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          flashHint('Mic blocked. Allow microphone permission to use voice search.');
        } else if (code !== 'no-speech' && code !== 'aborted') {
          flashHint('Could not hear that. Try again.');
        }
      };
      rec.onend = () => {
        setListening(false);
        recRef.current = null;
      };

      recRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      flashHint('Could not start microphone.');
    }
  };

  const title = hint || (!supported
    ? 'Voice search unavailable in this browser'
    : listening
      ? 'Stop voice search'
      : 'Voice search (say order #, name, phone, or area)');

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (listening) stop();
          else start();
        }}
        title={title}
        aria-label={title}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          height: 30,
          minWidth: listening ? 58 : 30,
          padding: listening ? '0 8px' : 0,
          borderRadius: 999,
          border: `1px solid ${listening ? 'var(--ck-danger-border)' : 'transparent'}`,
          background: listening ? 'var(--ck-danger-soft)' : 'transparent',
          color: listening ? 'var(--ck-danger)' : 'var(--ck-text-muted)',
          opacity: supported ? 1 : 0.55,
          cursor: 'pointer',
          flexShrink: 0,
          fontSize: 11,
          fontWeight: 600,
          transition: 'background 120ms ease, color 120ms ease, border-color 120ms ease',
          ...style,
        }}
      >
        {listening ? (
          <>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: 'var(--ck-danger)',
                animation: 'ckPulseDot 1.1s ease-in-out infinite',
              }}
            />
            <MicOff size={size - 1} />
          </>
        ) : (
          <Mic size={size} />
        )}
      </button>
      {hint && (
        <span
          role="status"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            zIndex: 9880,
            whiteSpace: 'nowrap',
            maxWidth: 'min(260px, 80vw)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            background: 'var(--ck-surface-2)',
            color: 'var(--ck-text)',
            border: '1px solid var(--ck-border-strong)',
            borderRadius: 8,
            padding: '5px 9px',
            fontSize: 11,
            fontWeight: 500,
            boxShadow: 'var(--ck-shadow-md)',
            pointerEvents: 'none',
          }}
        >
          {hint}
        </span>
      )}
    </span>
  );
}
