import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { normalizeConsoleError } from '../lib/consoleErrors';

const ConsoleNoticeActionsContext = createContext(null);
const ConsoleNoticeStateContext = createContext([]);
const MAX_VISIBLE_NOTICES = 4;
const DEDUPE_WINDOW_MS = 4000;

function isBenignRuntimeNoise(msg) {
  const s = String(msg || '').toLowerCase();
  return (
    s.includes('resizeobserver loop limit exceeded')
    || s.includes('resizeobserver loop completed with undelivered notifications')
  );
}

let seq = 0;

export function ConsoleNoticeProvider({ children, actorRole = '', actorEmail = '' }) {
  const [notices, setNotices] = useState([]);
  const timersRef = useRef(new Map());
  const dedupeRef = useRef(new Map());
  const actorRef = useRef({ role: actorRole, email: actorEmail });
  useEffect(() => {
    actorRef.current = { role: actorRole, email: actorEmail };
  }, [actorRole, actorEmail]);

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setNotices((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current.clear();
    setNotices([]);
  }, []);

  const enqueue = useCallback(
    (entry) => {
      const fingerprint = `${entry.severity}:${entry.code || ''}:${entry.title}:${entry.rawMessage || ''}`;
      const now = Date.now();
      const last = dedupeRef.current.get(fingerprint);
      if (last && now - last < DEDUPE_WINDOW_MS) {
        return null;
      }
      dedupeRef.current.set(fingerprint, now);

      const id = `mgr_notice_${++seq}_${now}`;
      const notice = {
        id,
        severity: entry.severity || 'info',
        code: entry.code || '',
        title: entry.title || 'Notice',
        message: entry.message || '',
        hint: entry.hint || '',
        rawCode: entry.rawCode || '',
        rawMessage: entry.rawMessage || '',
        stack: entry.stack || '',
        route: entry.route || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : ''),
        action: entry.action || '',
        actorRole: entry.actorRole || actorRef.current.role,
        actorEmail: entry.actorEmail || actorRef.current.email,
        timestamp: entry.timestamp || new Date().toISOString(),
        diagnosticsJson: entry.diagnosticsJson || '',
        cta: entry.cta || null,
      };

      setNotices((prev) => {
        const next = [notice, ...prev];
        if (next.length > MAX_VISIBLE_NOTICES) {
          const dropped = next.slice(MAX_VISIBLE_NOTICES);
          dropped.forEach((d) => {
            const t = timersRef.current.get(d.id);
            if (t) {
              window.clearTimeout(t);
              timersRef.current.delete(d.id);
            }
          });
          return next.slice(0, MAX_VISIBLE_NOTICES);
        }
        return next;
      });

      const autoMs =
        typeof entry.durationMs === 'number'
          ? entry.durationMs
          : notice.severity === 'error'
            ? 0
            : notice.severity === 'warn'
              ? 7000
              : 4500;

      if (autoMs > 0 && typeof window !== 'undefined') {
        const timer = window.setTimeout(() => dismiss(id), autoMs);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [dismiss],
  );

  const notify = useMemo(() => {
    const buildSimple = (severity) => (titleOrOpts, maybeOpts = {}) => {
      const opts =
        typeof titleOrOpts === 'string'
          ? { title: titleOrOpts, ...maybeOpts }
          : { ...(titleOrOpts || {}) };
      return enqueue({
        severity,
        code: opts.code || '',
        title: opts.title || 'Update',
        message: opts.message || opts.description || '',
        hint: opts.hint || '',
        cta: opts.cta || null,
        durationMs: opts.durationMs,
        action: opts.action || '',
      });
    };

    return {
      success: buildSimple('success'),
      info: buildSimple('info'),
      warn: buildSimple('warn'),
      error: (err, ctx = {}) => {
        const normalized = normalizeConsoleError(err, {
          actorRole: actorRef.current.role,
          actorEmail: actorRef.current.email,
          ...ctx,
        });
        return enqueue({
          ...normalized,
          cta: ctx.cta || null,
          durationMs: ctx.durationMs,
        });
      },
      push: enqueue,
    };
  }, [enqueue]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onWindowError = (event) => {
      const msg = event?.message || event?.error?.message || '';
      if (!msg || isBenignRuntimeNoise(msg)) return;
      notify.error(event.error || msg, {
        action: 'window.error',
        stack: event?.error?.stack || '',
      });
    };

    const onUnhandledRejection = (event) => {
      const reason = event?.reason;
      const msg = typeof reason === 'string' ? reason : reason?.message || reason?.code || '';
      if (!msg || isBenignRuntimeNoise(msg)) return;
      notify.error(reason, { action: 'unhandledrejection' });
    };

    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [notify]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const actions = useMemo(
    () => ({ notify, dismiss, clearAll }),
    [notify, dismiss, clearAll],
  );

  return (
    <ConsoleNoticeActionsContext.Provider value={actions}>
      <ConsoleNoticeStateContext.Provider value={notices}>
        {children}
      </ConsoleNoticeStateContext.Provider>
    </ConsoleNoticeActionsContext.Provider>
  );
}

const NOOP_NOTIFY = {
  success: () => null,
  info: () => null,
  warn: () => null,
  error: () => null,
  push: () => null,
};

const EMPTY_NOTICES = [];

export function useConsoleNotice() {
  const ctx = useContext(ConsoleNoticeActionsContext);
  if (!ctx) {
    return {
      notify: NOOP_NOTIFY,
      dismiss: () => {},
      clearAll: () => {},
    };
  }
  return ctx;
}

export function useConsoleNoticeList() {
  return useContext(ConsoleNoticeStateContext) || EMPTY_NOTICES;
}
