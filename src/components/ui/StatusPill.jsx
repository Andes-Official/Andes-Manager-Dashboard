import React from 'react';

const STATUS_LABELS = {
  placed: 'Order Placed',
  order_placed: 'Order Placed',
  new: 'New',
  pending: 'Pending',
  pickup_scheduled: 'Pickup Scheduled',
  pickup_assigned: 'Pickup Assigned',
  picked_up: 'Picked Up',
  pickedup: 'Picked Up',
  received_at_store: 'Received at Store',
  awaiting_receipt: 'Awaiting Receipt',
  in_store: 'In Store',
  in_progress: 'In Progress',
  washing: 'Washing',
  drying: 'Drying',
  ironing: 'Ironing',
  qc: 'Quality Check',
  ready: 'Ready',
  order_ready: 'Order Ready',
  ready_for_pickup: 'Ready for Pickup',
  ready_for_delivery: 'Ready for Delivery',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  delivered_at_next_door: 'Delivered (Next Door)',
  completed: 'Completed',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  on_hold: 'On Hold',
  delayed: 'Delayed',
  overdue: 'Overdue',
  rejected: 'Rejected',
  refunded: 'Refunded',
  paid: 'Paid',
  unpaid: 'Unpaid',
  partial: 'Partial',
  draft: 'Draft',
  in_transit: 'In Transit',
  sent: 'Sent',
  received: 'Received',
  shelved: 'Shelved',
  active: 'Active',
  inactive: 'Inactive',
  open: 'Open',
  resolved: 'Resolved',
  escalated: 'Escalated',
};

const ACRONYMS = new Set(['qr', 'id', 'otp', 'b2b', 'b2c', 'sla', 'kg', 'upi', 'cod', 'gps', 'qc']);

export function formatStatusLabel(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Unknown';
  const key = s.toLowerCase().replace(/[\s-]+/g, '_');
  if (STATUS_LABELS[key]) return STATUS_LABELS[key];
  return s
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function inferTone(rawStatus) {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (/(delivered|completed|paid|verified|resolved|received|active|done|ok|settled|shelved)/.test(s)) return 'ok';
  if (/(cancel|reject|overdue|delayed|fail|error|unpaid|missing|dispute|refund|escalat|critical|bad)/.test(s)) return 'danger';
  if (/(hold|pending|await|partial|warn|stale|conflict|mismatch|draft|issue)/.test(s)) return 'warn';
  if (/(rewash|subscription|vip|priority)/.test(s)) return 'violet';
  if (/(out_for_delivery|transit|pickup|dispatch|assigned|sent|route)/.test(s)) return 'sky';
  if (/(wash|dry|iron|store|progress|ready|placed|new|open)/.test(s)) return 'blue';
  return 'neutral';
}

const TONE_MAP = {
  blue: 'ck-pill-blue',
  sky: 'ck-pill-sky',
  ok: 'ck-pill-ok',
  emerald: 'ck-pill-ok',
  green: 'ck-pill-ok',
  warn: 'ck-pill-warn',
  amber: 'ck-pill-warn',
  danger: 'ck-pill-danger',
  rose: 'ck-pill-danger',
  red: 'ck-pill-danger',
  violet: 'ck-pill-violet',
  purple: 'ck-pill-violet',
  neutral: 'ck-pill-neutral',
  slate: 'ck-pill-neutral',
  gray: 'ck-pill-neutral',
};

export default function StatusPill({ status, tone, label, size = 'sm', className = '', title }) {
  const resolvedTone = tone ? (TONE_MAP[tone] || 'ck-pill-neutral') : (TONE_MAP[inferTone(status)] || 'ck-pill-neutral');
  const sizeClass = size === 'xs' ? 'ck-pill-xs' : size === 'md' ? 'ck-pill-md' : 'ck-pill-sm';
  const text = label !== undefined && label !== null && label !== '' ? label : formatStatusLabel(status);

  return (
    <span className={`ck-pill ${sizeClass} ${resolvedTone} ${className}`.trim()} title={title}>
      {text}
    </span>
  );
}
