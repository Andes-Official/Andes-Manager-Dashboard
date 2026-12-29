import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Trash2, Loader2, Info, Camera, Image as ImageIcon, X, CreditCard, Pencil, RotateCcw } from 'lucide-react';
import { addB2bEntry, updateB2bEntry, deleteB2bEntry, fetchStoreB2bReference, uploadB2bPhoto, auth, db } from '../../firebase';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { ConfirmDeleteModal } from '../ui';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { num, round1, calculateB2bBatchRevenue, hasManualB2bAmount, calculateBatchWeight, isHostel99Client, isAalayClient, getAalayCycleRange } from '../../lib/orders';
import {
  fmtKg, fmtDay, todayStr, rangeLabel, EmptyState, Sheet, StatusBadge, RowActions, ReasonSheet, ConfirmDeleteSheet, HistoryList,
  STATUS_FILTERS, matchesFilter,
} from './shared';

// Same four status chips as the B2C page.
const B2B_STATUS_FILTERS = STATUS_FILTERS.filter((f) => ['all', 'todo', 'verified', 'cancelled'].includes(f.id));

const EDIT_FIELDS = [
  ['kg', 'KG'],
  ['clothes', 'Clothes'],
  ['students', 'Students'],
  ['note', 'Note'],
  ['photoUrl', 'Photo'],
];

export const ONE8_CATALOGUE = [
  'Yellow Wiping Cloth',
  'White Wiping Cloth',
  'White Chef Coat',
  'Black Chef Coat',
  'Beanie Chef Cap',
  'Pant',
  'Apron',
  'Napkin',
  'Blazer',
  'T-Shirt',
  'Wiping Cloth',
  'Chef Coat',
  'Cap',
];

export const ZOLO_CATALOGUE = [
  'Single Bedsheet',
  'Double Bedsheet',
  'Duvet Cover',
  'Pillow Cover',
  'Bath towel',
  'Blanket',
  'Curtain',
  'Door mat',
];

export const STANDARD_B2B_CATALOGUE = [
  'Single Bedsheet',
  'Double Bedsheet',
  'Duvet Cover',
  'Pillow Cover',
  'Bath towel',
  'Blanket',
  'Curtain',
  'Door mat',
];

/** Client-side display alias only (never alters Firestore client names). */
export function displayB2bClientName(name) {
  const raw = String(name || '').trim();
  if (!raw) return raw;
  if (isAalayClient(raw) && !/\(aaalay\)/i.test(raw)) {
    return `${raw} (Aaalay)`;
  }
  return raw;
}

export function getClientCatalogue(clientName) {
  if (!clientName) return STANDARD_B2B_CATALOGUE;
  const lower = clientName.trim().toLowerCase();
  if (lower.includes('one 8') || lower.includes('one8')) {
    return ONE8_CATALOGUE;
  }
  if (lower.includes('zolo')) {
    return ZOLO_CATALOGUE;
  }
  return STANDARD_B2B_CATALOGUE;
}

