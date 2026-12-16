import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft, Clock, Cloud, Download, FileJson, FileText, HardDrive, Printer, RefreshCw, Search, ShieldAlert, Trash2, X,
} from 'lucide-react';
import {
  buildReportTable,
  DELETION_CATEGORIES,
  downloadDeletionReportCsv,
  downloadDeletionReportJson,
  fetchManagerDeletionReports,
  fmtInr,
  fmtIstDateTime,
  getCategoryMeta,
  printDeletionReportPdf,
} from '../../lib/deletionReports';
import { db } from '../../firebase';

export default function DeletionReportsModal({ initialReport = null, canExportData = true, onClose }) {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeReport, setActiveReport] = useState(initialReport);
  const [search, setSearch] = useState('');
  const [recordSearch, setRecordSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  useEffect(() => {
    setActiveReport(initialReport);
  }, [initialReport]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    const list = await fetchManagerDeletionReports(db, { force });
    setReports(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const filteredReports = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports.filter((r) => {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        r.id,
        r.actionLabel,
        r.reason,
        r.category,
        r.deletedBy?.email,
        r.deletedBy?.name,
        ...(r.records || []).slice(0, 40).map((rec) => `${rec.name || ''} ${rec.title || ''} ${rec.client || ''} ${rec.id || ''} ${rec.date || ''} ${rec.mobile || ''}`),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [reports, search, categoryFilter]);

  const activeTable = useMemo(() => (activeReport ? buildReportTable(activeReport) : { headers: [], rows: [] }), [activeReport]);

  const filteredActiveRows = useMemo(() => {
    const q = recordSearch.trim().toLowerCase();
    if (!q) return activeTable.rows;
    return activeTable.rows.filter((row) => row.some((c) => String(c ?? '').toLowerCase().includes(q)));
  }, [activeTable.rows, recordSearch]);

  const overlayStyle = {
    position: 'fixed',
    inset: 0,
    zIndex: 9999,
    background: 'rgba(15, 23, 42, 0.55)',
    backdropFilter: 'blur(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  };

  const cardStyle = {
    background: '#fff',
    borderRadius: 16,
    width: '100%',
    maxWidth: 920,
    maxHeight: '90vh',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: '0 24px 60px rgba(15, 23, 42, 0.28)',
    border: '1px solid #e2e8f0',
  };

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div
          style={{
            background: 'linear-gradient(135deg, #0b1329 0%, #1d4ed8 100%)',
            color: '#fff',
            padding: '16px 20px',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {activeReport && (
                <button
                  type="button"
                  onClick={() => { setActiveReport(null); setRecordSearch(''); }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: 'rgba(255,255,255,0.14)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: 8,
                    padding: '4px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={13} /> All Reports
                </button>
              )}
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  background: 'rgba(255,255,255,0.14)',
                  borderRadius: 999,
                  padding: '3px 10px',
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}
              >
                <ShieldAlert size={12} /> Deletion Audit Reports
              </span>
            </div>
            <h2 style={{ margin: '6px 0 2px', fontSize: 18, fontWeight: 800 }}>
              {activeReport ? activeReport.actionLabel : 'Saved Deletion Reports'}
            </h2>
            <p style={{ margin: 0, fontSize: 12, opacity: 0.85 }}>
              {activeReport
                ? `${fmtIstDateTime(activeReport.createdAtMs)} · By ${activeReport.deletedBy?.email || activeReport.deletedBy?.name || 'Manager'} · ID: ${activeReport.id}`
                : 'Every deleted B2B entry, inventory log, jute bag, issue, or cleared wallet is archived here for reference.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'rgba(255,255,255,0.12)',
              color: '#fff',
              border: 'none',
              borderRadius: 10,
              padding: 7,
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        {activeReport ? (
          <>
            {/* KPI Summary */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 10,
                padding: '12px 20px',
                background: '#f8fafc',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Records Deleted</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a' }}>{Number(activeReport.recordCount ?? activeTable.rows.length).toLocaleString('en-IN')}</div>
              </div>
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Amount Impacted</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#dc2626' }}>
                  {activeReport.totalAmount !== null && activeReport.totalAmount !== undefined ? fmtInr(activeReport.totalAmount) : '—'}
                </div>
              </div>
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Storage</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#1d4ed8', display: 'flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
                  {activeReport.synced ? <><Cloud size={14} /> Cloud + Local</> : <><HardDrive size={14} /> Local Browser</>}
                </div>
              </div>
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Reason</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {activeReport.reason || '—'}
                </div>
              </div>
            </div>

            {/* Search & Export bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 20px', borderBottom: '1px solid #e2e8f0' }}>
              <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: 320 }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  value={recordSearch}
                  onChange={(e) => setRecordSearch(e.target.value)}
                  placeholder="Search deleted records…"
                  style={{ width: '100%', padding: '7px 10px 7px 32px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 12 }}
                />
              </div>
              {canExportData && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => downloadDeletionReportCsv(activeReport)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#0f172a' }}
                  >
                    <Download size={13} /> CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadDeletionReportJson(activeReport)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#0f172a' }}
                  >
                    <FileJson size={13} /> JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => printDeletionReportPdf(activeReport)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px', borderRadius: 10, border: 'none', background: '#0f172a', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#fff' }}
                  >
                    <Printer size={13} /> Print / Save PDF
                  </button>
                </div>
              )}
            </div>

            {/* Records Table */}
            <div style={{ flex: 1, overflow: 'auto', padding: '14px 20px' }}>
              {filteredActiveRows.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 32, color: '#64748b', fontSize: 13 }}>No matching records in this report.</div>
              ) : (
                <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 12 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                        <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>#</th>
                        {activeTable.headers.map((h) => (
                          <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredActiveRows.slice(0, 300).map((row, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '8px 10px', color: '#94a3b8', fontFamily: 'monospace' }}>{idx + 1}</td>
                          {row.map((cell, ci) => (
                            <td key={ci} style={{ padding: '8px 10px', color: '#1e293b', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(cell ?? '')}>
                              {cell === null || cell === undefined || cell === '' ? '—' : String(cell)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {/* History Filter Bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '12px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
              <div style={{ position: 'relative', flex: '1 1 200px' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by item, client, phone, ID, or user…"
                  style={{ width: '100%', padding: '8px 10px 8px 32px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 12, background: '#fff' }}
                />
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                style={{ padding: '8px 10px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 12, background: '#fff', fontWeight: 600 }}
              >
                <option value="all">All categories</option>
                {Object.entries(DELETION_CATEGORIES).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={loading}
                onClick={() => load(true)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '8px 12px', borderRadius: 10, border: 'none', background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
              >
                <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
              </button>
            </div>

            {/* History List */}
            <div style={{ flex: 1, overflow: 'auto', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {loading && reports.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 40, color: '#64748b', fontSize: 13 }}>Loading deletion reports…</div>
              ) : filteredReports.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 44, color: '#64748b' }}>
                  <Trash2 size={30} style={{ margin: '0 auto 10px', opacity: 0.35 }} />
                  <div style={{ fontWeight: 700, color: '#334155', fontSize: 14 }}>No deletion reports yet</div>
                  <p style={{ fontSize: 12, marginTop: 4 }}>Deleted B2B entries, inventory logs, jute bags, issues, and cleared wallets will appear here automatically.</p>
                </div>
              ) : (
                filteredReports.map((r) => {
                  const cat = getCategoryMeta(r.category);
                  return (
                    <div
                      key={r.id}
                      onClick={() => setActiveReport(r)}
                      style={{
                        border: '1px solid #e2e8f0',
                        borderRadius: 12,
                        padding: '12px 14px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        background: '#fff',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ background: cat.bg, color: cat.fg, fontSize: 10, fontWeight: 800, padding: '2px 8px', borderRadius: 999, textTransform: 'uppercase' }}>
                            {cat.label}
                          </span>
                          <span style={{ fontSize: 11, color: '#64748b', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <Clock size={11} /> {fmtIstDateTime(r.createdAtMs)}
                          </span>
                        </div>
                        <div style={{ fontWeight: 800, fontSize: 14, color: '#0f172a', marginTop: 4 }}>{r.actionLabel}</div>
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          By <b>{r.deletedBy?.email || r.deletedBy?.name || 'Admin'}</b> · {Number(r.recordCount || 0)} record{Number(r.recordCount || 0) === 1 ? '' : 's'}
                          {r.totalAmount !== null && r.totalAmount !== undefined ? ` · ${fmtInr(r.totalAmount)}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {canExportData && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); downloadDeletionReportCsv(r); }}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                          >
                            <Download size={12} /> CSV
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setActiveReport(r); }}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                        >
                          <FileText size={12} /> Inspect
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
