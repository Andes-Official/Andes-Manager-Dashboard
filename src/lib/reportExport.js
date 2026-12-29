function csvCell(v) {
  let s = String(v ?? '').replace(/\r\n|\r|\n/g, ' ');
  const isNumericLiteral = (typeof v === 'number' && Number.isFinite(v)) || /^-?\d+(?:\.\d+)?$/.test(s.trim());
  if (!isNumericLiteral && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function stripXmlCtrl(v) {
  return String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function downloadCsvFile(filename, rows) {
  const body = (rows || []).map((r) => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}

export function downloadExcelWorkbook(filename, sheets = []) {
  const usedNames = new Set();
  const worksheets = (Array.isArray(sheets) ? sheets : [])
    .map((sheet, idx) => {
      const baseName = stripXmlCtrl(sheet?.name || `Sheet${idx + 1}`).replace(/[\\/?*[\]:]/g, '').slice(0, 28) || `Sheet${idx + 1}`;
      let cleanName = baseName;
      let suffix = 2;
      while (usedNames.has(cleanName.toLowerCase())) {
        cleanName = `${baseName.slice(0, 26)}_${suffix++}`;
      }
      usedNames.add(cleanName.toLowerCase());
      const rows = Array.isArray(sheet?.rows) ? sheet.rows : [];
      const rowsXml = rows
        .map((row) => {
          const cellsXml = (Array.isArray(row) ? row : [])
            .map((cell) => {
              const isNum = typeof cell === 'number' && Number.isFinite(cell);
              const safeVal = isNum ? cell : escHtml(stripXmlCtrl(cell));
              return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${safeVal}</Data></Cell>`;
            })
            .join('');
          return `<Row>${cellsXml}</Row>`;
        })
        .join('');
      return `<Worksheet ss:Name="${escHtml(cleanName)}"><Table>${rowsXml}</Table></Worksheet>`;
    })
    .join('');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 ${worksheets}
</Workbook>`;

  const blob = new Blob([`\uFEFF${xml}`], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  triggerBlobDownload(blob, filename.endsWith('.xls') ? filename : `${filename}.xls`);
}

export function printActivityReportPdf({ title, subtitle, metaItems = [], headers = [], rows = [] }) {
  const win = window.open('', '_blank', 'width=980,height=740');
  if (!win) return;

  const metaHtml = metaItems
    .map((m) => `<span><strong>${escHtml(m.label)}:</strong> ${escHtml(m.value)}</span>`)
    .join(' · ');

  const ths = headers.map((h) => `<th>${escHtml(h)}</th>`).join('');
  const trs = rows
    .map((r) => `<tr>${r.map((cell) => `<td>${escHtml(cell)}</td>`).join('')}</tr>`)
    .join('');

  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(title)}</title>
  <style>
    @page { size: landscape; margin: 12mm; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { margin: 0; color: #0f172a; font-size: 11px; }
    .hdr { background: linear-gradient(135deg, #0b1329, #1d4ed8); color: #fff; padding: 14px 18px; border-radius: 10px; margin-bottom: 12px; }
    .hdr h1 { margin: 0; font-size: 16px; }
    .hdr p { margin: 3px 0 0; font-size: 11px; color: #dbeafe; }
    .meta { margin-bottom: 10px; padding: 8px 12px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; color: #1e3a8a; font-size: 11px; }
    table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
    th { background: #1e3a8a; color: #fff; text-align: left; padding: 6px 8px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
    td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    tr:nth-child(even) td { background: #f8fafc; }
    @media print { .no-print { display: none; } }
  </style></head><body>
  <div class="no-print" style="margin-bottom:10px;display:flex;justify-content:flex-end;">
    <button onclick="window.print()" style="background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer;">Print / Save as PDF</button>
  </div>
  <div class="hdr"><h1>${escHtml(title)}</h1><p>${escHtml(subtitle || '')}</p></div>
  ${metaItems.length ? `<div class="meta">${metaHtml}</div>` : ''}
  <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
  <script>window.addEventListener('load', () => setTimeout(() => window.print(), 250));</script>
  </body></html>`);
  win.document.close();
}
