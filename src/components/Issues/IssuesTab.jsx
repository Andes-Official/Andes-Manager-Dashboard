import React, { useDeferredValue, useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  Plus, Camera, Image as ImageIcon, Trash2, CheckCircle2,
  Building2, Users, ExternalLink, X, Loader2, Edit2, Search
} from 'lucide-react';
import {
  subscribeManagerIssues, subscribeCustomerComplaints, addManagerIssue, updateManagerIssue, deleteManagerIssue, uploadIssuePhoto, db,
} from '../../firebase';
import { useOverlayEscape } from '../../lib/overlayStack';
import { Sheet, EmptyState } from '../Ops/shared';
import { ConfirmDeleteModal, MetricFormulaEye, RollingNumber, StatusPill } from '../ui';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { useOpsNavigation } from '../../context/OpsNavigationContext';

const B2B_ISSUE_TYPES = [
  'Missing Clothes',
  'Damaged / Torn Clothes',
  'Wrong Clothes Delivered',
  'Late Delivery / Pickup',
  'Weight Dispute',
  'Quality Issue',
  'Billing / Rate Dispute',
  'Staff / Driver Behaviour',
  'Other',
];

const B2C_ISSUE_TYPES = [
  'Missing Items',
  'Damage',
  'Late Delivery',
  'Late Pickup',
  'Stain / Wash Quality Issue',
  'Payment / Billing Issue',
  'Wrong Delivery',
  'Rider Behaviour',
  'Other',
];