/** Add (entry = null) or correct an existing B2B entry. */
const datesBetween = (from, to) => {
  const out = [];
  const end = new Date(`${to}T00:00:00Z`);
  for (let d = new Date(`${from}T00:00:00Z`); d <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};
const MAX_RANGE_DAYS = 62;

function EntrySheet({ entry, countOnDate = 1, defaultDate, defaultFrom, defaultTo, defaultClient, clients, properties = [], onClose, onDelete }) {
  const { notify } = useConsoleNotice();
  const isEdit = !!entry;
  // A new entry starts on the dates picked at the top of the page: a range when
  // more than one day is selected (up to the 62-day limit), else that one day.
  const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);
  const spanDays = defaultFrom && defaultTo ? Math.round((dayMs(defaultTo) - dayMs(defaultFrom)) / 86400000) + 1 : 1;
  const startsAsRange = spanDays > 1 && spanDays <= MAX_RANGE_DAYS;
  const areaOf = useMemo(() => Object.fromEntries(properties.map((p) => [p.name, p.area || ''])), [properties]);
  const [form, setForm] = useState(() => entry
    ? { ...entry, items: entry.items || [], students: entry.students ?? '', photoUrl: entry.photoUrl || '' }
    : { client: defaultClient || clients[0] || '', date: startsAsRange ? defaultFrom : defaultDate, batchNo: '1', kg: '', clothes: '', students: '', photoUrl: '', items: [], note: '',
        isRange: startsAsRange, to: startsAsRange ? defaultTo : defaultDate, skipSundays: false });
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(() => entry?.photoUrl || '');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingRangeConfirm, setPendingRangeConfirm] = useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const updateItems = (newItems) => {
    const autoWeight = calculateBatchWeight(newItems);
    setForm((f) => ({
      ...f,
      items: newItems,
      kg: autoWeight > 0 ? autoWeight : f.kg,
    }));
  };

  const setItem = (i, k, v) => {
    const updated = form.items.map((it, j) => (j === i ? { ...it, [k]: v } : it));
    updateItems(updated);
  };

  const clientCatalogue = useMemo(() => getClientCatalogue(form.client), [form.client]);

  // Item breakdown, when filled, decides the clothes count.
  const itemTotal = form.items.reduce((s, it) => s + num(it.qty), 0);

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
    set('photoUrl', '');
  };

  const addFromCatalogue = (itemName) => {
    const existingIndex = form.items.findIndex((it) => it.name.toLowerCase() === itemName.toLowerCase());
    let updated;
    if (existingIndex >= 0) {
      updated = form.items.map((it, idx) => idx === existingIndex ? { ...it, qty: num(it.qty) + 1 } : it);
    } else {
      updated = [...form.items, { name: itemName, qty: 1 }];
    }
    updateItems(updated);
  };

  const prefillCatalogue = () => {
    const existingNames = new Set(form.items.map((it) => it.name.toLowerCase()));
    const newItems = [...form.items];
    clientCatalogue.forEach((name) => {
      if (!existingNames.has(name.toLowerCase())) {
        newItems.push({ name, qty: '' });
      }
    });
    updateItems(newItems);
  };

  const executeSubmit = async (rangeDates, items) => {
    setSaving(true);
    let photoUrl = form.photoUrl || '';
    if (photoFile) {
      setUploadingPhoto(true);
      try {
        const res = await uploadB2bPhoto(photoFile, `b2b_entries/${form.date}`);
        photoUrl = res.url;
      } catch (uploadErr) {
        setError(`Photo upload failed: ${uploadErr.message}`);
        setSaving(false);
        setUploadingPhoto(false);
        return;
      }
      setUploadingPhoto(false);
    }

    const cleanKg = Math.round((Number(form.kg) || 0) * 100) / 100;
    const cleanClothes = num(form.clothes) > 0 ? num(form.clothes) : (items.length ? itemTotal : 0);
    const clean = {
      client: form.client.trim(),
      date: form.date,
      batchNo: String(form.batchNo || '1').trim(),
      kg: cleanKg,
      clothes: cleanClothes,
      students: num(form.students) || 0,
      photoUrl: photoUrl || '',
      items,
      note: form.note.trim(),
    };
    const calculatedRevenue = calculateB2bBatchRevenue(clean, isEdit ? countOnDate : 1, { ignoreManual: true });
    clean.calculatedRevenue = calculatedRevenue;
    clean.amount = isEdit && hasManualB2bAmount(entry) ? Number(entry.manualAmount) : calculatedRevenue;

    try {
      if (isEdit) {
        const changes = EDIT_FIELDS
          .filter(([k]) => String(entry[k] ?? '') !== String(clean[k]))
          .map(([k, label]) => ({ field: label, from: entry[k] ?? '', to: clean[k] }));
        if (entry.client !== clean.client) changes.push({ field: 'Client', from: entry.client, to: clean.client });
        if (entry.date !== clean.date) changes.push({ field: 'Date', from: entry.date, to: clean.date });
        if (entry.batchNo !== clean.batchNo) changes.push({ field: 'Batch', from: entry.batchNo, to: clean.batchNo });
        if (JSON.stringify(entry.items || []) !== JSON.stringify(items)) changes.push({ field: 'Items', from: (entry.items || []).length, to: items.length });

        await updateB2bEntry(entry.id, 'edit', { patch: clean, reason: reason.trim() || 'Updated by manager', changes });
      } else {
        let skipped = 0;
        for (const date of rangeDates) {
          try {
            await addB2bEntry({ ...clean, client: form.client.trim(), batchNo: String(form.batchNo || '1').trim(), date });
          } catch (err) {
            if (rangeDates.length > 1 && /already entered/.test(err.message)) skipped += 1; else throw err;
          }
        }
        if (skipped) {
          notify.warn(`${skipped} duplicate day${skipped === 1 ? '' : 's'} skipped`, {
            message: `${skipped} day${skipped === 1 ? ' was' : 's were'} already entered and skipped.`,
            action: 'B2BTab.addRange',
          });
        }
      }
      onClose();
    } catch (err) { setError(err.message); setSaving(false); }
  };

  const submit = async (e) => {
    e.preventDefault();
    const items = form.items.filter((it) => it.name.trim() && num(it.qty) > 0).map((it) => ({ name: it.name.trim(), qty: num(it.qty) }));
    if (!form.client.trim()) { setError('Choose the client.'); return; }
    if (round1(form.kg) <= 0 && (items.length ? itemTotal : num(form.clothes)) <= 0) {
      setError('Enter the KG or the clothes count.'); return;
    }

    let rangeDates = [form.date];
    if (!isEdit && form.isRange) {
      if (!form.to || form.to < form.date) { setError('Pick a valid range (From must be on or before To).'); return; }
      rangeDates = datesBetween(form.date, form.to).filter((d) => !form.skipSundays || new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);
      if (rangeDates.length > MAX_RANGE_DAYS) { setError(`A range can cover at most ${MAX_RANGE_DAYS} days.`); return; }
      if (rangeDates.length > 1) {
        setPendingRangeConfirm({ rangeDates, items });
        return;
      }
    }
    await executeSubmit(rangeDates, items);
  };

  return (
    <Sheet title={isEdit ? `Edit ${displayB2bClientName(entry.client)}` : 'New B2B entry'} onClose={onClose}>
      <form onSubmit={submit}>
        {!isEdit && (
          <div className="form-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <input type="checkbox" checked={!!form.isRange} onChange={(e) => set('isRange', e.target.checked)} />
              Add for a date range
            </label>
          </div>
        )}
        <div className={`form-row ${!isEdit && form.isRange ? 'two-col' : ''}`}>
          <div>
            <label className="form-label">{!isEdit && form.isRange ? 'From' : 'Date'}</label>
            <input className="form-input" type="date" value={form.date} max={todayStr()}
              onChange={(e) => setForm((f) => ({ ...f, date: e.target.value, to: f.to < e.target.value ? e.target.value : f.to }))} />
          </div>
          {!isEdit && form.isRange && (
            <div>
              <label className="form-label">To</label>
              <input className="form-input" type="date" value={form.to} min={form.date} max={todayStr()} onChange={(e) => set('to', e.target.value)} />
            </div>
          )}
        </div>
        {!isEdit && form.isRange && (
          <div className="form-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={!!form.skipSundays} onChange={(e) => set('skipSundays', e.target.checked)} />
              Skip Sundays
            </label>
          </div>
        )}
        <div className="form-row">
          <label className="form-label">Client / property</label>
          <select className="form-input" value={form.client} onChange={(e) => set('client', e.target.value)}>
            {(entry?.client && !clients.includes(entry.client) ? [entry.client, ...clients] : clients).map((c) => <option key={c} value={c}>{areaOf[c] ? `${displayB2bClientName(c)} · ${areaOf[c]}` : displayB2bClientName(c)}</option>)}
          </select>
        </div>
        <div className="form-row two-col">
          <div>
            <label className="form-label">KG (Weight)</label>
            <input className="form-input" type="number" step="any" min="0" inputMode="decimal" value={form.kg} onChange={(e) => set('kg', e.target.value)} placeholder="0.00" autoFocus={!isEdit} />
          </div>
          <div>
            <label className="form-label">Clothes Count</label>
            <input className="form-input" type="number" min="0" inputMode="numeric"
              value={form.clothes}
              onChange={(e) => set('clothes', e.target.value)} placeholder="0" />
            {itemTotal > 0 && <span className="ops-muted" style={{ fontSize: 11, display: 'block', marginTop: 3 }}>Breakdown sum: {itemTotal} pcs</span>}
          </div>
        </div>

        <div className="form-row">
          <label className="form-label">Number of students <span className="ops-muted">(Hostels / Colleges)</span></label>
          <input className="form-input" type="number" min="0" inputMode="numeric"
            value={form.students || ''} onChange={(e) => set('students', e.target.value)} placeholder="e.g. 120 (optional)" />
        </div>

        <div className="form-row">
          <label className="form-label">Challan / Clothes Photo</label>
          {photoPreview ? (
            <div className="b2b-photo-preview-wrap">
              <img src={photoPreview} alt="Challan preview" className="b2b-photo-thumb" />
              <div className="b2b-photo-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Camera size={14} /> Camera
                  <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                </label>
                <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ImageIcon size={14} /> Gallery
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                </label>
                <button type="button" className="btn-ghost" style={{ color: 'var(--ck-danger)', display: 'inline-flex', alignItems: 'center', gap: 6 }} onClick={removePhoto}>
                  <Trash2 size={14} /> Remove photo
                </button>
              </div>
            </div>
          ) : (
            <div className="b2b-photo-dropzone" style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                <Camera size={22} className="ops-muted" />
                <span style={{ color: 'var(--ck-border-strong)' }}>|</span>
                <ImageIcon size={22} className="ops-muted" />
              </div>
              <div style={{ textAlign: 'center' }}>
                <span className="b2b-photo-dropzone-title" style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 2 }}>
                  Add Challan / Clothes Photo
                </span>
                <span className="ops-muted" style={{ fontSize: 12 }}>Attach receipt or clothes photo (optional)</span>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4, width: '100%', maxWidth: 280 }}>
                <label className="ck-btn-secondary" style={{ flex: 1, cursor: 'pointer', fontSize: 12, padding: '7px 10px', borderRadius: 8 }}>
                  <Camera size={14} /> Take Photo
                  <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                </label>
                <label className="ck-btn-secondary" style={{ flex: 1, cursor: 'pointer', fontSize: 12, padding: '7px 10px', borderRadius: 8 }}>
                  <ImageIcon size={14} /> Gallery
                  <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoSelect} />
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="form-row">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <label className="form-label" style={{ marginBottom: 0 }}>
              Item breakdown <span className="ops-muted">({form.client ? `${displayB2bClientName(form.client)} catalogue` : 'catalogue or manual'})</span>
            </label>
            <button type="button" className="chip" onClick={prefillCatalogue} style={{ fontSize: 11 }}>
              Pre-fill catalogue
            </button>
          </div>

          <datalist id="b2b-items-catalogue">
            {clientCatalogue.map((catName) => (
              <option key={catName} value={catName} />
            ))}
          </datalist>

          {/* Quick-add chips from catalogue */}
          <div className="chip-row scroll" style={{ marginBottom: 8, paddingBottom: 4 }}>
            {clientCatalogue.map((catItem) => (
              <button
                key={catItem}
                type="button"
                className="chip"
                onClick={() => addFromCatalogue(catItem)}
                title={`Add ${catItem}`}
              >
                <Plus size={11} /> {catItem}
              </button>
            ))}
          </div>

          {form.items.map((it, i) => (
            <div className="ops-item-row" key={i}>
              <input
                className="form-input"
                list="b2b-items-catalogue"
                placeholder="Item (catalogue or type custom)"
                value={it.name}
                onChange={(e) => setItem(i, 'name', e.target.value)}
              />
              <input
                className="form-input ops-qty"
                type="number"
                min="0"
                inputMode="numeric"
                placeholder="Qty"
                value={it.qty}
                onChange={(e) => setItem(i, 'qty', e.target.value)}
              />
              <button
                type="button"
                className="icon-btn"
                onClick={() => updateItems(form.items.filter((_, j) => j !== i))}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}

          <button
            type="button"
            className="chip"
            onClick={() => set('items', [...form.items, { name: '', qty: '' }])}
          >
            <Plus size={12} /> Add custom item
          </button>
        </div>

        <div className="form-row">
          <label className="form-label">Note</label>
          <input className="form-input" value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="Optional" />
        </div>
        {isEdit && (
          <div className="form-row">
            <label className="form-label">Reason for change</label>
            <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Typed 52 instead of 25" />
          </div>
        )}
        {error && <div className="form-error">{error}</div>}
        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null}{' '}
          {uploadingPhoto ? 'Uploading photo...' : isEdit ? 'Save changes' : 'Add entry'}
        </button>
        {isEdit && onDelete && (
          <button
            className="btn-danger"
            type="button"
            disabled={saving}
            onClick={() => {
              onClose();
              onDelete(entry);
            }}
            style={{ width: '100%', marginTop: 10, justifyContent: 'center' }}
          >
            <Trash2 size={16} /> Delete this batch
          </button>
        )}
      </form>
      {pendingRangeConfirm && (
        <div className="ck-modal-wrap">
          <div className="ck-overlay" onClick={() => setPendingRangeConfirm(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              Add {pendingRangeConfirm.rangeDates.length} B2B entries?
            </div>
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
                Add <strong style={{ color: 'var(--ck-text)' }}>{pendingRangeConfirm.rangeDates.length} entries</strong> for{' '}
                <strong style={{ color: 'var(--ck-text)' }}>{displayB2bClientName(form.client)}</strong> ({pendingRangeConfirm.rangeDates[0]} to {pendingRangeConfirm.rangeDates[pendingRangeConfirm.rangeDates.length - 1]})?
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setPendingRangeConfirm(null)}>Cancel</button>
                <button
                  type="button"
                  className="ck-btn-primary"
                  onClick={() => {
                    const pending = pendingRangeConfirm;
                    setPendingRangeConfirm(null);
                    executeSubmit(pending.rangeDates, pending.items);
                  }}
                >
                  Add {pendingRangeConfirm.rangeDates.length} entries
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function PhotoModal({ url, title, onClose }) {
  if (!url || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="modal-backdrop"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9750,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="ck-modal-card photo-modal-sheet"
        style={{ maxWidth: 820, width: '100%', overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 18px',
            background: 'var(--ck-surface-2)',
            borderBottom: '1px solid var(--ck-border)',
          }}
        >
          <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>{title || 'Challan Photo'}</div>
          <button type="button" className="ck-icon-btn" style={{ width: 30, height: 30 }} onClick={onClose} aria-label="Close photo"><X size={16} /></button>
        </div>
        <div style={{ textAlign: 'center', padding: 16, background: 'var(--ck-canvas)' }}>
          <img src={url} alt={title || 'Challan'} className="b2b-lightbox-img" style={{ maxHeight: '72vh', borderRadius: 10 }} />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function B2bPaymentSheet({ entry, countOnDate = 1, onClose }) {
  const autoAmount = calculateB2bBatchRevenue(entry, countOnDate, { ignoreManual: true });
  const isManual = hasManualB2bAmount(entry);
  const currentAmount = calculateB2bBatchRevenue(entry, countOnDate);

  const [amount, setAmount] = useState(String(currentAmount));
  const [notes, setNotes] = useState(entry.paymentNotes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    const parsed = Number(amount);
    if (amount === '' || !Number.isFinite(parsed) || parsed < 0) {
      setError('Enter a valid non-negative amount.');
      return;
    }
    const cleanAmt = Math.round(parsed * 100) / 100;
    setSaving(true);
    setError('');
    try {
      const changes = [];
      if (cleanAmt !== currentAmount) {
        changes.push({ field: 'Amount', from: `₹${currentAmount}`, to: `₹${cleanAmt}` });
      }
      if ((entry.paymentNotes || '') !== notes.trim()) {
        changes.push({ field: 'Payment note', from: entry.paymentNotes || '—', to: notes.trim() || '—' });
      }
      await updateB2bEntry(entry.id, 'update_payment', {
        patch: {
          manualAmount: cleanAmt,
          amount: cleanAmt,
          paymentNotes: notes.trim(),
          paymentUpdatedAt: new Date().toISOString(),
        },
        reason: notes.trim() || 'B2B payment amount updated',
        changes,
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Could not update payment amount.');
      setSaving(false);
    }
  };

  const resetToAuto = async () => {
    setSaving(true);
    setError('');
    try {
      await updateB2bEntry(entry.id, 'update_payment', {
        patch: {
          manualAmount: null,
          amount: autoAmount,
          paymentNotes: notes.trim(),
          paymentUpdatedAt: new Date().toISOString(),
        },
        reason: notes.trim() || 'Reset to auto-calculated amount',
        changes: [{ field: 'Amount', from: `₹${currentAmount}`, to: `₹${autoAmount} (auto)` }],
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Could not reset amount.');
      setSaving(false);
    }
  };

  return (
    <Sheet title={`Edit Amount — ${displayB2bClientName(entry.client)}`} onClose={onClose}>
      <form onSubmit={submit}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          <div className="ops-muted">
            {fmtDay(entry.date)} · Batch {entry.batchNo}
          </div>
          <span className="badge badge-sky">
            <CreditCard size={12} style={{ marginRight: 3, verticalAlign: -1 }} />
            Paid · B2B
          </span>
        </div>

        <div className="b2c-price-calc-box" style={{ marginTop: 0 }}>
          <div className="b2c-price-calc-row" style={{ marginBottom: 0 }}>
            <span>Auto-calculated amount:</span>
            <strong>₹{autoAmount.toLocaleString('en-IN')}</strong>
          </div>
        </div>

        <div className="form-row">
          <label className="form-label">Order Amount (₹)</label>
          <input
            className="form-input"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={String(autoAmount)}
          />
        </div>

        <div className="form-row">
          <label className="form-label">Note <span className="ops-muted">(optional)</span></label>
          <input
            className="form-input"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Revised rate, agreed discount"
          />
        </div>

        {error && <div className="form-error">{error}</div>}

        <button className="btn-primary" type="submit" disabled={saving} style={{ width: '100%' }}>
          {saving ? <Loader2 size={16} className="spin" /> : null} Save Amount
        </button>

        {isManual && (
          <button
            type="button"
            className="btn-ghost"
            disabled={saving}
            onClick={resetToAuto}
            style={{ width: '100%', marginTop: 10, justifyContent: 'center' }}
          >
            <RotateCcw size={14} /> Reset to auto-calculated (₹{autoAmount.toLocaleString('en-IN')})
          </button>
        )}
      </form>
    </Sheet>
  );
}

function EntryRow({ entry, countOnDate = 1, onEdit, onEditPayment, onCancel, onDelete, onZoomPhoto }) {
  const { notify } = useConsoleNotice();
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const run = (action) => {
    const labelMap = {
      verify: `Verify ${displayB2bClientName(entry.client)} Batch ${entry.batchNo}?`,
      restore: `Restore ${displayB2bClientName(entry.client)} Batch ${entry.batchNo} back to pending?`,
    };
    const promptMsg = labelMap[action] || `Run "${action}" on ${displayB2bClientName(entry.client)} Batch ${entry.batchNo}?`;
    setPendingAction({ action, promptMsg });
  };
  const executePendingAction = async () => {
    if (!pendingAction) return;
    const { action } = pendingAction;
    setPendingAction(null);
    setBusy(true);
    try {
      await updateB2bEntry(entry.id, action);
    } catch (err) {
      notify.error(err, { title: `Could not ${action} B2B entry`, action: `B2BTab.EntryRow.${action}` });
    }
    setBusy(false);
  };

  const isH99 = isHostel99Client(entry.client);
  const displayKg = num(entry.kg) > 0 ? num(entry.kg) : calculateBatchWeight(entry.items);
  const displayAmount = calculateB2bBatchRevenue(entry, countOnDate);

  return (
    <div className={`card ops-row ops-st-${entry.status}`}>
      <div className="card-top">
        <div>
          <div className="card-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{displayB2bClientName(entry.client)}</span>
            {isH99 && (
              <span className="badge badge-purple" style={{ fontSize: 10, padding: '1px 6px' }}>Hostel 99</span>
            )}
          </div>
          <div className="ops-muted">
            {fmtDay(entry.date)} · Batch {entry.batchNo}
            {entry.students > 0 && ` · ${entry.students} students`}
            {entry.note && ` · ${entry.note}`}
          </div>
        </div>
      </div>

      {entry.items?.length > 0 && (
        <div className="svc-items">{entry.items.map((it) => `${it.name} × ${it.qty}`).join(', ')}</div>
      )}

      {/* Key Metrics Grid: Total Weight, Clothes Count, Order Amount (matches B2C) */}
      <div className="b2c-metrics-grid" style={{ margin: '10px 0 8px' }}>
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val">{displayKg > 0 ? fmtKg(displayKg) : '—'}</span>
          <span className="b2c-metric-lbl">Total Weight</span>
        </div>
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val">{entry.clothes} pcs</span>
          <span className="b2c-metric-lbl">Clothes Count</span>
        </div>
        <div className="b2c-metric-cell">
          <span className="b2c-metric-val b2c-price-highlight">₹{displayAmount.toLocaleString('en-IN')}</span>
          <span className="b2c-metric-lbl">Order Amount</span>
        </div>
      </div>

      <div className="card-badges">
        <StatusBadge status={entry.status} locked={!!entry.adminLockedAt} />
        {entry.students > 0 && <span className="badge badge-purple">{entry.students} students</span>}
        {entry.photoUrl && (
          <button
            type="button"
            className="b2b-photo-pill"
            onClick={() => onZoomPhoto(entry.photoUrl, `${displayB2bClientName(entry.client)} (Batch ${entry.batchNo})`)}
            title="Click to view challan photo"
          >
            <Camera size={12} /> Challan Photo
          </button>
        )}
      </div>

      <div className="ops-payment-wrap">
        <div className="ops-payment-info">
          <span className="badge badge-sky">
            <CreditCard size={12} style={{ marginRight: 3, verticalAlign: -1 }} />
            Paid · B2B
          </span>
          {entry.paymentNotes && (
            <span className="ops-muted" title={entry.paymentNotes}>({entry.paymentNotes})</span>
          )}
        </div>
        <button
          type="button"
          className="btn-payment-edit"
          onClick={() => onEditPayment(entry)}
          title="Edit B2B order amount"
        >
          <Pencil size={12} />
          <span>Edit Amount</span>
        </button>
      </div>

      <RowActions status={entry.status} locked={!!entry.adminLockedAt} busy={busy} isB2b={true}
        onVerify={() => run('verify')} onRestore={() => run('restore')}
        onEdit={() => onEdit(entry)} onCancel={() => onCancel(entry)} onDelete={onDelete ? () => onDelete(entry) : undefined} />
      <HistoryList history={entry.history} />
      {pendingAction && (
        <div className="ck-modal-wrap">
          <div className="ck-overlay" onClick={() => setPendingAction(null)} />
          <div role="alertdialog" aria-modal="true" className="ck-modal-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 18px', background: 'var(--ck-surface-2)', borderBottom: '1px solid var(--ck-border)', fontWeight: 700, fontSize: 15, color: 'var(--ck-text)' }}>
              Confirm Action
            </div>
            <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>{pendingAction.promptMsg}</p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ck-btn-secondary" onClick={() => setPendingAction(null)}>Cancel</button>
                <button type="button" className="ck-btn-primary" onClick={executePendingAction}>Confirm</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StoreReference({ range, entries }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    setRows(null);
    fetchStoreB2bReference(range.from, range.to).then((r) => alive && setRows(r)).catch(() => alive && setRows([]));
    return () => { alive = false; };
  }, [range.from, range.to]);
  if (!rows?.length) return null;
  const entered = (client) => entries.filter((e) => e.client === client && e.status !== 'cancelled')
    .reduce((s, e) => s + num(e.clothes), 0);
  return (
    <div className="panel">
      <div className="panel-title"><Info size={14} /> Store app records (for checking only — not counted)</div>
      <table className="ops-lines">
        <thead><tr><th>Client</th><th className="ops-num">Store clothes</th><th className="ops-num">You entered</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const mine = entered(r.client);
            return (
              <tr key={r.client}>
                <td>{displayB2bClientName(r.client)} <span className="ops-muted">· {r.orders} order{r.orders === 1 ? '' : 's'}</span></td>
                <td className="ops-num">{r.clothes}</td>
                <td className={`ops-num ${mine !== r.clothes ? 'ops-mismatch' : ''}`}>{mine}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The day's B2B properties (added by admin), grouped by area. Tap one to enter its order. */
function PropertiesForDay({ date, properties, entries, onPick }) {
  const done = useMemo(() => new Set(entries.filter((e) => e.date === date && e.status !== 'cancelled').map((e) => e.client)), [entries, date]);
  if (!properties.length) return null;
  const byArea = {};
  properties.forEach((p) => { (byArea[p.area || 'No area'] ||= []).push(p); });
  const pending = properties.filter((p) => !done.has(p.name)).length;
  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-title">Properties for {fmtDay(date)} · {pending ? `${pending} to enter` : 'all entered'}</div>
      {Object.entries(byArea).map(([area, list]) => (
        <div key={area} style={{ marginBottom: 10 }}>
          <div className="ops-muted" style={{ fontWeight: 700, marginBottom: 4 }}>{area}</div>
          <div className="chip-row" style={{ flexWrap: 'wrap' }}>
            {list.map((p) => (
              <button key={p.id} type="button" className={`chip ${done.has(p.name) ? 'chip-active' : ''}`}
                title={p.location || ''} onClick={() => onPick(p)}>
                {done.has(p.name) ? '✓ ' : <Plus size={11} />} {displayB2bClientName(p.name)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Right-side sidebar tallying revenue and stats per business for the active filter & date range. */
function BusinessTallySidebar({ range, items, grandTotal }) {
  const periodText = rangeLabel(range);
  return (
    <aside className="b2b-tally-sidebar">
      <div className="b2b-tally-head">
        <div className="panel-title" style={{ marginBottom: 2 }}>Business Tally</div>
        <div className="ops-muted">{periodText}</div>
      </div>

      <div className="b2b-tally-total">
        <div className="b2b-tally-total-lbl">Total Revenue</div>
        <div className="b2b-tally-total-val">₹{Math.round(grandTotal.revenue).toLocaleString('en-IN')}</div>
        <div className="ops-muted" style={{ marginTop: 4 }}>
          {items.length} {items.length === 1 ? 'business' : 'businesses'} · {grandTotal.batches} {grandTotal.batches === 1 ? 'batch' : 'batches'} · {fmtKg(grandTotal.kg)} · {grandTotal.clothes} pcs
        </div>
      </div>

      {items.length === 0 ? (
        <div className="ops-muted" style={{ textAlign: 'center', padding: '16px 4px' }}>
          No businesses for this filter.
        </div>
      ) : (
        <div className="b2b-tally-list">
          {items.map((b) => (
            <div key={b.client} className="b2b-tally-item">
              <div className="b2b-tally-top">
                <span className="b2b-tally-name">{displayB2bClientName(b.client)}</span>
                <span className="b2b-tally-amt">₹{b.revenue.toLocaleString('en-IN')}</span>
              </div>
              <div className="b2b-tally-range">{b.rangeText || periodText}</div>
              <div className="b2b-tally-meta">
                <span>{b.batches} {b.batches === 1 ? 'batch' : 'batches'}</span>
                <span>·</span>
                <span>{b.kg > 0 ? fmtKg(b.kg) : '—'}</span>
                <span>·</span>
                <span>{b.clothes} pcs</span>
                {b.students > 0 && (
                  <>
                    <span>·</span>
                    <span>{b.students} students</span>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

export default function B2BTab({ range, entries, clients, properties = [], adding, onAddClose, canDelete = false, permissions = {}, isAdmin = false }) {
  const allowDelete = Boolean(isAdmin || permissions?.canDelete || canDelete);
  const [pickedClient, setPickedClient] = useState(null);
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [zoomPhoto, setZoomPhoto] = useState(null);

  const aalayCycleRange = useMemo(() => getAalayCycleRange(range), [range]);

  // Only these properties can be picked when adding an entry: every Hostel 99
  // outlet, Meera, Zolo, One 8 and the two Dtr outlets. Others stay in the
  // database and in old entries, they just aren't offered here.
  const clientList = useMemo(() => {
    const allowed = (n) => {
      const c = String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');
      return isHostel99Client(c) || c.includes('meera') || c.includes('zolo') || c.replace(/ /g, '').startsWith('one8') || c.startsWith('dtr ');
    };
    return Array.from(new Set([
      ...(clients || []),
      ...properties.map((p) => p.name),
      ...entries.map((e) => e.client),
      'One 8',
      'Zolo stays',
      'Dtr Shivajinagar',
      'Dtr Wakad',
    ])).filter((n) => n && allowed(n)).sort();
  }, [clients, properties, entries]);

  const h99CountsByDate = useMemo(() => {
    const counts = {};
    entries.forEach((e) => {
      if (isHostel99Client(e.client) && e.status !== 'cancelled') {
        const d = e.date || 'unknown';
        counts[d] = (counts[d] || 0) + 1;
      }
    });
    return counts;
  }, [entries]);

  const counts = useMemo(() => Object.fromEntries(B2B_STATUS_FILTERS.map((f) => [f.id, entries.filter((e) => matchesFilter(e.status, f.id)).length])), [entries]);
  const list = entries.filter((e) => matchesFilter(e.status, filter));

  const businessTally = useMemo(() => {
    const byClient = {};
    let totalRevenue = 0;
    let totalKg = 0;
    let totalClothes = 0;
    let totalBatches = 0;

    const defaultRangeText = rangeLabel(range);
    const aalayRangeText = aalayCycleRange ? rangeLabel(aalayCycleRange) : defaultRangeText;

    list.forEach((e) => {
      const name = String(e.client || 'Unknown').trim();
      const rangeText = aalayCycleRange && isAalayClient(name) ? aalayRangeText : defaultRangeText;
      const countOnDate = isHostel99Client(name) ? (h99CountsByDate[e.date] || 1) : 1;
      const rev = calculateB2bBatchRevenue(e, countOnDate);
      const rowKg = num(e.kg) > 0 ? num(e.kg) : calculateBatchWeight(e.items);
      const rowClothes = num(e.clothes);
      const rowStudents = num(e.students);

      if (!byClient[name]) {
        byClient[name] = { client: name, rangeText, batches: 0, kg: 0, clothes: 0, students: 0, revenue: 0 };
      }
      byClient[name].batches += 1;
      byClient[name].kg += rowKg;
      byClient[name].clothes += rowClothes;
      byClient[name].students += rowStudents;
      byClient[name].revenue += rev;

      totalBatches += 1;
      totalKg += rowKg;
      totalClothes += rowClothes;
      totalRevenue += rev;
    });

    const items = Object.values(byClient)
      .map((b) => ({
        ...b,
        kg: Math.round(b.kg * 100) / 100,
        revenue: Math.round(b.revenue * 100) / 100,
      }))
      .sort((a, b) => b.revenue - a.revenue || a.client.localeCompare(b.client));

    return {
      items,
      grandTotal: {
        batches: totalBatches,
        kg: Math.round(totalKg * 100) / 100,
        clothes: totalClothes,
        revenue: Math.round(totalRevenue * 100) / 100,
      },
    };
  }, [list, h99CountsByDate, range, aalayCycleRange]);

  return (
    <div className="b2b-layout" style={{ color: 'var(--ck-text)' }}>
      <div className="b2b-main">
        <PropertiesForDay date={range.to} properties={properties} entries={entries} onPick={(p) => setPickedClient(p.name)} />

        <div className="chip-row scroll" style={{ gap: 6 }}>
          {B2B_STATUS_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={filter === f.id ? 'ck-btn-primary' : 'ck-btn-secondary'}
              style={{ borderRadius: 999, padding: '6px 12px', fontSize: 12 }}
              onClick={() => setFilter(f.id)}
            >
              {f.label} ({counts[f.id]})
            </button>
          ))}
        </div>
        {entries.length === 0 ? (
          <EmptyState title="No B2B entries for these dates" sub="Tap “Add B2B entry” to log a client batch." />
        ) : list.length === 0 ? (
          <EmptyState title="No matches" sub="Try another filter." />
        ) : (
          <div className="ops-cards">
            {list.map((e) => (
              <EntryRow
                key={e.id}
                entry={e}
                countOnDate={isHostel99Client(e.client) ? (h99CountsByDate[e.date] || 1) : 1}
                onEdit={setEditing}
                onEditPayment={setEditingPayment}
                onCancel={setCancelling}
                onDelete={allowDelete ? setDeleting : undefined}
                onZoomPhoto={(url, title) => setZoomPhoto({ url, title })}
              />
            ))}
          </div>
        )}

        <StoreReference range={range} entries={entries} />
      </div>

      <BusinessTallySidebar range={range} items={businessTally.items} grandTotal={businessTally.grandTotal} />

      {(adding || editing || pickedClient) && (
        <EntrySheet
          entry={editing}
          countOnDate={editing && isHostel99Client(editing.client) ? (h99CountsByDate[editing.date] || 1) : 1}
          defaultDate={range.to}
          defaultFrom={range.from}
          defaultTo={range.to}
          defaultClient={pickedClient}
          clients={clientList}
          properties={properties}
          onClose={() => { setEditing(null); setPickedClient(null); onAddClose(); }}
          onDelete={allowDelete ? setDeleting : undefined}
        />
      )}
      {editingPayment && (
        <B2bPaymentSheet
          entry={editingPayment}
          countOnDate={isHostel99Client(editingPayment.client) ? (h99CountsByDate[editingPayment.date] || 1) : 1}
          onClose={() => setEditingPayment(null)}
        />
      )}
      {cancelling && (
        <ReasonSheet title={`Cancel ${displayB2bClientName(cancelling.client)} batch ${cancelling.batchNo}`} confirmLabel="Cancel entry"
          onClose={() => setCancelling(null)}
          onConfirm={(reason) => updateB2bEntry(cancelling.id, 'cancel', { reason })} />
      )}
      <ConfirmDeleteModal
        open={Boolean(deleting && allowDelete)}
        title={`Delete ${deleting ? displayB2bClientName(deleting.client) : ''} Batch #${deleting?.batchNo || ''}`}
        itemLabel={deleting ? `${displayB2bClientName(deleting.client)} · ${fmtDay(deleting.date)}` : ''}
        description="Permanently removes this B2B batch from managerB2bEntries and records a full restore snapshot in Deletion Reports."
        onClose={() => setDeleting(null)}
        onConfirm={async ({ reason }) => {
          if (!allowDelete || !deleting) return;
          const snapshot = { ...deleting, restorePayload: { ...deleting } };
          await deleteB2bEntry(deleting.id);
          await recordManagerDeletionReport(db, auth, {
            category: 'b2b_entry_delete',
            actionLabel: `Deleted ${displayB2bClientName(deleting.client)} batch #${deleting.batchNo}`,
            reason,
            totalAmount: Number(deleting.amount) || null,
            records: [snapshot],
          });
          setDeleting(null);
        }}
      />
      {zoomPhoto && (
        <PhotoModal
          url={zoomPhoto.url}
          title={zoomPhoto.title}
          onClose={() => setZoomPhoto(null)}
        />
      )}
    </div>
  );
}
