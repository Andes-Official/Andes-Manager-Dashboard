import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, Clock, Cloud, Download, FileJson, FileText, HardDrive, Printer, RefreshCw, Search, ShieldAlert, Trash2, X,
} from 'lucide-react';
import {
  buildReportTable,
  cleanDeletionActionLabel,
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
import { useOverlayEscape } from '../../lib/overlayStack';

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

  useOverlayEscape(true, () => {
    if (activeReport) {
      setActiveReport(null);
      setRecordSearch('');
    } else {
      onClose?.();
    }
  });

  const categoryEntries = useMemo(() => {
    const counts = new Map();
    for (const r of reports) {
      const k = r.category || 'deletion';
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([k, count]) => ({ key: k, label: getCategoryMeta(k).label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [reports]);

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
    zIndex: 9700,
    background: 'var(--ck-backdrop)',
    backdropFilter: 'blur(6px)',
    WebkitBackdropFilter: 'blur(6px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  };

  const cardStyle = {
    background: 'var(--ck-surface)',
    color: 'var(--ck-text)',
    borderRadius: 16,
    width: '100%',
    maxWidth: 920,
    maxHeight: '90vh',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
    border: '1px solid var(--ck-border-strong)',
  };

  const categoryPillTone = (category) => {
    switch (category) {
      case 'wallet_clear':
      case 'order_delete':
      case 'issue_delete':
      case 'manager_issue_delete':
        return 'ck-pill-danger';
      case 'wallet_deduct':
        return 'ck-pill-warn';
      case 'coupon_delete':
        return 'ck-pill-violet';
      case 'b2b_entry_delete':
      case 'inventory_delete':
      case 'jute_bag_delete':
        return 'ck-pill-blue';
      default:
        return 'ck-pill-neutral';
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div style={overlayStyle} onClick={onClose}>
      <div
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-label="Deletion Reports"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            background: 'var(--ck-surface-2)',
            borderBottom: '1px solid var(--ck-border)',
            color: 'var(--ck-text)',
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
                  className="ck-btn-secondary"
                  style={{ padding: '4px 10px', fontSize: 11, borderRadius: 8 }}
                >
                  <ArrowLeft size={13} /> All Reports
                </button>
              )}
              <span
                className="ck-pill ck-pill-xs ck-pill-blue"
                style={{
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}
              >
                <ShieldAlert size={12} /> Deletion Audit Reports
              </span>
            </div>
            <h2 style={{ margin: '8px 0 2px', fontSize: 18, fontWeight: 800, color: 'var(--ck-text)' }}>
              {activeReport ? cleanDeletionActionLabel(activeReport.actionLabel) : 'Saved Deletion Reports'}
            </h2>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--ck-text-dim)' }}>
              {activeReport
                ? `${fmtIstDateTime(activeReport.createdAtMs)} · By ${activeReport.deletedBy?.email || activeReport.deletedBy?.name || 'Manager'} · ID: ${activeReport.id}`
                : 'Every deleted order, B2B entry, inventory log, jute bag, issue, or cleared wallet is archived here for reference.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ck-icon-btn"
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
                background: 'var(--ck-canvas)',
                borderBottom: '1px solid var(--ck-border)',
              }}
            >
              <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Records Deleted</div>
                <div className="tabular" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ck-text)' }}>{Number(activeReport.recordCount ?? activeTable.rows.length).toLocaleString('en-IN')}</div>
              </div>
              <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Amount Impacted</div>
                <div className="tabular" style={{ fontSize: 18, fontWeight: 800, color: 'var(--ck-danger)' }}>
                  {activeReport.totalAmount !== null && activeReport.totalAmount !== undefined ? fmtInr(activeReport.totalAmount) : '—'}
                </div>
              </div>
              <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Storage</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-accent-2)', display: 'flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
                  {activeReport.synced ? <><Cloud size={14} /> Cloud + Local</> : <><HardDrive size={14} /> Local Browser</>}
                </div>
              </div>
              <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '8px 12px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Reason</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-text-dim)', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {activeReport.reason || '—'}
                </div>
              </div>
            </div>

            {/* Search & Export bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface)' }}>
              <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: 320 }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)' }} />
                <input
                  type="text"
                  className="ck-input"
                  value={recordSearch}
                  onChange={(e) => setRecordSearch(e.target.value)}
                  placeholder="Search deleted records…"
                  style={{ padding: '7px 10px 7px 32px', fontSize: 12 }}
                />
              </div>
              {canExportData && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    onClick={() => downloadDeletionReportCsv(activeReport)}
                    style={{ padding: '7px 12px', fontSize: 12 }}
                  >
                    <Download size={13} /> CSV
                  </button>
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    onClick={() => downloadDeletionReportJson(activeReport)}
                    style={{ padding: '7px 12px', fontSize: 12 }}
                  >
                    <FileJson size={13} /> JSON
                  </button>
                  <button
                    type="button"
                    className="ck-btn-primary"
                    onClick={() => printDeletionReportPdf(activeReport)}
                    style={{ padding: '7px 12px', fontSize: 12 }}
                  >
                    <Printer size={13} /> Print / Save PDF
                  </button>
                </div>
              )}
            </div>

            {/* Records Table */}
            <div style={{ flex: 1, overflow: 'auto', padding: '14px 20px', background: 'var(--ck-canvas)' }}>
              {filteredActiveRows.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 32, color: 'var(--ck-text-dim)', fontSize: 13 }}>No matching records in this report.</div>
              ) : (
                <div className="ck-table-wrap">
                  <table className="ck-table" style={{ fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th>#</th>
                        {activeTable.headers.map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredActiveRows.slice(0, 300).map((row, idx) => (
                        <tr key={idx}>
                          <td className="tabular" style={{ color: 'var(--ck-text-muted)', fontFamily: 'monospace' }}>{idx + 1}</td>
                          {row.map((cell, ci) => (
                            <td key={ci} style={{ color: 'var(--ck-text)', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={String(cell ?? '')}>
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
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '12px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div style={{ position: 'relative', flex: '1 1 200px' }}>
                <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)' }} />
                <input
                  type="text"
                  className="ck-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by item, client, phone, ID, or user…"
                  style={{ padding: '8px 10px 8px 32px', fontSize: 12, background: 'var(--ck-surface)' }}
                />
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="ck-input"
                style={{ width: 'auto', padding: '8px 10px', fontSize: 12, background: 'var(--ck-surface)', fontWeight: 600 }}
              >
                <option value="all">All categories ({reports.length})</option>
                {categoryEntries.map((entry) => (
                  <option key={entry.key} value={entry.key}>{entry.label} ({entry.count})</option>
                ))}
              </select>
              <button
                type="button"
                className="ck-btn-primary"
                disabled={loading}
                onClick={() => load(true)}
                style={{ padding: '8px 12px', fontSize: 12 }}
              >
                <RefreshCw size={13} className={loading ? 'spin' : ''} /> Refresh
              </button>
            </div>

            {/* History List */}
            <div style={{ flex: 1, overflow: 'auto', padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 10, background: 'var(--ck-canvas)' }}>
              {loading && reports.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 40, color: 'var(--ck-text-dim)', fontSize: 13 }}>Loading deletion reports…</div>
              ) : filteredReports.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 44, color: 'var(--ck-text-dim)' }}>
                  <Trash2 size={30} style={{ margin: '0 auto 10px', opacity: 0.35 }} />
                  <div style={{ fontWeight: 700, color: 'var(--ck-text)', fontSize: 14 }}>No deletion reports yet</div>
                  <p style={{ fontSize: 12, marginTop: 4, color: 'var(--ck-text-muted)' }}>Deleted orders, B2B entries, inventory logs, jute bags, issues, and cleared wallets will appear here automatically.</p>
                </div>
              ) : (
                filteredReports.map((r) => {
                  const cat = getCategoryMeta(r.category);
                  return (
                    <div
                      key={r.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setActiveReport(r)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveReport(r);
                        }
                      }}
                      className="ck-bento ck-bento-interactive"
                      style={{
                        borderRadius: 12,
                        padding: '12px 14px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span className={`ck-pill ck-pill-xs ${categoryPillTone(r.category)}`} style={{ textTransform: 'uppercase' }}>
                            {cat.label}
                          </span>
                          <span className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <Clock size={11} /> {fmtIstDateTime(r.createdAtMs)}
                          </span>
                        </div>
                        <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--ck-text)', marginTop: 4 }}>{r.actionLabel}</div>
                        <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                          By <b>{r.deletedBy?.email || r.deletedBy?.name || 'Admin'}</b> · {Number(r.recordCount || 0)} record{Number(r.recordCount || 0) === 1 ? '' : 's'}
                          {r.totalAmount !== null && r.totalAmount !== undefined ? ` · ${fmtInr(r.totalAmount)}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {canExportData && (
                          <button
                            type="button"
                            className="ck-btn-secondary"
                            onClick={(e) => { e.stopPropagation(); downloadDeletionReportCsv(r); }}
                            style={{ padding: '6px 10px', fontSize: 11, borderRadius: 8 }}
                          >
                            <Download size={12} /> CSV
                          </button>
                        )}
                        <button
                          type="button"
                          className="ck-btn-primary"
                          onClick={(e) => { e.stopPropagation(); setActiveReport(r); }}
                          style={{ padding: '6px 10px', fontSize: 11, borderRadius: 8 }}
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
    </div>,
    document.body,
  );
}
