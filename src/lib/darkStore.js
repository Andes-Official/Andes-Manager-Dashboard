import QRCode from 'qrcode';

export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateShortCode(existingSet = new Set()) {
  for (let i = 0; i < 200; i += 1) {
    let code = '';
    for (let j = 0; j < 4; j += 1) {
      code += SHORT_CODE_ALPHABET[Math.floor(Math.random() * SHORT_CODE_ALPHABET.length)];
    }
    if (!existingSet.has(code)) return code;
  }
  return `9${Date.now().toString(36).toUpperCase().slice(-3)}`;
}

export function isShortCode(val) {
  return /^[2-9A-HJ-NP-Z]{4}$/.test(String(val || '').trim().toUpperCase());
}

export function parseBagCode(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      const d = JSON.parse(s);
      s = String(d.bagId || d.bag_id || d.code || d.id || '').trim();
    } catch { /* ignore */ }
  }
  if (/^https?:/i.test(s) && s.includes('?')) {
    try {
      const u = new URL(s);
      const qId = u.searchParams.get('bag_id') || u.searchParams.get('bagId') || u.searchParams.get('bag') || u.searchParams.get('code');
      if (qId) s = qId.trim();
    } catch { /* ignore */ }
  }
  if (/^andes:\/\/b\//i.test(s)) s = s.replace(/^andes:\/\/b\//i, '');
  else if (/^andes:\/\/jutebag\//i.test(s)) s = s.replace(/^andes:\/\/jutebag\//i, '');
  else if (s.includes('/jutebag/')) s = s.split('/jutebag/').pop();
  if (s.includes('?')) s = s.split('?')[0];
  s = s.replace(/^#+/, '').replace(/\//g, '').trim();
  if (isShortCode(s)) return s.toUpperCase();
  if (/^jb-\d+/i.test(s)) return `JB-${s.slice(3)}`;
  return s;
}

export function bagDisplayCode(bag) {
  if (!bag) return '';
  if (bag.short_code && bag.pasted_confirmed_at) return bag.short_code;
  return bag.short_code || bag.id || bag.bag_id || '';
}

export function bagIsInCirculation(bag) {
  const st = String(bag?.status || '').toLowerCase().trim();
  return Boolean(
    (st === 'assigned' || st === 'at_store' || st === 'out_for_delivery' || st === 'in_use')
    && (bag?.current_order_id || bag?.order_id),
  );
}

export const RACK_PURPOSES = {
  washing_intake: { label: 'Wash Intake', color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' },
  dry_clean_intake: { label: 'Dry Clean Intake', color: '#d97706', bg: '#fffbeb', border: '#fde68a' },
  folding_queue: { label: 'Folding Queue', color: '#4f46e5', bg: '#eef2ff', border: '#c7d2fe' },
  ironing_queue: { label: 'Ironing Queue', color: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe' },
  dry_clean_finish: { label: 'Dry Clean Finish', color: '#b45309', bg: '#fef3c7', border: '#fcd34d' },
  dispatch_ready: { label: 'Delivery Dispatch', color: '#1d4ed8', bg: '#dbeafe', border: '#93c5fd' },
  shoes_intake: { label: 'Shoes & Bags Intake', color: '#ea580c', bg: '#fff7ed', border: '#fed7aa' },
  shoes_ready: { label: 'Shoes & Bags Ready', color: '#c2410c', bg: '#ffedd5', border: '#fdba74' },
  overflow: { label: 'Overflow / Hold', color: '#475569', bg: '#f8fafc', border: '#cbd5e1' },
};

export function purposeMeta(id) {
  return RACK_PURPOSES[id] || RACK_PURPOSES.overflow;
}

export const WORKFLOW_LANES = [
  { id: 'wash_fold', label: 'Wash & Fold', color: '#2563eb', slaHours: 24 },
  { id: 'wash_iron', label: 'Wash & Iron', color: '#4f46e5', slaHours: 24 },
  { id: 'iron_only', label: 'Iron Only', color: '#0284c7', slaHours: 24 },
  { id: 'dry_clean', label: 'Dry Clean', color: '#d97706', slaHours: 24 },
  { id: 'shoes', label: 'Shoes & Bags', color: '#ea580c', slaHours: 48 },
];

export const BAG_STAGES = [
  { id: 'picked_up', label: 'Picked Up (Rider)', color: '#64748b' },
  { id: 'at_store_intake', label: 'At Store Intake', color: '#2563eb' },
  { id: 'pre_treating', label: 'Dry Clean Pre-Treatment', color: '#d97706' },
  { id: 'in_wash_dry', label: 'Washing & Drying', color: '#0284c7' },
  { id: 'ready_for_finishing', label: 'Drying Complete (Finishing)', color: '#4f46e5' },
  { id: 'in_finishing', label: 'Ironing / Folding', color: '#6d28d9' },
  { id: 'sun_drying', label: 'Sun Drying (2-Day SLA)', color: '#ea580c' },
  { id: 'ready_for_dispatch', label: 'Ready on Delivery Rack', color: '#1d4ed8' },
  { id: 'out_for_delivery', label: 'Out for Delivery', color: '#1e3a8a' },
  { id: 'rescheduled_return', label: 'Rescheduled · Back on Rack F', color: '#b91c1c' },
];

export function laneMeta(id) {
  return WORKFLOW_LANES.find((l) => l.id === id) || WORKFLOW_LANES[0];
}

export function stageMeta(id) {
  return BAG_STAGES.find((s) => s.id === id) || { id: id || 'unknown', label: id || 'In System', color: '#64748b' };
}

export async function generateQrDataUrl(text, size = 360) {
  return QRCode.toDataURL(String(text || ''), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: size,
    color: { dark: '#000000', light: '#ffffff' },
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Opens a print-ready 45mm x 45mm thermal label sheet (1mm margin, pure black monochrome)
 * with no boundaries: only the QR code and the bag code below.
 */
export async function printBagStickers(stickers) {
  const rendered = await Promise.all(
    (stickers || []).map(async (st) => {
      const code = String(st?.code ?? st ?? '').trim();
      const dataUrl = await generateQrDataUrl(code, 400);
      const fontPt = code.length <= 6 ? 16 : code.length <= 10 ? 12 : 9;
      return { code, dataUrl, fontPt };
    }),
  );

  const win = window.open('', '_blank', 'width=520,height=640');
  if (!win) throw new Error('Popup blocked. Allow popups to print stickers.');

  const cardsHtml = rendered
    .map((s) => `
      <div class="sticker">
        <img class="qr" src="${s.dataUrl}" alt="${escapeHtml(s.code)}" />
        <div class="code" style="font-size:${s.fontPt}pt">${escapeHtml(s.code)}</div>
      </div>`)
    .join('');

  win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Andes Bag QR Labels (${rendered.length})</title>
  <style>
    @page { size: 45mm 45mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #000000;
      background: #f1f5f9;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 16px;
      background: #ffffff;
      border-bottom: 1px solid #e2e8f0;
    }
    .toolbar button {
      background: #2563eb;
      color: #ffffff;
      border: 0;
      border-radius: 8px;
      padding: 8px 16px;
      font-weight: 700;
      cursor: pointer;
      font-size: 13px;
    }
    .sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 16px;
      justify-content: center;
      background: #f1f5f9;
    }
    .sticker {
      width: 45mm;
      height: 45mm;
      padding: 1mm;
      background: #ffffff;
      border: 0;
      border-radius: 0;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1mm;
      overflow: hidden;
    }
    .qr {
      width: 33mm;
      height: 33mm;
      object-fit: contain;
      display: block;
      image-rendering: pixelated;
    }
    .code {
      font-weight: 900;
      line-height: 1;
      letter-spacing: 0.12em;
      color: #000000;
      text-align: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      white-space: nowrap;
      max-width: 43mm;
      overflow: hidden;
      text-transform: uppercase;
    }
    @media print {
      html, body {
        width: 45mm;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .toolbar { display: none !important; }
      .sheet {
        display: block !important;
        margin: 0 !important;
        padding: 0 !important;
        gap: 0 !important;
        background: #ffffff !important;
      }
      .sticker {
        margin: 0 !important;
        border: 0 !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        break-inside: avoid;
        page-break-inside: avoid;
        break-after: page;
        page-break-after: always;
      }
      .sticker:last-child {
        break-after: auto;
        page-break-after: auto;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <strong>Andes Bag QR Labels · 45 × 45 mm · ${rendered.length} label${rendered.length === 1 ? '' : 's'}</strong>
    <button onclick="window.print()">Print 45×45 mm</button>
  </div>
  <div class="sheet">${cardsHtml}</div>
</body>
</html>`);
  win.document.close();
}
