// Canonical 24-hour IST time formatting helpers for Andes Manager Dashboard.

const IST_TZ = 'Asia/Kolkata';

export function toDateObj(val) {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val?.toDate === 'function') {
    try {
      const d = val.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    } catch {
      return null;
    }
  }
  if (typeof val === 'object' && typeof val.seconds === 'number' && Number.isFinite(val.seconds)) {
    const d = new Date(val.seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'object' && typeof val._seconds === 'number' && Number.isFinite(val._seconds)) {
    const d = new Date(val._seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const d = new Date(val < 1e12 ? val * 1000 : val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatIst24h(val, opts = {}) {
  const d = toDateObj(val);
  if (!d) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: IST_TZ,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
    ...opts,
  });
}

export function formatIstTime24h(val) {
  const d = toDateObj(val);
  if (!d) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: IST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  });
}

export function formatHhmm24(hhmm) {
  const s = String(hhmm || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return s;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function formatSlot24h(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/gi, (match, hStr, mStr, ap) => {
    let h = Number(hStr);
    if (h < 1 || h > 12) return match;
    const m = mStr ? String(Math.min(59, Math.max(0, Number(mStr)))).padStart(2, '0') : '00';
    const upper = String(ap).toUpperCase();
    if (upper === 'PM' && h < 12) h += 12;
    if (upper === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${m}`;
  });
}

export const CANONICAL_SLOT_24H = '18:00 - 22:00';

/** Formats an ISO YYYY-MM-DD string, Date, or Timestamp into concise IST date like "29 Dec". */
export function formatShortIstDate(val, { weekday = false } = {}) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = new Date(`${trimmed}T12:00:00+05:30`);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString('en-IN', {
          timeZone: IST_TZ,
          ...(weekday ? { weekday: 'short' } : {}),
          day: 'numeric',
          month: 'short',
        });
      }
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      const d = new Date(trimmed);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString('en-IN', {
          timeZone: IST_TZ,
          ...(weekday ? { weekday: 'short' } : {}),
          day: 'numeric',
          month: 'short',
        });
      }
    }
    return trimmed;
  }
  const d = toDateObj(val);
  if (!d) return '';
  return d.toLocaleDateString('en-IN', {
    timeZone: IST_TZ,
    ...(weekday ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
  });
}