function normalizeComplaintDate(raw) {
  if (!raw) return '';
  let ms = 0;
  if (typeof raw?.toMillis === 'function') ms = raw.toMillis();
  else if (typeof raw?.toDate === 'function') ms = raw.toDate().getTime();
  else if (typeof raw?.seconds === 'number') ms = raw.seconds * 1000;
  else if (typeof raw === 'number') ms = raw < 1e12 ? raw * 1000 : raw;
  else ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function normalizeCustomerComplaint(docItem) {
  const rawStatus = String(docItem.status || docItem.resolveStatus || '').toLowerCase().trim();
  const isResolved = docItem.resolved === true || rawStatus === 'resolved' || rawStatus === 'closed';
  const rawSev = String(docItem.severity || docItem.priority || 'normal').toLowerCase().trim();
  const severity = rawSev === 'critical' || rawSev === 'urgent' ? 'critical' : rawSev === 'high' ? 'high' : 'normal';
  const custName = String(docItem.userName || docItem.customerName || docItem.name || '').trim();
  const rawOrderNo = String(docItem.globalOrderNumber || docItem.orderNumber || docItem.orderNo || '').trim().replace(/^#/, '');
  const isCleanOrderNo = Boolean(rawOrderNo && (/^\d{1,10}$/.test(rawOrderNo)));
  const orderNo = isCleanOrderNo ? rawOrderNo : '';
  const refCode = !isCleanOrderNo && rawOrderNo ? rawOrderNo : '';
  const linkedEntity = custName
    ? `${custName}${orderNo ? ` (Order #${orderNo})` : (refCode ? ` (Ref ${refCode})` : '')}`
    : (orderNo ? `Order #${orderNo}` : (refCode ? `Ref ${refCode}` : 'Customer'));
  const photoUrl = docItem.photoUrl || docItem.imageUrl || (Array.isArray(docItem.photoUrls) ? docItem.photoUrls[0] : '') || (Array.isArray(docItem.images) ? docItem.images[0] : '') || '';
  return {
    ...docItem,
    sourceType: 'customer_complaint',
    scope: 'b2c',
    status: isResolved ? 'resolved' : (rawStatus === 'checking' || rawStatus === 'in_progress' ? 'checking' : 'pending'),
    severity,
    linkedEntity,
    issueType: String(docItem.category || docItem.issueType || docItem.subject || docItem.type || 'Customer Complaint').trim(),
    description: String(docItem.description || docItem.complaint || docItem.message || docItem.reason || '').trim(),
    date: docItem.date || normalizeComplaintDate(docItem.createdAt || docItem.updatedAt || docItem.timestamp) || '',
    reportedBy: docItem.reportedBy || docItem.userEmail || 'Customer App',
    photoUrl,
    orderId: docItem.orderId || docItem.order_id || '',
    userId: docItem.userId || docItem.uid || '',
    phone: docItem.phone || docItem.userMobile || docItem.mobile || '',
  };
}

export default function IssuesTab({ clients = [], canDelete = false, permissions = {}, isAdmin = false, isViewer = false }) {
  const { notify } = useConsoleNotice();
  const { openCustomer, openOrderEditor, openOrderInAllOrders } = useOpsNavigation();
  const allowDelete = Boolean(!isViewer && (isAdmin || permissions?.canDelete || canDelete));
  const [opsIssues, setOpsIssues] = useState([]);
  const [customerComplaints, setCustomerComplaints] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sourceFilter, setSourceFilter] = useState('all'); // 'all' | 'ops' | 'customer'
  const [filter, setFilter] = useState('all'); // 'all' | 'b2b' | 'b2c' | 'pending' | 'critical' | 'resolved'
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [reporting, setReporting] = useState(false);
  const [viewingPhoto, setViewingPhoto] = useState(null);
  const [busyIssueIds, setBusyIssueIds] = useState(() => new Set());
  useOverlayEscape(Boolean(viewingPhoto), () => setViewingPhoto(null));

  // Form State (New Issue)
  const [scope, setScope] = useState('b2b');
  const [clientName, setClientName] = useState(clients[0] || '');
  const [customClient, setCustomClient] = useState('');
  const [b2cCustomer, setB2cCustomer] = useState('');
  const [b2cOrderNo, setB2cOrderNo] = useState('');
  const [issueType, setIssueType] = useState('Missing Clothes');
  const [severity, setSeverity] = useState('normal');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const photoPreviewRef = useRef('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Edit Issue State
  const [editingIssue, setEditingIssue] = useState(null);
  const [editScope, setEditScope] = useState('b2b');
  const [editClientName, setEditClientName] = useState('');
  const [editCustomClient, setEditCustomClient] = useState('');
  const [editB2cCustomer, setEditB2cCustomer] = useState('');
  const [editB2cOrderNo, setEditB2cOrderNo] = useState('');
  const [editIssueType, setEditIssueType] = useState('Missing Clothes');
  const [editSeverity, setEditSeverity] = useState('normal');
  const [editStatus, setEditStatus] = useState('pending');
  const [editDescription, setEditDescription] = useState('');
  const [editPhotoFile, setEditPhotoFile] = useState(null);
  const [editPhotoPreview, setEditPhotoPreview] = useState('');
  const editPhotoPreviewRef = useRef('');
  const [editExistingPhotoUrl, setEditExistingPhotoUrl] = useState('');

  useEffect(() => { photoPreviewRef.current = photoPreview; }, [photoPreview]);
  useEffect(() => { editPhotoPreviewRef.current = editPhotoPreview; }, [editPhotoPreview]);
  useEffect(() => () => {
    if (photoPreviewRef.current?.startsWith('blob:')) URL.revokeObjectURL(photoPreviewRef.current);
    if (editPhotoPreviewRef.current?.startsWith('blob:')) URL.revokeObjectURL(editPhotoPreviewRef.current);
  }, []);

  // Delete Confirm State
  const [deleteConfirmIssue, setDeleteConfirmIssue] = useState(null);

  // Subscribe to live manager issues + customer complaints
  useEffect(() => {
    setLoading(true);
    let opsDone = false;
    let complaintsDone = false;
    const markDone = () => {
      if (opsDone && complaintsDone) setLoading(false);
    };
    const unsubOps = subscribeManagerIssues(
      (list) => {
        setOpsIssues((list || []).map((item) => ({ ...item, sourceType: 'manager_issue' })));
        opsDone = true;
        markDone();
      },
      (err) => {
        console.error('Error fetching manager issues:', err);
        opsDone = true;
        markDone();
      },
    );
    const unsubComplaints = subscribeCustomerComplaints(
      (list) => {
        setCustomerComplaints((list || []).map(normalizeCustomerComplaint));
        complaintsDone = true;
        markDone();
      },
      (err) => {
        console.error('Error fetching customer complaints:', err);
        complaintsDone = true;
        markDone();
      },
      200,
    );
    return () => {
      unsubOps();
      unsubComplaints();
    };
  }, []);

  const allCombinedIssues = useMemo(
    () => [...opsIssues, ...customerComplaints],
    [opsIssues, customerComplaints],
  );

  const issues = useMemo(() => {
    if (sourceFilter === 'ops') return opsIssues;
    if (sourceFilter === 'customer') return customerComplaints;
    return allCombinedIssues;
  }, [sourceFilter, opsIssues, customerComplaints, allCombinedIssues]);

  // Update default issueType when scope changes
  useEffect(() => {
    if (scope === 'b2b') {
      setIssueType(B2B_ISSUE_TYPES[0]);
    } else {
      setIssueType(B2C_ISSUE_TYPES[0]);
    }
  }, [scope]);

  // Keep default B2B client populated once clients finish loading
  useEffect(() => {
    if (!clientName && clients.length > 0) {
      setClientName(clients[0]);
    }
  }, [clients, clientName]);

  // Handle Photo Select
  const handlePhotoSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose a valid image file (PNG, JPG, WebP).');
      return;
    }
    if (photoPreview && photoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(photoPreview);
    }
    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
    setError('');
  };

  const removePhoto = () => {
    if (photoPreview && photoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(photoPreview);
    }
    setPhotoFile(null);
    setPhotoPreview('');
  };

  // Submit Issue
  const handleCreateIssue = async (e) => {
    e.preventDefault();
    setError('');

    const linked = scope === 'b2b'
      ? (clientName === 'other' ? customClient.trim() : clientName).trim()
      : b2cCustomer.trim() + (b2cOrderNo.trim() ? ` (Order #${b2cOrderNo.trim()})` : '');

    if (scope === 'b2b' && !linked) {
      setError('Please select or specify the B2B Client/Hostel name.');
      return;
    }
    if (scope === 'b2c' && !b2cCustomer.trim()) {
      setError('Please provide Customer Name or Order ID for the B2C issue.');
      return;
    }
    if (!description.trim()) {
      setError('Please describe the issue faced.');
      return;
    }

    setSubmitting(true);
    try {
      let photoUrl = '';
      if (photoFile) {
        const uploadRes = await uploadIssuePhoto(photoFile);
        photoUrl = uploadRes.url;
      }

      await addManagerIssue({
        scope,
        linkedEntity: linked,
        issueType,
        severity,
        title: title.trim() || `${issueType} - ${linked}`,
        description: description.trim(),
        photoUrl,
        photoUrls: photoUrl ? [photoUrl] : [],
      });

      // Reset form
      setReporting(false);
      setTitle('');
      setDescription('');
      setPhotoFile(null);
      setPhotoPreview('');
      setB2cCustomer('');
      setB2cOrderNo('');
    } catch (err) {
      console.error('Failed to create issue:', err);
      setError(err.message || 'Failed to report issue. Please try again.');
    }
    setSubmitting(false);
  };

  // Quick Resolve Toggle
  const handleToggleResolve = async (issue) => {
    if (isViewer || busyIssueIds.has(issue.id)) return;
    setBusyIssueIds((prev) => new Set(prev).add(issue.id));
    const nextStatus = issue.status === 'resolved' ? 'pending' : 'resolved';
    try {
      if (issue.sourceType === 'customer_complaint') {
        await updateDoc(doc(db, 'normal_complaint', issue.id), {
          status: nextStatus === 'resolved' ? 'Resolved' : 'Pending',
          resolved: nextStatus === 'resolved',
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateManagerIssue(issue.id, {
          status: nextStatus,
          resolveStatus: nextStatus === 'resolved' ? 'Resolved' : 'Unresolved',
        });
      }
    } catch (err) {
      console.error('Failed to update issue status:', err);
      notify.error(err, { title: 'Could not update issue status', action: 'IssuesTab.handleToggleResolve' });
    } finally {
      setBusyIssueIds((prev) => {
        const next = new Set(prev);
        next.delete(issue.id);
        return next;
      });
    }
  };

  // Open Edit Modal
  const openEditModal = (issue) => {
    setEditingIssue(issue);
    setEditScope(issue.scope || 'b2b');

    if (issue.scope === 'b2b') {
      const isKnownClient = clients.includes(issue.linkedEntity);
      if (isKnownClient) {
        setEditClientName(issue.linkedEntity);
        setEditCustomClient('');
      } else {
        setEditClientName('other');
        setEditCustomClient(issue.linkedEntity || '');
      }
      setEditB2cCustomer('');
      setEditB2cOrderNo('');
    } else {
      setEditClientName(clients[0] || '');
      setEditCustomClient('');
      const match = (issue.linkedEntity || '').match(/^(.*?)\s*\(Order #([^)]+)\)$/);
      if (match) {
        setEditB2cCustomer(match[1]);
        setEditB2cOrderNo(match[2]);
      } else {
        setEditB2cCustomer(issue.linkedEntity || '');
        setEditB2cOrderNo('');
      }
    }

    setEditIssueType(issue.issueType || (issue.scope === 'b2b' ? B2B_ISSUE_TYPES[0] : B2C_ISSUE_TYPES[0]));
    setEditSeverity(issue.severity || 'normal');
    setEditStatus(issue.status || 'pending');
    setEditDescription(issue.description || '');
    const currentPhoto = issue.photoUrl || (issue.photoUrls && issue.photoUrls[0]) || '';
    setEditExistingPhotoUrl(currentPhoto);
    setEditPhotoPreview(currentPhoto);
    setEditPhotoFile(null);
    setError('');
  };

  // Handle Photo Select in Edit Mode
  const handleEditPhotoSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose a valid image file (PNG, JPG, WebP).');
      return;
    }
    if (editPhotoPreview && editPhotoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(editPhotoPreview);
    }
    setEditPhotoFile(file);
    setEditPhotoPreview(URL.createObjectURL(file));
    setError('');
  };

  const removeEditPhoto = () => {
    if (editPhotoPreview && editPhotoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(editPhotoPreview);
    }
    setEditPhotoFile(null);
    setEditPhotoPreview('');
    setEditExistingPhotoUrl('');
  };

  // Submit Update Issue
  const handleUpdateIssue = async (e) => {
    e.preventDefault();
    setError('');

    const linked = editScope === 'b2b'
      ? (editClientName === 'other' ? editCustomClient.trim() : editClientName).trim()
      : editB2cCustomer.trim() + (editB2cOrderNo.trim() ? ` (Order #${editB2cOrderNo.trim()})` : '');

    if (editScope === 'b2b' && !linked) {
      setError('Please select or specify the B2B Client/Hostel name.');
      return;
    }
    if (editScope === 'b2c' && !editB2cCustomer.trim()) {
      setError('Please provide Customer Name or Order ID for the B2C issue.');
      return;
    }
    if (!editDescription.trim()) {
      setError('Please describe the issue faced.');
      return;
    }

    setSubmitting(true);
    try {
      let photoUrl = editExistingPhotoUrl;
      if (editPhotoFile) {
        const uploadRes = await uploadIssuePhoto(editPhotoFile);
        photoUrl = uploadRes.url;
      } else if (!editPhotoPreview) {
        photoUrl = '';
      }

      await updateManagerIssue(editingIssue.id, {
        scope: editScope,
        linkedEntity: linked,
        issueType: editIssueType,
        severity: editSeverity,
        status: editStatus,
        resolveStatus: editStatus === 'resolved' ? 'Resolved' : 'Unresolved',
        title: `${editIssueType} - ${linked}`,
        description: editDescription.trim(),
        photoUrl,
        photoUrls: photoUrl ? [photoUrl] : [],
      });

      setEditingIssue(null);
    } catch (err) {
      console.error('Failed to update issue:', err);
      setError(err.message || 'Failed to update issue. Please try again.');
    }
    setSubmitting(false);
  };

  // Metrics (single pass)
  const metrics = useMemo(() => {
    let pending = 0;
    let critical = 0;
    let resolved = 0;
    let b2b = 0;
    let b2c = 0;
    for (let i = 0; i < issues.length; i += 1) {
      const item = issues[i];
      if (item.scope === 'b2b') b2b += 1;
      else if (item.scope === 'b2c') b2c += 1;
      if (item.status === 'resolved') {
        resolved += 1;
      } else {
        pending += 1;
        if (item.severity === 'critical' || item.severity === 'high') critical += 1;
      }
    }
    return { total: issues.length, pending, critical, resolved, b2b, b2c };
  }, [issues]);

  // Filtered List
  const filteredIssues = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return issues.filter((item) => {
      if (filter === 'b2b' && item.scope !== 'b2b') return false;
      if (filter === 'b2c' && item.scope !== 'b2c') return false;
      if (filter === 'pending' && item.status === 'resolved') return false;
      if (filter === 'critical' && !((item.severity === 'critical' || item.severity === 'high') && item.status !== 'resolved')) return false;
      if (filter === 'resolved' && item.status !== 'resolved') return false;
      if (!q) return true;
      const hay = `${item.linkedEntity || ''} ${item.issueType || ''} ${item.title || ''} ${item.description || ''} ${item.reportedBy || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [issues, filter, deferredSearchQuery]);

  return (
    <div className="issues-container" style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {/* 1. Flat Hairline 4-Cell Scoreboard */}
      <div
        className="ck-bento"
        style={{
          padding: 0,
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: 1,
          background: 'var(--ck-border)',
        }}
      >
        {[
          { id: 'all', label: 'Total Issues', value: metrics.total, sub: 'B2B & B2C ops', color: 'var(--ck-text)' },
          { id: 'pending', label: 'Pending Action', value: metrics.pending, sub: 'Awaiting resolution', color: metrics.pending > 0 ? 'var(--ck-warn)' : 'var(--ck-text-dim)' },
          { id: 'critical', label: 'Critical / High', value: metrics.critical, sub: 'Immediate review', color: metrics.critical > 0 ? 'var(--ck-danger)' : 'var(--ck-text-dim)' },
          { id: 'resolved', label: 'Resolved', value: metrics.resolved, sub: 'Closed & settled', color: 'var(--ck-ok)' },
        ].map((k) => (
          <div
            key={k.label}
            role="button"
            tabIndex={0}
            aria-pressed={filter === k.id}
            onClick={() => setFilter(k.id)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setFilter(k.id);
              }
            }}
            style={{
              textAlign: 'left',
              padding: '13px 16px',
              border: 'none',
              borderBottom: `2px solid ${filter === k.id ? 'var(--ck-accent)' : 'transparent'}`,
              background: filter === k.id ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>{k.label}</div>
              {k.id === 'all' && (
                <MetricFormulaEye
                  title="Operational Issues & Customer Complaints"
                  formula="manager_issues + normal_complaint (sorted newest-first)"
                  algorithm="Tracks B2B & B2C ops issues alongside live customer complaints from the Customer App with photo proof and order links."
                />
              )}
            </div>
            <div className="tabular" style={{ fontSize: 22, fontWeight: 700, color: k.color, marginTop: 4 }}><RollingNumber value={k.value} /></div>
            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* 2. Clean Filter Bar + Search + Report Button */}
      <div className="ck-surface" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 12px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <div
            style={{
              display: 'inline-flex',
              flexWrap: 'wrap',
              gap: 3,
              padding: 3,
              borderRadius: 10,
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
            }}
          >
            {[
              { id: 'all', label: `All Issues (${allCombinedIssues.length})` },
              { id: 'ops', label: `Ops Issues (${opsIssues.length})` },
              { id: 'customer', label: `Customer Complaints (${customerComplaints.length})` },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSourceFilter(s.id)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 12,
                  background: sourceFilter === s.id ? 'var(--ck-accent-soft)' : 'transparent',
                  color: sourceFilter === s.id ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                  fontWeight: sourceFilter === s.id ? 700 : 500,
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: 'inline-flex',
              flexWrap: 'wrap',
              gap: 3,
              padding: 3,
              borderRadius: 10,
              background: 'var(--ck-surface-2)',
              border: '1px solid var(--ck-border)',
            }}
          >
            {[
              { id: 'all', label: `All (${metrics.total})` },
              { id: 'pending', label: `Pending (${metrics.pending})` },
              { id: 'critical', label: `Critical (${metrics.critical})` },
              { id: 'b2b', label: `B2B (${metrics.b2b})` },
              { id: 'b2c', label: `B2C (${metrics.b2c})` },
              { id: 'resolved', label: `Resolved (${metrics.resolved})` },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 12,
                  background: filter === f.id ? 'var(--ck-surface)' : 'transparent',
                  color: filter === f.id ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                  fontWeight: filter === f.id ? 700 : 500,
                  boxShadow: filter === f.id ? 'var(--ck-shadow-sm)' : 'none',
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ck-text-muted)' }} />
            <input
              type="text"
              className="ck-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search client, order #, details…"
              style={{ paddingLeft: 30, minWidth: 200, height: 34 }}
            />
          </div>
          {!isViewer && (
            <button
              type="button"
              className="ck-btn-primary"
              style={{ height: 34, padding: '0 13px', fontSize: 12 }}
              onClick={() => { setReporting(true); setError(''); }}
            >
              <Plus size={14} /> <span>Report Issue</span>
            </button>
          )}
        </div>
      </div>

      {/* 3. ISSUES LIST */}
      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <Loader2 size={20} className="spin" />
          <span>Loading logged issues…</span>
        </div>
      ) : filteredIssues.length === 0 ? (
        <EmptyState
          title="No issues found"
          sub={filter === 'all' ? 'No issues have been reported by the managers yet.' : `No issues match the "${filter === 'b2b' ? 'B2B' : filter === 'b2c' ? 'B2C' : filter}" filter.`}
        />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: 12 }}>
          {filteredIssues.map((item) => {
            const isResolved = item.status === 'resolved';
            const isCritical = item.severity === 'critical';
            const isHigh = item.severity === 'high';

            return (
              <div
                key={item.id}
                className="ck-card"
                style={{
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                  position: 'relative',
                }}
              >
                {/* Header: Scope, Severity, Status */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {item.sourceType === 'customer_complaint' && (
                      <StatusPill tone="sky" size="xs" label="Customer Complaint" />
                    )}
                    <StatusPill tone={item.scope === 'b2b' ? 'blue' : 'violet'} size="xs" label={item.scope === 'b2b' ? 'B2B' : 'B2C'} />
                    <StatusPill tone={isCritical ? 'danger' : isHigh ? 'warn' : 'neutral'} size="xs" label={(item.severity || 'normal').toUpperCase()} />
                  </div>
                  <StatusPill
                    tone={isResolved ? 'ok' : item.status === 'checking' ? 'blue' : 'warn'}
                    size="xs"
                    label={isResolved ? 'Resolved' : item.status === 'checking' ? 'Checking' : 'Pending'}
                  />
                </div>

                {/* Linked Entity & Date */}
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)', marginBottom: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {item.scope === 'b2c' && item.linkedEntity ? (() => {
                      const raw = String(item.linkedEntity);
                      const ordMatch = raw.match(/^(.*?)\s*\((Order #|Ref )([^)]+)\)$/);
                      const custPart = (ordMatch ? ordMatch[1] : raw).trim();
                      const matchKind = ordMatch ? ordMatch[2] : '';
                      const orderNo = ordMatch ? ordMatch[3].trim() : '';
                      const cleanNo = String(orderNo || '').replace(/^#/, '');
                      const isNumericOrder = Boolean(cleanNo && /^\d{1,10}$/.test(cleanNo));
                      const phoneMatch = custPart.match(/(\+?\d{10,13})/);
                      const cleanName = phoneMatch ? custPart.replace(/\(?\+?\d{10,13}\)?/, '').trim() : custPart;
                      return (
                        <>
                          <button
                            type="button"
                            className="ck-link-btn"
                            style={{ fontWeight: 700, color: 'var(--ck-text)' }}
                            title="Open customer dossier"
                            onClick={() => openCustomer({
                              userId: item.userId || '',
                              name: cleanName || custPart,
                              phone: item.phone || phoneMatch?.[1] || '',
                              orderId: item.orderId || '',
                            })}
                          >
                            {custPart || 'Customer'}
                          </button>
                          {(item.orderId || orderNo) && (
                            <button
                              type="button"
                              className="ck-link-btn tabular"
                              style={{ fontSize: 12, fontWeight: 600, color: 'var(--ck-accent-2)' }}
                              title={item.orderId ? 'Open in Order Editor' : 'Find order in All Orders'}
                              onClick={() => {
                                if (item.orderId) openOrderEditor(item.orderId);
                                else openOrderInAllOrders(cleanNo);
                              }}
                            >
                              {isNumericOrder
                                ? `Order #${cleanNo}`
                                : matchKind === 'Ref ' || (cleanNo && !/^\d+$/.test(cleanNo))
                                  ? `Ref ${cleanNo}`
                                  : `Ref ${String(item.orderId).slice(-6).toUpperCase()}`}
                            </button>
                          )}
                        </>
                      );
                    })() : (
                      <span>{item.linkedEntity || 'Unassigned'}</span>
                    )}
                  </div>
                  <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                    Reported on {item.date || 'Today'} {item.reportedBy ? `by ${item.reportedBy}` : ''}
                  </div>
                </div>

                {/* Issue Type & Description */}
                <div style={{ background: 'var(--ck-surface)', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--ck-border)' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', marginBottom: 4 }}>
                    {item.issueType || 'General Issue'}
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ck-text-dim)', whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                    {item.description}
                  </p>
                </div>

                {/* Proof Photo Attachment */}
                {(item.photoUrl || (item.photoUrls && item.photoUrls[0])) && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <img
                      src={item.photoUrl || item.photoUrls[0]}
                      alt="Proof"
                      loading="lazy"
                      decoding="async"
                      style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--ck-border-strong)', cursor: 'pointer' }}
                      onClick={() => setViewingPhoto(item.photoUrl || item.photoUrls[0])}
                    />
                    <button
                      type="button"
                      className="ck-btn-ghost"
                      style={{ fontSize: 11.5, padding: '4px 8px' }}
                      onClick={() => setViewingPhoto(item.photoUrl || item.photoUrls[0])}
                    >
                      <ExternalLink size={12} /> View proof photo
                    </button>
                  </div>
                )}

                {/* Admin Solution Notes (if any) */}
                {item.solution && (
                  <div style={{ background: 'var(--ck-accent-soft)', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--ck-accent-border)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 700, color: 'var(--ck-accent-2)', marginBottom: 3 }}>
                      <CheckCircle2 size={13} /> Admin Resolution Notes:
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ck-text)', lineHeight: 1.4 }}>
                      {item.solution}
                    </div>
                  </div>
                )}

                {/* Footer Action */}
                <div style={{ marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--ck-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {item.sourceType !== 'customer_complaint' && !isViewer ? (
                      <>
                        <button
                          type="button"
                          className="ck-btn-secondary"
                          disabled={busyIssueIds.has(item.id)}
                          style={{ fontSize: 11.5, padding: '5px 10px' }}
                          onClick={() => openEditModal(item)}
                        >
                          <Edit2 size={12} /> Edit
                        </button>
                        {allowDelete && (
                          <button
                            type="button"
                            className="ck-btn-ghost"
                            disabled={busyIssueIds.has(item.id)}
                            style={{ fontSize: 11.5, padding: '5px 10px', color: 'var(--ck-danger)' }}
                            onClick={() => setDeleteConfirmIssue(item)}
                          >
                            <Trash2 size={12} /> Delete
                          </button>
                        )}
                      </>
                    ) : item.sourceType === 'customer_complaint' ? (
                      <span style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>From Customer App</span>
                    ) : null}
                  </div>

                  {!isViewer && (
                    <button
                      type="button"
                      className="ck-btn-ghost"
                      disabled={busyIssueIds.has(item.id)}
                      style={{ fontSize: 12, color: isResolved ? 'var(--ck-text-dim)' : 'var(--ck-accent-2)' }}
                      onClick={() => handleToggleResolve(item)}
                    >
                      <CheckCircle2 size={14} />
                      {isResolved ? 'Re-open issue' : 'Mark Resolved'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 4. REPORT ISSUE MODAL / SHEET */}
      {reporting && !isViewer && (
        <Sheet title="Report Operations Issue" onClose={() => setReporting(false)}>
          <form onSubmit={handleCreateIssue} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Scope Selection */}
            <div className="form-row">
              <label className="form-label">Issue Scope</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: scope === 'b2b' ? '1.5px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
                    background: scope === 'b2b' ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                    color: scope === 'b2b' ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                    fontWeight: 700,
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    cursor: 'pointer',
                  }}
                  onClick={() => setScope('b2b')}
                >
                  <Building2 size={16} /> B2B Client / Hostel
                </button>
                <button
                  type="button"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: scope === 'b2c' ? '1.5px solid var(--ck-violet-border)' : '1px solid var(--ck-border-strong)',
                    background: scope === 'b2c' ? 'var(--ck-violet-soft)' : 'var(--ck-surface-2)',
                    color: scope === 'b2c' ? 'var(--ck-violet)' : 'var(--ck-text-dim)',
                    fontWeight: 700,
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    cursor: 'pointer',
                  }}
                  onClick={() => setScope('b2c')}
                >
                  <Users size={16} /> B2C Retail Order
                </button>
              </div>
            </div>

            {/* Linked Entity: B2B vs B2C */}
            {scope === 'b2b' ? (
              <div className="form-row">
                <label className="form-label">Select Client / Property</label>
                <select
                  className="form-input"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                >
                  <option value="">Select client…</option>
                  {clients.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                  <option value="other">Other / Custom Client</option>
                </select>
                {clientName === 'other' && (
                  <input
                    className="form-input"
                    style={{ marginTop: 8 }}
                    placeholder="Enter custom B2B client or hostel name"
                    value={customClient}
                    onChange={(e) => setCustomClient(e.target.value)}
                  />
                )}
              </div>
            ) : (
              <div className="form-row two-col">
                <div>
                  <label className="form-label">Customer Name / Phone</label>
                  <input
                    className="form-input"
                    placeholder="e.g. Rahul Sharma (9876543210)"
                    value={b2cCustomer}
                    onChange={(e) => setB2cCustomer(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Order ID (optional)</label>
                  <input
                    className="form-input"
                    placeholder="e.g. 10452"
                    value={b2cOrderNo}
                    onChange={(e) => setB2cOrderNo(e.target.value)}
                  />
                </div>
              </div>
            )}

            {/* Issue Category & Severity */}
            <div className="form-row two-col">
              <div>
                <label className="form-label">Issue Category</label>
                <select
                  className="form-input"
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value)}
                >
                  {(scope === 'b2b' ? B2B_ISSUE_TYPES : B2C_ISSUE_TYPES).map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Severity Level</label>
                <select
                  className="form-input"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value)}
                >
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="critical">Critical (Immediate Attention)</option>
                </select>
              </div>
            </div>

            {/* Description */}
            <div className="form-row">
              <label className="form-label">Details / Description</label>
              <textarea
                className="form-input"
                rows={3}
                placeholder="Explain the issue clearly (e.g., 2 chef coats missing from batch #2, or customer says white shirt has stains)..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            {/* Photo Attachment (Dual Camera & Gallery Upload) */}
            <div className="form-row">
              <label className="form-label">Attach Proof Photo (optional)</label>
              {photoPreview ? (
                <div className="b2b-photo-preview-wrap">
                  <img src={photoPreview} alt="Proof preview" className="b2b-photo-thumb" />
                  <div className="b2b-photo-actions" style={{ display: 'flex', gap: 8 }}>
                    <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Camera size={14} /> Camera
                      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                    </label>
                    <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <ImageIcon size={14} /> Gallery
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                    </label>
                    <button type="button" className="btn-ghost" style={{ color: 'var(--ck-danger)', display: 'inline-flex', alignItems: 'center', gap: 6 }} onClick={removePhoto}>
                      <Trash2 size={14} /> Remove
                    </button>
                  </div>
                </div>
              ) : (
                <div className="b2b-photo-dropzone" style={{ padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Camera size={20} className="ops-muted" />
                    <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                    <ImageIcon size={20} className="ops-muted" />
                  </div>
                  <span className="ops-muted" style={{ fontSize: 12 }}>Snap photo or choose from gallery</span>
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <label className="ck-btn-secondary" style={{ cursor: 'pointer', fontSize: 12, padding: '6px 12px', borderRadius: 8 }}>
                      <Camera size={14} /> Take Photo
                      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                    </label>
                    <label className="ck-btn-secondary" style={{ cursor: 'pointer', fontSize: 12, padding: '6px 12px', borderRadius: 8 }}>
                      <ImageIcon size={14} /> Gallery
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {error && <div className="form-error">{error}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setReporting(false)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={submitting}>
                {submitting ? <><Loader2 size={16} className="spin" /> Submitting…</> : 'Log Issue'}
              </button>
            </div>
          </form>
        </Sheet>
      )}

      {/* 5. EDIT ISSUE MODAL / SHEET */}
      {editingIssue && !isViewer && (
        <Sheet title="Edit Operations Issue" onClose={() => setEditingIssue(null)}>
          <form onSubmit={handleUpdateIssue} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Scope Selection */}
            <div className="form-row">
              <label className="form-label">Issue Scope</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: editScope === 'b2b' ? '1.5px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
                    background: editScope === 'b2b' ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                    color: editScope === 'b2b' ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                    fontWeight: 700,
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setEditScope('b2b');
                    setEditIssueType(B2B_ISSUE_TYPES[0]);
                  }}
                >
                  <Building2 size={16} /> B2B Client / Hostel
                </button>
                <button
                  type="button"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: editScope === 'b2c' ? '1.5px solid var(--ck-violet-border)' : '1px solid var(--ck-border-strong)',
                    background: editScope === 'b2c' ? 'var(--ck-violet-soft)' : 'var(--ck-surface-2)',
                    color: editScope === 'b2c' ? 'var(--ck-violet)' : 'var(--ck-text-dim)',
                    fontWeight: 700,
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setEditScope('b2c');
                    setEditIssueType(B2C_ISSUE_TYPES[0]);
                  }}
                >
                  <Users size={16} /> B2C Retail Order
                </button>
              </div>
            </div>

            {/* Linked Entity: B2B vs B2C */}
            {editScope === 'b2b' ? (
              <div className="form-row">
                <label className="form-label">Select Client / Property</label>
                <select
                  className="form-input"
                  value={editClientName}
                  onChange={(e) => setEditClientName(e.target.value)}
                >
                  {clients.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                  <option value="other">Other / Custom Client</option>
                </select>
                {editClientName === 'other' && (
                  <input
                    className="form-input"
                    style={{ marginTop: 8 }}
                    placeholder="Enter custom B2B client or hostel name"
                    value={editCustomClient}
                    onChange={(e) => setEditCustomClient(e.target.value)}
                  />
                )}
              </div>
            ) : (
              <div className="form-row two-col">
                <div>
                  <label className="form-label">Customer Name / Phone</label>
                  <input
                    className="form-input"
                    placeholder="e.g. Rahul Sharma (9876543210)"
                    value={editB2cCustomer}
                    onChange={(e) => setEditB2cCustomer(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Order ID (optional)</label>
                  <input
                    className="form-input"
                    placeholder="e.g. 10452"
                    value={editB2cOrderNo}
                    onChange={(e) => setEditB2cOrderNo(e.target.value)}
                  />
                </div>
              </div>
            )}

            {/* Issue Category & Severity */}
            <div className="form-row two-col">
              <div>
                <label className="form-label">Issue Category</label>
                <select
                  className="form-input"
                  value={editIssueType}
                  onChange={(e) => setEditIssueType(e.target.value)}
                >
                  {(editScope === 'b2b' ? B2B_ISSUE_TYPES : B2C_ISSUE_TYPES).map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Severity Level</label>
                <select
                  className="form-input"
                  value={editSeverity}
                  onChange={(e) => setEditSeverity(e.target.value)}
                >
                  <option value="normal">Normal</option>
                  <option value="high">High</option>
                  <option value="critical">Critical (Immediate Attention)</option>
                </select>
              </div>
            </div>

            {/* Status Selection */}
            <div className="form-row">
              <label className="form-label">Status</label>
              <select
                className="form-input"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
              >
                <option value="pending">Pending</option>
                <option value="checking">Checking</option>
                <option value="resolved">Resolved</option>
              </select>
            </div>

            {/* Description */}
            <div className="form-row">
              <label className="form-label">Details / Description</label>
              <textarea
                className="form-input"
                rows={3}
                placeholder="Explain the issue clearly..."
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </div>

            {/* Photo Attachment */}
            <div className="form-row">
              <label className="form-label">Proof Photo</label>
              {editPhotoPreview ? (
                <div className="b2b-photo-preview-wrap">
                  <img src={editPhotoPreview} alt="Proof preview" className="b2b-photo-thumb" />
                  <div className="b2b-photo-actions" style={{ display: 'flex', gap: 8 }}>
                    <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Camera size={14} /> Camera
                      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handleEditPhotoSelect} />
                    </label>
                    <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <ImageIcon size={14} /> Gallery
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handleEditPhotoSelect} />
                    </label>
                    <button type="button" className="btn-ghost" style={{ color: 'var(--ck-danger)', display: 'inline-flex', alignItems: 'center', gap: 6 }} onClick={removeEditPhoto}>
                      <Trash2 size={14} /> Remove Photo
                    </button>
                  </div>
                </div>
              ) : (
                <div className="b2b-photo-dropzone" style={{ padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Camera size={20} className="ops-muted" />
                    <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                    <ImageIcon size={20} className="ops-muted" />
                  </div>
                  <span className="ops-muted" style={{ fontSize: 12 }}>Snap photo or choose from gallery</span>
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <label className="ck-btn-secondary" style={{ cursor: 'pointer', fontSize: 12, padding: '6px 12px', borderRadius: 8 }}>
                      <Camera size={14} /> Take Photo
                      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handleEditPhotoSelect} />
                    </label>
                    <label className="ck-btn-secondary" style={{ cursor: 'pointer', fontSize: 12, padding: '6px 12px', borderRadius: 8 }}>
                      <ImageIcon size={14} /> Gallery
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handleEditPhotoSelect} />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {error && <div className="form-error">{error}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setEditingIssue(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={submitting}>
                {submitting ? <><Loader2 size={16} className="spin" /> Saving…</> : 'Save Changes'}
              </button>
            </div>
          </form>
        </Sheet>
      )}

      {/* 6. DELETE CONFIRMATION MODAL (Admin / canDelete only) */}
      <ConfirmDeleteModal
        open={Boolean(deleteConfirmIssue && allowDelete)}
        title="Delete Operations Issue"
        itemLabel={deleteConfirmIssue?.linkedEntity || deleteConfirmIssue?.id || ''}
        description="Permanently removes this issue from manager_issues and saves a full restore snapshot in Deletion Reports."
        onClose={() => setDeleteConfirmIssue(null)}
        onConfirm={async ({ reason }) => {
          if (!allowDelete || !deleteConfirmIssue) return;
          await deleteManagerIssue(deleteConfirmIssue.id, { skipReport: false, reason });
          setDeleteConfirmIssue(null);
        }}
      />

      {/* 7. FULL PHOTO VIEWER LIGHTBOX */}
      {viewingPhoto && typeof document !== 'undefined' && createPortal(
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Issue proof photo"
          onClick={() => setViewingPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9700,
            background: 'var(--ck-backdrop)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            style={{ position: 'relative', maxWidth: '90vw', maxHeight: '90vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setViewingPhoto(null)}
              aria-label="Close photo"
              style={{
                position: 'absolute',
                top: -12,
                right: -12,
                background: 'var(--ck-surface-2)',
                color: 'var(--ck-text)',
                border: '1px solid var(--ck-border-strong)',
                borderRadius: '50%',
                width: 32,
                height: 32,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: 'var(--ck-shadow-md)',
              }}
            >
              <X size={18} />
            </button>
            <img
              src={viewingPhoto}
              alt="Full size proof"
              style={{ maxWidth: '100%', maxHeight: '85vh', borderRadius: 12, objectFit: 'contain', boxShadow: '0 10px 40px rgba(0,0,0,0.5)' }}
            />
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
