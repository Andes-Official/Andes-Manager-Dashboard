import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Hammer,
  Plus,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  addManagerIssue,
  db,
  maskPhone,
  subscribeManagerIssues,
  updateManagerIssue,
} from '../../firebase';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { downloadCsvFile } from '../../lib/reportExport';
import { formatIst24h, formatIstTime24h } from '../../lib/timeFormat';
import { CockpitSkeleton, RollingNumber, SlidingTabs, StatusPill } from '../ui';
import {
  logOutletActivity,
  toMillisSafe,
  todayIstDay,
} from './outletHelpers';

const OUTLET_ISSUE_TYPES = [
  'Missing Garment',
  'Damage / Stain',
  'Late Return from Kothrud',
  'Bag / Shelf Mismatch',
  'UPI / Billing Issue',
  'Walk-in Complaint',
  'Other',
];

function isOutletIssue(issue, storeId) {
  if (!issue) return false;
  if (issue.storeId && String(issue.storeId).trim() === storeId) return true;
  if (issue.storeType === 'outlet' || issue.scope === 'outlet' || issue.channel === 'outlet') return true;
  const hay = [
    issue.title,
    issue.description,
    issue.issue,
    issue.linkedEntity,
    issue.message,
    issue.area,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(bhugaon|outlet|pickup shelf|kothrud shuttle|counter walk)/.test(hay);
}

function isOutletWorker(worker, storeId) {
  if (!worker) return false;
  if (worker.storeId === storeId || worker.assignedStoreId === storeId) return true;
  if (worker.storeType === 'outlet') return true;
  const hay = [
    worker.role,
    worker.station,
    worker.area,
    worker.location,
    Array.isArray(worker.roles) ? worker.roles.join(' ') : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(bhugaon|outlet|counter)/.test(hay);
}

function computeWorkedMinutes(shift) {
  if (!shift) return 0;
  if (Number(shift.worked_minutes) > 0) return Math.round(Number(shift.worked_minutes));
  const ciMs = toMillisSafe(shift.check_in_at);
  const coMs = toMillisSafe(shift.check_out_at);
  if (!ciMs) return 0;
  const end = coMs || Date.now();
  const totalMins = Math.max(0, Math.round((end - ciMs) / 60000));
  const recordedBreak = Math.max(0, Number(shift.break_minutes || 0));
  const bsMs = toMillisSafe(shift.break_start_at);
  const beMs = toMillisSafe(shift.break_end_at);
  const ongoingBreak = bsMs && !beMs && !coMs ? Math.max(0, Math.round((end - bsMs) / 60000)) : 0;
  return Math.max(0, totalMins - recordedBreak - ongoingBreak);
}

function formatDurationMinutes(mins) {
  if (!mins || mins <= 0) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function OutletIssuesTeamTab({
  activeStore,
  isAdmin = false,
  isDeveloper = false,
  isViewer = false,
  permissions = {},
  user,
  onNavigate,
  section = 'issues',
}) {
  const { notify } = useConsoleNotice();
  const showRawPhone = Boolean(isAdmin || isDeveloper);
  const canExportData = Boolean(isAdmin || isDeveloper || permissions?.canExportData !== false);
  const storeId = activeStore?.id || 'bhugaon-outlet';
  const isComingSoon = Boolean(activeStore?.isComingSoon || activeStore?.status === 'coming_soon');
  const launchDateLabel = activeStore?.launchDateLabel || activeStore?.launchDate || '15 Jan 2027';

  const [view, setView] = useState(section === 'team' ? 'team' : 'issues');

  // Issues state
  const [managerIssues, setManagerIssues] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [issuesLoading, setIssuesLoading] = useState(true);
  const [onlyThisOutletIssues, setOnlyThisOutletIssues] = useState(true);
  const [issueBusyId, setIssueBusyId] = useState('');
  const [logOpen, setLogOpen] = useState(false);

  // New issue form
  const [issueType, setIssueType] = useState(OUTLET_ISSUE_TYPES[0]);
  const [severity, setSeverity] = useState('normal');
  const [custName, setCustName] = useState('');
  const [refCode, setRefCode] = useState('');
  const [description, setDescription] = useState('');
  const [formErr, setFormErr] = useState('');
  const [savingIssue, setSavingIssue] = useState(false);

  useOverlayEscape(logOpen && !savingIssue, () => setLogOpen(false));

  // Team state
  const [workers, setWorkers] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [teamLoading, setTeamLoading] = useState(true);
  const [onlyOutletTeam, setOnlyOutletTeam] = useState(false);

  // Keep synced with sidebar section prop
  useEffect(() => {
    setView(section === 'team' ? 'team' : 'issues');
  }, [section]);

  // Subscribe issues
  useEffect(() => {
    setIssuesLoading(true);
    const unsubs = [
      subscribeManagerIssues(
        (list) => {
          setManagerIssues(list);
          setIssuesLoading(false);
        },
        () => setIssuesLoading(false),
      ),
      onSnapshot(
        query(collection(db, 'normal_complaint'), limit(500)),
        (snap) => {
          const rows = snap.docs.map((d) => ({
            id: d.id,
            _source: 'normal_complaint',
            ...d.data(),
          }));
          rows.sort((a, b) => {
            const bm = toMillisSafe(b.createdAt) || toMillisSafe(b.updatedAt) || toMillisSafe(b.timestamp);
            const am = toMillisSafe(a.createdAt) || toMillisSafe(a.updatedAt) || toMillisSafe(a.timestamp);
            return bm - am;
          });
          setComplaints(rows);
        },
        () => {},
      ),
    ];
    return () => unsubs.forEach((fn) => fn?.());
  }, []);

  // Subscribe team & shifts
  useEffect(() => {
    setTeamLoading(true);
    const today = todayIstDay();
    const unsubs = [
      onSnapshot(
        collection(db, 'salary_workers'),
        (snap) => {
          setWorkers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
          setTeamLoading(false);
        },
        () => setTeamLoading(false),
      ),
      onSnapshot(
        query(collection(db, 'worker_shifts'), where('date', '==', today)),
        (snap) => {
          setShifts(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        },
        () => {},
      ),
    ];
    return () => unsubs.forEach((fn) => fn?.());
  }, []);

  const handleViewChange = (next) => {
    setView(next);
    onNavigate?.(next === 'team' ? 'outlet_team' : 'outlet_issues');
  };

  // Normalized combined issues list
  const combinedIssues = useMemo(() => {
    const mRows = managerIssues.map((it) => ({
      id: it.id,
      _source: 'manager_issues',
      title: it.title || it.issueType || 'Issue',
      description: it.description || '',
      linkedEntity: it.linkedEntity || '',
      issueType: it.issueType || 'General',
      severity: String(it.severity || 'normal').toLowerCase(),
      status: String(it.status || 'pending').toLowerCase(),
      escalatedToPlant: Boolean(it.escalatedToPlant || it.escalatedToStoreId === 'kothrud-dark-store' || it.status === 'escalated'),
      createdMs: it.createdAtDate?.getTime?.() || toMillisSafe(it.createdAt) || 0,
      raw: it,
    }));
    const cRows = complaints.map((c) => ({
      id: c.id,
      _source: 'normal_complaint',
      title: c.subject || c.issueType || c.category || 'Customer Complaint',
      description: c.description || c.message || c.complaint || '',
      linkedEntity: c.userName || c.customerName || c.orderId || '',
      issueType: c.issueType || c.category || 'Complaint',
      severity: String(c.severity || 'normal').toLowerCase(),
      status: String(c.status || 'open').toLowerCase(),
      escalatedToPlant: Boolean(c.escalatedToPlant),
      createdMs: toMillisSafe(c.createdAt) || toMillisSafe(c.timestamp) || toMillisSafe(c.updatedAt) || 0,
      raw: c,
    }));
    const merged = [...mRows, ...cRows].sort((a, b) => b.createdMs - a.createdMs);
    if (!onlyThisOutletIssues) return merged;
    return merged.filter((item) => isOutletIssue(item.raw, storeId));
  }, [managerIssues, complaints, onlyThisOutletIssues, storeId]);

  const handleLogIssue = async (e) => {
    e.preventDefault();
    if (isViewer || savingIssue) return;
    setFormErr('');
    if (!description.trim()) {
      setFormErr('Please describe the walk-in issue.');
      return;
    }
    const linked = [custName.trim(), refCode.trim() ? `Ref ${refCode.trim()}` : ''].filter(Boolean).join(' · ') || 'Walk-in Counter';
    setSavingIssue(true);
    try {
      await addManagerIssue({
        scope: 'outlet',
        storeId,
        storeType: 'outlet',
        channel: 'outlet',
        linkedEntity: linked,
        issueType,
        severity,
        title: `${issueType} — ${linked}`,
        description: description.trim(),
        status: 'open',
      });
      setLogOpen(false);
      setCustName('');
      setRefCode('');
      setDescription('');
      setSeverity('normal');
      notify.success('Walk-in issue logged', { message: `${issueType} — ${linked}` });
    } catch (err) {
      setFormErr(err?.message || 'Failed to log issue.');
      notify.error(err, { action: 'outlet_issues.log', title: 'Failed to log issue' });
    } finally {
      setSavingIssue(false);
    }
  };

  const handleEscalateToKothrud = async (item) => {
    if (isViewer || !item || issueBusyId) return;
    setIssueBusyId(item.id);
    try {
      const nowIso = new Date().toISOString();
      if (item._source === 'manager_issues') {
        await updateManagerIssue(item.id, {
          status: 'escalated',
          escalatedToPlant: true,
          escalatedToStoreId: 'kothrud-dark-store',
          escalatedFromStoreId: storeId,
          escalatedAt: nowIso,
          escalatedBy: user?.email || '',
        });
      } else {
        await addManagerIssue({
          scope: 'outlet',
          storeId,
          storeType: 'outlet',
          channel: 'outlet',
          sourceComplaintId: item.id,
          linkedEntity: item.linkedEntity || item.id,
          issueType: item.issueType,
          severity: item.severity === 'normal' ? 'high' : item.severity,
          title: `[Escalated] ${item.title}`,
          description: item.description,
          status: 'escalated',
          escalatedToPlant: true,
          escalatedToStoreId: 'kothrud-dark-store',
          escalatedFromStoreId: storeId,
          escalatedAt: nowIso,
          escalatedBy: user?.email || '',
        });
      }
      logOutletActivity('outlet_issue_escalated', `Escalated "${item.title}" to Kothrud Plant`, {
        storeId,
        issueId: item.id,
      });
      notify.warn('Escalated to Kothrud Plant', { message: item.title });
    } catch (err) {
      notify.error(err, { action: 'outlet_issues.escalate', title: 'Escalation failed' });
    } finally {
      setIssueBusyId('');
    }
  };

  const handleResolveIssue = async (item) => {
    if (isViewer || !item || item._source !== 'manager_issues' || issueBusyId) return;
    setIssueBusyId(item.id);
    try {
      await updateManagerIssue(item.id, {
        status: 'resolved',
        resolvedAt: new Date().toISOString(),
        resolvedBy: user?.email || '',
      });
      notify.success('Issue resolved', { message: item.title });
    } catch (err) {
      notify.error(err, { action: 'outlet_issues.resolve', title: 'Could not resolve issue' });
    } finally {
      setIssueBusyId('');
    }
  };

  // Team roster merged with today's shifts
  const shiftByWorker = useMemo(() => {
    const m = new Map();
    for (const s of shifts) {
      if (s.workerId) m.set(s.workerId, s);
    }
    return m;
  }, [shifts]);

  const rosterRows = useMemo(() => {
    const activeWorkers = workers.filter((w) => w.is_active !== false);
    const base = onlyOutletTeam ? activeWorkers.filter((w) => isOutletWorker(w, storeId)) : activeWorkers;
    return base
      .map((w) => {
        const sh = shiftByWorker.get(w.id) || null;
        const st = String(sh?.status || '').toLowerCase();
        const checkedOut = st === 'checked_out' || Boolean(sh?.check_out_at && st !== 'reopened' && st !== 'between_blocks');
        const onBreak = Boolean(sh?.break_start_at && !sh?.break_end_at && !checkedOut);
        const onShift = Boolean(sh?.check_in_at && !checkedOut && !onBreak);
        const shiftLabel = !sh
          ? 'Off Shift'
          : checkedOut
            ? 'Checked Out'
            : onBreak
              ? 'On Break'
              : onShift
                ? 'On Shift'
                : 'Scheduled';
        const shiftTone = !sh
          ? 'neutral'
          : checkedOut
            ? 'blue'
            : onBreak
              ? 'warn'
              : onShift
                ? 'ok'
                : 'sky';
        return {
          id: w.id,
          name: w.name || w.fullName || 'Staff Member',
          role: w.role || w.station || (isOutletWorker(w, storeId) ? 'Counter Staff' : 'Store Staff'),
          rawPhone: w.phone || w.mobile || w.phoneNumber || '',
          shift: sh,
          shiftLabel,
          shiftTone,
          onShift,
          checkedOut,
          workedMinutes: computeWorkedMinutes(sh),
          isOutletTagged: isOutletWorker(w, storeId),
        };
      })
      .sort((a, b) => (b.onShift ? 1 : 0) - (a.onShift ? 1 : 0) || a.name.localeCompare(b.name));
  }, [workers, shiftByWorker, onlyOutletTeam, storeId]);

  const teamStats = useMemo(() => ({
    onShiftNow: rosterRows.filter((r) => r.onShift).length,
    checkedOut: rosterRows.filter((r) => r.checkedOut).length,
    totalRoster: rosterRows.length,
    shiftsLogged: rosterRows.filter((r) => Boolean(r.shift)).length,
  }), [rosterRows]);

  const handleExportEodCsv = () => {
    if (!canExportData) return;
    const today = todayIstDay();
    const header = ['Date (IST)', 'Store', 'Staff Name', 'Role', 'Phone', 'Shift Status', 'Check-in', 'Check-out', 'Worked'];
    const rows = rosterRows.map((r) => [
      today,
      activeStore?.label || 'Bhugaon · Outlet',
      r.name,
      r.role,
      r.rawPhone ? maskPhone(r.rawPhone, showRawPhone) : '',
      r.shiftLabel,
      r.shift?.check_in_at ? formatIstTime24h(r.shift.check_in_at) : '',
      r.shift?.check_out_at ? formatIstTime24h(r.shift.check_out_at) : '',
      formatDurationMinutes(r.workedMinutes),
    ]);
    downloadCsvFile(`outlet-eod-shifts-${storeId}-${today}.csv`, [header, ...rows]);
    logOutletActivity('outlet_eod_csv_exported', `Exported EOD counter shift CSV (${rows.length} rows)`, { storeId });
    notify.success('EOD Shift CSV exported', { message: `${rows.length} row(s) downloaded.` });
  };

  const tabs = [
    { id: 'issues', label: 'Outlet Issues', icon: AlertCircle, count: combinedIssues.length },
    { id: 'team', label: 'Counter Team', icon: Users, count: rosterRows.length },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {isComingSoon && (
        <div
          className="ck-bento"
          style={{
            padding: '12px 15px',
            borderColor: 'var(--ck-warn-border)',
            background: 'var(--ck-warn-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Hammer size={16} style={{ color: 'var(--ck-warn)', flexShrink: 0 }} />
            <div style={{ fontSize: 12.5, color: 'var(--ck-text)', lineHeight: 1.4 }}>
              <strong>{activeStore?.shortLabel || 'Bhugaon'} Outlet · Under works · Launching {launchDateLabel}</strong>
              <span style={{ color: 'var(--ck-text-dim)', marginLeft: 8 }}>
                Pre-launch view — 0 live Bhugaon counter orders (zero Kothrud leakage). Issue escalation &amp; roster tools ready.
              </span>
            </div>
          </div>
          <span className="ck-pill ck-pill-xs ck-pill-warn">Pre-Launch</span>
        </div>
      )}

      {/* Top SlidingTabs switcher */}
      <div className="ck-bento" style={{ padding: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <SlidingTabs
          tabs={tabs}
          activeId={view}
          onChange={handleViewChange}
          layoutId="outlet-issues-team-tabs"
        />
        {view === 'issues' ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ fontSize: 12 }}
              onClick={() => setOnlyThisOutletIssues((v) => !v)}
            >
              {onlyThisOutletIssues ? 'Showing: This Outlet' : 'Showing: All Issues'}
            </button>
            {!isViewer && (
              <button type="button" className="ck-btn-primary" onClick={() => setLogOpen(true)}>
                <Plus size={15} />
                <span>Log Walk-in Issue</span>
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ fontSize: 12 }}
              onClick={() => setOnlyOutletTeam((v) => !v)}
            >
              {onlyOutletTeam ? 'Filter: Outlet Only' : 'Filter: All Staff'}
            </button>
            {canExportData && (
              <button type="button" className="ck-btn-primary" onClick={handleExportEodCsv} disabled={rosterRows.length === 0}>
                <Download size={14} />
                <span>Export EOD Shift CSV</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* ISSUES VIEW */}
      {view === 'issues' && (
        issuesLoading ? (
          <CockpitSkeleton variant="cards" rows={4} />
        ) : combinedIssues.length === 0 ? (
          <div className="ck-bento" style={{ padding: '40px 20px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <span className="ck-store-icon" style={{ width: 40, height: 40 }}>
              <CheckCircle2 size={18} />
            </span>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              No outlet issues reported
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)' }}>
              {onlyThisOutletIssues
                ? 'Switch to "All Issues" to review general complaints, or log a new walk-in issue.'
                : 'No issues found.'}
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {combinedIssues.map((item) => {
              const busy = issueBusyId === item.id;
              const isResolved = item.status === 'resolved';
              return (
                <div
                  key={`${item._source}-${item.id}`}
                  className="ck-bento"
                  style={{ padding: 15, display: 'flex', flexDirection: 'column', gap: 9 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)' }}>{item.title}</div>
                      <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                        {item.linkedEntity || 'Counter'} · {item.createdMs ? formatIst24h(item.createdMs) : 'Just now'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <StatusPill
                        tone={item.severity === 'critical' ? 'danger' : item.severity === 'high' ? 'warn' : 'blue'}
                        label={item.severity === 'critical' ? 'Critical' : item.severity === 'high' ? 'High' : 'Normal'}
                        size="xs"
                      />
                      <StatusPill
                        tone={isResolved ? 'ok' : item.escalatedToPlant ? 'danger' : 'warn'}
                        status={item.status}
                        label={item.escalatedToPlant && !isResolved ? 'Escalated to Kothrud' : undefined}
                        size="xs"
                      />
                    </div>
                  </div>

                  {item.description && (
                    <div style={{ fontSize: 12.5, color: 'var(--ck-text-dim)', lineHeight: 1.45 }}>
                      {item.description}
                    </div>
                  )}

                  {!isResolved && !isViewer && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid var(--ck-border)' }}>
                      {!item.escalatedToPlant && (
                        <button
                          type="button"
                          className="ck-btn-secondary"
                          disabled={busy}
                          onClick={() => handleEscalateToKothrud(item)}
                          style={{ fontSize: 12, padding: '6px 11px', borderColor: 'var(--ck-danger-border)', color: 'var(--ck-danger)' }}
                        >
                          <ArrowUpRight size={13} />
                          Escalate to Kothrud Plant
                        </button>
                      )}
                      {item._source === 'manager_issues' && (
                        <button
                          type="button"
                          className="ck-btn-ghost"
                          disabled={busy}
                          onClick={() => handleResolveIssue(item)}
                          style={{ fontSize: 12, padding: '6px 11px', color: 'var(--ck-ok)' }}
                        >
                          <CheckCircle2 size={13} />
                          Mark Resolved
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}

      {/* COUNTER TEAM VIEW */}
      {view === 'team' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>On Shift Now</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--ck-accent-2)', marginTop: 4 }}>
                <RollingNumber value={teamStats.onShiftNow} />
              </div>
            </div>
            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>Checked Out</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--ck-text)', marginTop: 4 }}>
                <RollingNumber value={teamStats.checkedOut} />
              </div>
            </div>
            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>Roster Shown</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--ck-text)', marginTop: 4 }}>
                <RollingNumber value={teamStats.totalRoster} />
              </div>
            </div>
            <div className="ck-bento" style={{ padding: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>Shifts Today</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--ck-text)', marginTop: 4 }}>
                <RollingNumber value={teamStats.shiftsLogged} />
              </div>
            </div>
          </div>

          {teamLoading ? (
            <CockpitSkeleton variant="table" rows={5} />
          ) : rosterRows.length === 0 ? (
            <div className="ck-bento" style={{ padding: '36px 20px', textAlign: 'center', fontSize: 13, color: 'var(--ck-text-dim)' }}>
              No counter staff found under this filter. Toggle to &ldquo;All Staff&rdquo; to inspect full staff shifts.
            </div>
          ) : (
            <div className="ck-table-wrap">
              <table className="ck-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Role / Station</th>
                    <th>Phone</th>
                    <th>Status</th>
                    <th>Check-in</th>
                    <th>Check-out</th>
                    <th style={{ textAlign: 'right' }}>Worked</th>
                  </tr>
                </thead>
                <tbody>
                  {rosterRows.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--ck-text)' }}>{r.name}</div>
                        {r.isOutletTagged && (
                          <span style={{ fontSize: 10.5, color: 'var(--ck-accent-2)', fontWeight: 600 }}>Outlet Tagged</span>
                        )}
                      </td>
                      <td style={{ color: 'var(--ck-text-dim)' }}>{r.role}</td>
                      <td className="tabular" style={{ color: 'var(--ck-text-dim)' }}>
                        {r.rawPhone ? maskPhone(r.rawPhone, showRawPhone) : '—'}
                      </td>
                      <td>
                        <StatusPill tone={r.shiftTone} label={r.shiftLabel} size="xs" />
                      </td>
                      <td className="tabular">{r.shift?.check_in_at ? formatIstTime24h(r.shift.check_in_at) : '—'}</td>
                      <td className="tabular">{r.shift?.check_out_at ? formatIstTime24h(r.shift.check_out_at) : '—'}</td>
                      <td className="tabular" style={{ textAlign: 'right', fontWeight: 700 }}>
                        {formatDurationMinutes(r.workedMinutes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* + Log Walk-in Issue Modal */}
      {logOpen && !isViewer && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9700 }} role="dialog" aria-modal="true" aria-label="Log walk-in issue">
          <div className="ck-overlay" onClick={() => !savingIssue && setLogOpen(false)} />
          <div className="ck-modal-card" style={{ maxWidth: 460 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '15px 18px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>Log Walk-in Issue</div>
                <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{activeStore?.label || 'Bhugaon · Outlet'}</div>
              </div>
              <button type="button" className="ck-icon-btn" onClick={() => setLogOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleLogIssue} style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Issue Type
                  </label>
                  <select className="ck-input" value={issueType} onChange={(e) => setIssueType(e.target.value)}>
                    {OUTLET_ISSUE_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Severity
                  </label>
                  <select className="ck-input" value={severity} onChange={(e) => setSeverity(e.target.value)}>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Customer Name
                  </label>
                  <input className="ck-input" placeholder="e.g. Rohan Joshi" value={custName} onChange={(e) => setCustName(e.target.value)} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                    Order # / Bag QR
                  </label>
                  <input className="ck-input tabular" placeholder="#123456 / A7K2" value={refCode} onChange={(e) => setRefCode(e.target.value)} />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', marginBottom: 4, textTransform: 'uppercase' }}>
                  Description *
                </label>
                <textarea
                  className="ck-input"
                  rows={3}
                  required
                  placeholder="Describe the garment, transfer, or counter complaint…"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  style={{ resize: 'vertical' }}
                />
              </div>

              {formErr && (
                <div style={{ padding: '8px 10px', borderRadius: 9, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
                  {formErr}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" disabled={savingIssue} onClick={() => setLogOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="ck-btn-primary" disabled={savingIssue}>
                  {savingIssue ? 'Saving…' : 'Submit Issue'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
