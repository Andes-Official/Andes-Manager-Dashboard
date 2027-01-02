import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import {
  Plus, Trash2, Loader2, Info, Camera, Image as ImageIcon, X, Pencil, RotateCcw,
  Building2, Calendar, ChevronDown, ChevronUp, LayoutGrid, Search, Table2,
} from 'lucide-react';
import { addB2bEntry, updateB2bEntry, deleteB2bEntry, fetchStoreB2bReference, uploadB2bPhoto, db } from '../../firebase';
import { useOverlayEscape } from '../../lib/overlayStack';
import { ConfirmDeleteModal, MetricFormulaEye, RollingNumber, StatusPill } from '../ui';
import CockpitChart from '../ui/CockpitChart';
import { useConsoleNotice } from '../../context/ConsoleNoticeContext';
import { num, round1, calculateB2bBatchRevenue, hasManualB2bAmount, calculateBatchWeight, isHostel99Client, isAalayClient, getAalayCycleRange } from '../../lib/orders';
import {
  fmtKg, fmtDay, todayStr, rangeLabel, EmptyState, Sheet, StatusBadge, RowActions, ReasonSheet, HistoryList,
  STATUS_FILTERS, matchesFilter,
} from './shared';
import useRenderWindow from '../../hooks/useRenderWindow';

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

function EntrySheet({ entry, countOnDate = 1, getCountOnDate, defaultDate, defaultFrom, defaultTo, defaultClient, defaultClothes = '', defaultNote = '', clients, properties = [], onClose, onDelete }) {
  const { notify } = useConsoleNotice();
  const isEdit = !!entry;
  // A new entry starts on the dates picked at the top of the page: a range when
  // more than one day is selected (up to the 62-day limit), else that one day.
  const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);
  const spanDays = defaultFrom && defaultTo ? Math.round((dayMs(defaultTo) - dayMs(defaultFrom)) / 86400000) + 1 : 1;
  const startsAsRange = !defaultClothes && spanDays > 1 && spanDays <= MAX_RANGE_DAYS;
  const areaOf = useMemo(() => Object.fromEntries(properties.map((p) => [p.name, p.area || ''])), [properties]);
  const [form, setForm] = useState(() => entry
    ? { ...entry, batchNo: String(entry.batchNo || '1'), items: entry.items || [], students: entry.students ?? '', photoUrl: entry.photoUrl || '' }
    : { client: defaultClient || '', date: startsAsRange ? defaultFrom : defaultDate, batchNo: '1', kg: '', clothes: defaultClothes !== '' ? String(defaultClothes) : '', students: '', photoUrl: '', items: [], note: defaultNote || '',
        isRange: startsAsRange, to: startsAsRange ? defaultTo : defaultDate, skipSundays: false });
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(() => entry?.photoUrl || '');
  const photoPreviewRef = useRef(photoPreview);
  useEffect(() => { photoPreviewRef.current = photoPreview; }, [photoPreview]);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingRangeConfirm, setPendingRangeConfirm] = useState(null);
  useOverlayEscape(Boolean(pendingRangeConfirm), () => setPendingRangeConfirm(null));
  useEffect(() => () => {
    const cur = photoPreviewRef.current;
    if (cur && cur.startsWith('blob:')) URL.revokeObjectURL(cur);
  }, []);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const updateItems = (newItems) => {
    const autoWeight = calculateBatchWeight(newItems);
    setForm((f) => ({
      ...f,
      items: newItems,
      kg: autoWeight > 0 ? autoWeight : (newItems.length === 0 ? '' : f.kg),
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
    const effectiveDateCount = isEdit
      ? (typeof getCountOnDate === 'function' ? getCountOnDate(clean.client, clean.date) : countOnDate)
      : 1;
    const calculatedRevenue = calculateB2bBatchRevenue(clean, effectiveDateCount, { ignoreManual: true });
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
        <div className="form-row two-col">
          <div>
            <label className="form-label">Client / property</label>
            <select className="form-input" value={form.client} onChange={(e) => set('client', e.target.value)}>
              <option value="">Select client…</option>
              {(entry?.client && !clients.includes(entry.client) ? [entry.client, ...clients] : clients).map((c) => <option key={c} value={c}>{areaOf[c] ? `${displayB2bClientName(c)} · ${areaOf[c]}` : displayB2bClientName(c)}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label">Batch #</label>
            <input className="form-input" type="text" value={form.batchNo || '1'} onChange={(e) => set('batchNo', e.target.value)} placeholder="1" />
          </div>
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
      {pendingRangeConfirm && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9750 }}>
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
        </div>,
        document.body,
      )}
    </Sheet>
  );
}

function PhotoModal({ url, title, onClose }) {
  useOverlayEscape(Boolean(url), onClose);
  if (!url || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Challan Photo'}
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
      const isNoteOnlyAuto = !isManual && cleanAmt === currentAmount;
      const patch = isNoteOnlyAuto
        ? {
            paymentNotes: notes.trim(),
            paymentUpdatedAt: new Date().toISOString(),
          }
        : {
            manualAmount: cleanAmt,
            amount: cleanAmt,
            paymentNotes: notes.trim(),
            paymentUpdatedAt: new Date().toISOString(),
          };
      await updateB2bEntry(entry.id, 'update_payment', {
        patch,
        reason: notes.trim() || (isNoteOnlyAuto ? 'B2B payment note updated' : 'B2B payment amount updated'),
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
          <StatusPill tone="ok" size="xs" label="Paid · B2B" />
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

const EntryRow = React.memo(function EntryRow({ entry, countOnDate = 1, isViewer = false, onEdit, onEditPayment, onCancel, onDelete, onZoomPhoto }) {
  const { notify } = useConsoleNotice();
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  useOverlayEscape(Boolean(pendingAction), () => setPendingAction(null));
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
  const isManual = hasManualB2bAmount(entry);
  const displayKg = num(entry.kg) > 0 ? num(entry.kg) : calculateBatchWeight(entry.items);
  const displayAmount = calculateB2bBatchRevenue(entry, countOnDate);

  return (
    <div
      className="ck-bento"
      style={{
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        opacity: entry.status === 'cancelled' ? 0.72 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ck-text)' }}>
              {displayB2bClientName(entry.client)}
            </span>
            {isH99 && <StatusPill tone="violet" size="xs" label="Hostel 99" />}
            {entry.students > 0 && <StatusPill tone="blue" size="xs" label={`${entry.students} students`} />}
          </div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 2 }}>
            {fmtDay(entry.date)} · Batch {entry.batchNo}
            {entry.note ? ` · ${entry.note}` : ''}
          </div>
          {isH99 && !isManual && (
            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
              Pro-rated from fixed ₹28,000/mo retainer (divided by days in month and daily batches)
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <StatusBadge status={entry.status} locked={!!entry.adminLockedAt} />
          {entry.photoUrl && (
            <button
              type="button"
              className="ck-btn-secondary"
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              onClick={() => onZoomPhoto(entry.photoUrl, `${displayB2bClientName(entry.client)} (Batch ${entry.batchNo})`)}
              title="Click to view challan photo"
            >
              <Camera size={12} /> Challan
            </button>
          )}
        </div>
      </div>

      {entry.items?.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {entry.items.map((it, idx) => (
            <span
              key={`${it.name}-${idx}`}
              className="tabular"
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-border)',
                fontSize: 11.5,
                color: 'var(--ck-text-dim)',
              }}
            >
              {it.name} <strong style={{ color: 'var(--ck-text)' }}>×{it.qty}</strong>
            </span>
          ))}
        </div>
      )}

      {/* Flat Hairline Metrics Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 1,
          background: 'var(--ck-border)',
          border: '1px solid var(--ck-border)',
          borderRadius: 10,
          overflow: 'hidden',
        }}
      >
        <div style={{ background: 'var(--ck-surface-2)', padding: '8px 11px' }}>
          <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--ck-text-muted)' }}>Total Weight</div>
          <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>{displayKg > 0 ? fmtKg(displayKg) : '—'}</div>
        </div>
        <div style={{ background: 'var(--ck-surface-2)', padding: '8px 11px' }}>
          <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--ck-text-muted)' }}>Clothes Count</div>
          <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>{entry.clothes} pcs</div>
        </div>
        <div style={{ background: 'var(--ck-surface-2)', padding: '8px 11px' }}>
          <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--ck-text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <span>Amount</span>
            <span style={{ fontSize: 9.5, fontWeight: 700, padding: '0 5px', borderRadius: 4, background: isManual ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', color: isManual ? 'var(--ck-warn)' : 'var(--ck-accent-2)' }}>
              {isManual ? 'Manual' : 'Auto'}
            </span>
          </div>
          <div className="tabular" style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>₹{displayAmount.toLocaleString('en-IN')}</div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <StatusPill tone="ok" size="xs" label="Paid · B2B" />
          {entry.paymentNotes && (
            <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }} title={entry.paymentNotes}>({entry.paymentNotes})</span>
          )}
        </div>
        {!isViewer && (
          <button
            type="button"
            className="ck-btn-secondary"
            style={{ padding: '4px 10px', fontSize: 11.5 }}
            onClick={() => onEditPayment(entry)}
            title="Edit B2B order amount"
          >
            <Pencil size={11} />
            <span>Edit Amount</span>
          </button>
        )}
      </div>

      <RowActions status={entry.status} locked={!!entry.adminLockedAt || isViewer} busy={busy} isB2b={true}
        onVerify={() => run('verify')} onRestore={() => run('restore')}
        onEdit={() => onEdit(entry)} onCancel={() => onCancel(entry)} onDelete={onDelete ? () => onDelete(entry) : undefined} />
      <HistoryList history={entry.history} />
      {pendingAction && typeof document !== 'undefined' && createPortal(
        <div className="ck-modal-wrap" style={{ zIndex: 9750 }}>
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
        </div>,
        document.body,
      )}
    </div>
  );
});

function StoreReference({ range, entries, isViewer = false, onImportRow = null }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    setRows(null);
    fetchStoreB2bReference(range.from, range.to).then((r) => alive && setRows(r)).catch(() => alive && setRows([]));
    return () => { alive = false; };
  }, [range.from, range.to]);
  const clothesByClient = useMemo(() => {
    const map = new Map();
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (e.status === 'cancelled') continue;
      map.set(e.client, (map.get(e.client) || 0) + num(e.clothes));
    }
    return map;
  }, [entries]);
  if (!rows?.length) return null;
  const entered = (client) => clothesByClient.get(client) || 0;
  return (
    <div className="ck-bento" style={{ overflow: 'hidden', padding: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '11px 14px', borderBottom: '1px solid var(--ck-border)', fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
        <Info size={14} style={{ color: 'var(--ck-accent-2)' }} />
        <span>Store App Records (reference check only, not counted in revenue)</span>
      </div>
      <div className="ck-table-wrap" style={{ border: 'none', borderRadius: 0 }}>
        <table className="ck-table">
          <thead>
            <tr>
              <th>Client</th>
              <th style={{ textAlign: 'right' }}>Store Clothes</th>
              <th style={{ textAlign: 'right' }}>You Entered</th>
              <th style={{ textAlign: 'right' }}>Status</th>
              {!isViewer && onImportRow && <th style={{ textAlign: 'right' }}>Action</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const mine = entered(r.client);
              const match = mine === r.clothes;
              return (
                <tr key={r.client}>
                  <td>
                    <span style={{ fontWeight: 600, color: 'var(--ck-text)' }}>{displayB2bClientName(r.client)}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginLeft: 6 }}>· {r.orders} order{r.orders === 1 ? '' : 's'}</span>
                  </td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 600 }}>{r.clothes}</td>
                  <td className="tabular" style={{ textAlign: 'right', fontWeight: 700, color: match ? 'var(--ck-ok)' : 'var(--ck-danger)' }}>{mine}</td>
                  <td style={{ textAlign: 'right' }}>
                    <StatusPill tone={match ? 'ok' : 'warn'} size="xs" label={match ? 'Matched' : `Diff ${mine - r.clothes > 0 ? '+' : ''}${mine - r.clothes}`} />
                  </td>
                  {!isViewer && onImportRow && (
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        className="ck-btn-secondary"
                        style={{ padding: '4px 9px', fontSize: 11 }}
                        onClick={() => onImportRow(r)}
                      >
                        <Plus size={11} /> Import to Manager B2B
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The day's B2B properties (added by admin), grouped by area. Tap one to enter its order. */
function PropertiesForDay({ date, properties, entries, onPick }) {
  const [expanded, setExpanded] = useState(false);
  const done = useMemo(() => new Set(entries.filter((e) => e.date === date && e.status !== 'cancelled').map((e) => e.client)), [entries, date]);
  if (!properties.length) return null;
  const byArea = {};
  properties.forEach((p) => { (byArea[p.area || 'No area'] ||= []).push(p); });
  const pending = properties.filter((p) => !done.has(p.name)).length;
  return (
    <div className="ck-bento" style={{ padding: 0, overflow: 'hidden' }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: '100%',
          border: 'none',
          background: 'transparent',
          padding: '11px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          cursor: 'pointer',
          color: 'var(--ck-text)',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Building2 size={14} style={{ color: 'var(--ck-accent-2)' }} />
          <span style={{ fontSize: 13, fontWeight: 700 }}>Quick Entry · {fmtDay(date)}</span>
          <StatusPill tone={pending > 0 ? 'warn' : 'ok'} size="xs" label={pending > 0 ? `${pending} pending` : 'All entered'} />
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
            {properties.length - pending}/{properties.length} properties logged
          </span>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--ck-text-dim)', fontWeight: 600 }}>
          {expanded ? 'Hide' : 'Pick property'}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </span>
      </button>
      {expanded && (
        <div style={{ padding: '10px 14px 14px', borderTop: '1px solid var(--ck-border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {Object.entries(byArea).map(([area, list]) => (
            <div key={area}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{area}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {list.map((p) => {
                  const isDone = done.has(p.name);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onPick(p)}
                      title={p.location || ''}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: `1px solid ${isDone ? 'var(--ck-ok-border)' : 'var(--ck-border-strong)'}`,
                        background: isDone ? 'var(--ck-ok-soft)' : 'var(--ck-surface-2)',
                        color: isDone ? 'var(--ck-ok)' : 'var(--ck-text)',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {isDone ? '✓' : <Plus size={11} />}
                      <span>{displayB2bClientName(p.name)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Right-side sticky Business Tally bento with revenue share progress bars. */
function BusinessTallySidebar({ range, items, grandTotal }) {
  const periodText = rangeLabel(range);
  return (
    <aside
      className="ck-bento"
      style={{
        padding: 0,
        overflow: 'hidden',
        position: 'sticky',
        top: 16,
        alignSelf: 'start',
      }}
    >
      <div style={{ padding: '13px 16px', borderBottom: '1px solid var(--ck-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>Business Tally</div>
          <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 1 }}>{periodText}</div>
        </div>
        <StatusPill tone="blue" size="xs" label={`${items.length} clients`} />
      </div>

      <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Total B2B Revenue</div>
        <div className="tabular" style={{ fontSize: 26, fontWeight: 700, color: 'var(--ck-text)', marginTop: 2 }}>
          ₹{Math.round(grandTotal.revenue).toLocaleString('en-IN')}
        </div>
        <div className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 4 }}>
          {grandTotal.batches} {grandTotal.batches === 1 ? 'batch' : 'batches'} · {fmtKg(grandTotal.kg)} · {grandTotal.clothes} pcs
        </div>
      </div>

      {items.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '20px 16px', fontSize: 12.5, color: 'var(--ck-text-muted)' }}>
          No businesses for this filter.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {items.map((b, idx) => {
            const share = grandTotal.revenue > 0 ? Math.max(0, Math.min(100, Math.round((b.revenue / grandTotal.revenue) * 100))) : 0;
            return (
              <div
                key={b.client}
                style={{
                  padding: '11px 16px',
                  borderBottom: idx < items.length - 1 ? '1px solid var(--ck-border)' : 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {displayB2bClientName(b.client)}
                  </span>
                  <span className="tabular" style={{ fontSize: 13, fontWeight: 700, color: 'var(--ck-text)', flexShrink: 0 }}>
                    ₹{Math.round(b.revenue).toLocaleString('en-IN')}
                  </span>
                </div>
                <div style={{ height: 4, borderRadius: 999, background: 'var(--ck-surface-2)', overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${share}%`, borderRadius: 999, background: 'var(--ck-accent)', transition: 'width 260ms var(--ck-ease)' }} />
                </div>
                <div className="tabular" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--ck-text-muted)' }}>
                  <span>
                    {b.batches}b · {b.kg > 0 ? fmtKg(b.kg) : '—'} · {b.clothes} {b.clothes === 1 ? 'pc' : 'pcs'}{b.students > 0 ? ` · ${b.students} students` : ''}
                  </span>
                  <span style={{ fontWeight: 600, color: 'var(--ck-accent-2)' }}>{share}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}

export default function B2BTab({ range, entries = [], clients = [], properties = [], adding, onAddClose, canDelete = false, permissions = {}, isAdmin = false, isViewer = false }) {
  const allowDelete = Boolean(!isViewer && (isAdmin || permissions?.canDelete || canDelete));
  const [pickedClient, setPickedClient] = useState(null);
  const [importDraft, setImportDraft] = useState(null);
  const [quickPickDate, setQuickPickDate] = useState('');
  const [lastLoggedDate, setLastLoggedDate] = useState('');
  const [filter, setFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [viewMode, setViewMode] = useState('cards'); // 'cards' | 'table'
  const [editing, setEditing] = useState(null);
  const [editingPayment, setEditingPayment] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [zoomPhoto, setZoomPhoto] = useState(null);

  const aalayCycleRange = useMemo(() => getAalayCycleRange(range), [range]);

  useEffect(() => {
    if (entries.length > 0) return undefined;
    let alive = true;
    getDocs(query(collection(db, 'managerB2bEntries'), orderBy('date', 'desc'), limit(1)))
      .then((snap) => {
        if (!alive) return;
        const d = snap.docs?.[0]?.data()?.date || '';
        setLastLoggedDate(String(d || ''));
      })
      .catch(() => { if (alive) setLastLoggedDate(''); });
    return () => { alive = false; };
  }, [entries.length]);

  const clientList = useMemo(() => {
    return Array.from(new Set([
      ...(clients || []),
      ...properties.filter((p) => p?.active !== false).map((p) => p.name),
      ...entries.map((e) => e.client),
      'One 8',
      'Zolo stays',
      'Dtr Shivajinagar',
      'Dtr Wakad',
    ])).map((n) => String(n || '').trim()).filter(Boolean).sort();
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

  const counts = useMemo(() => {
    const out = {};
    for (let i = 0; i < B2B_STATUS_FILTERS.length; i += 1) out[B2B_STATUS_FILTERS[i].id] = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const st = entries[i].status;
      for (let j = 0; j < B2B_STATUS_FILTERS.length; j += 1) {
        const fid = B2B_STATUS_FILTERS[j].id;
        if (matchesFilter(st, fid)) out[fid] += 1;
      }
    }
    return out;
  }, [entries]);
  const list = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (!matchesFilter(e.status, filter)) return false;
      if (!q) return true;
      const hay = `${e.client || ''} ${displayB2bClientName(e.client)} ${e.batchNo || ''} ${e.date || ''} ${e.note || ''} ${(e.items || []).map((i) => i.name).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [entries, filter, deferredSearchQuery]);
  const listWin = useRenderWindow(list, { initialCount: 60, step: 60, resetKey: `${filter}|${deferredSearchQuery}|${range?.from}|${range?.to}` });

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

  const b2bRevenueChartOption = useMemo(() => {
    const topClients = [...businessTally.items].slice(0, 8).reverse();
    return {
      grid: { left: 10, right: 32, top: 10, bottom: 20, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const p = params?.[0];
          if (!p) return '';
          const rev = topClients[p.dataIndex];
          if (!rev) return '';
          return `<b>${rev.client}</b><br/>Revenue: <b>₹${Math.round(rev.revenue).toLocaleString('en-IN')}</b><br/>${fmtKg(rev.kg)} · ${rev.batches} batch${rev.batches === 1 ? '' : 'es'}`;
        },
      },
      xAxis: {
        type: 'value',
        axisLabel: { formatter: (v) => (v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${v}`) },
      },
      yAxis: {
        type: 'category',
        data: topClients.map((b) => (b.client.length > 18 ? `${b.client.slice(0, 17)}…` : b.client)),
      },
      series: [
        {
          name: 'Revenue',
          type: 'bar',
          barMaxWidth: 18,
          data: topClients.map((b) => ({ value: Math.round(b.revenue), client: b.client })),
          itemStyle: {
            borderRadius: [0, 6, 6, 0],
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 1,
              y2: 0,
              colorStops: [
                { offset: 0, color: '#2563eb' },
                { offset: 1, color: '#38bdf8' },
              ],
            },
          },
        },
      ],
    };
  }, [businessTally.items]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
      {/* Clear B2B Ledger Header + Aaalay Cycle Badge */}
      <div
        className="ck-bento"
        style={{ padding: 0, overflow: 'hidden' }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid var(--ck-border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ck-accent-2)' }}>
              <Building2 size={16} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <span>B2B Institutional Ledger</span>
                <StatusPill tone="blue" size="xs" label={rangeLabel(range)} />
                <MetricFormulaEye
                  title="B2B Batch Reconciliation"
                  formula="Total kg, pieces & revenue summed across verified managerB2bEntries"
                  algorithm="Hostel and commercial batches stay separated from B2C retail orders so bulk loads never skew consumer AOV."
                  source="B2BTab.jsx · managerB2bEntries"
                />
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', marginTop: 1 }}>
                Hostels, hotels &amp; corporate batches logged separately from retail orders
              </div>
            </div>
          </div>
          {aalayCycleRange && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                borderRadius: 8,
                background: 'var(--ck-violet-soft)',
                border: '1px solid var(--ck-violet-border)',
                color: 'var(--ck-violet)',
                fontSize: 11.5,
                fontWeight: 600,
              }}
            >
              <Calendar size={12} />
              <span>Aaalay cycle: 25th–24th ({rangeLabel(aalayCycleRange)})</span>
            </div>
          )}
        </div>

        {/* 4-Cell Hairline KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: 1,
            background: 'var(--ck-border)',
          }}
        >
          {[
            { label: filter === 'cancelled' ? 'Cancelled Value' : 'B2B Revenue', val: `₹${Math.round(businessTally.grandTotal.revenue).toLocaleString('en-IN')}`, sub: `${businessTally.items.length} ${filter === 'cancelled' ? 'cancelled' : 'active'} clients` },
            { label: filter === 'cancelled' ? 'Cancelled Batches' : 'Active Batches', val: businessTally.grandTotal.batches, sub: filter === 'cancelled' ? 'Excluded from totals' : `${counts.todo || 0} pending review` },
            { label: 'Total Weight', val: fmtKg(businessTally.grandTotal.kg), sub: 'Across filtered batches' },
            { label: 'Total Clothes', val: `${businessTally.grandTotal.clothes.toLocaleString('en-IN')} pcs`, sub: 'Logged garment count' },
          ].map((k) => (
            <div key={k.label} style={{ background: 'var(--ck-surface)', padding: '11px 15px' }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)' }}>{k.label}</div>
              <div className="tabular" style={{ fontSize: 20, fontWeight: 700, color: 'var(--ck-text)', marginTop: 3 }}>
                {typeof k.val === 'number' ? <RollingNumber value={k.val} /> : k.val}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 1 }}>{k.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Top Hostels & Clients Throughput/Revenue Chart */}
      {businessTally.items.length > 0 && (
        <CockpitChart
          title="Top Hostels & Clients (Revenue)"
          subtitle="Click a bar to filter batches by client"
          height={Math.min(260, Math.max(150, businessTally.items.slice(0, 8).length * 28 + 44))}
          option={b2bRevenueChartOption}
          onChartClick={(p) => {
            if (p?.data?.client) setSearchQuery((prev) => (prev === p.data.client ? '' : p.data.client));
          }}
        />
      )}

      {/* Main Responsive Split: Entries | Sticky Business Tally */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
          gap: 14,
          alignItems: 'start',
        }}
        className="ck-b2b-split"
      >
        <style>{`@media (min-width: 980px) { .ck-b2b-split { grid-template-columns: minmax(0, 1fr) 310px !important; } }`}</style>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          {!isViewer && (
            <PropertiesForDay date={range.to} properties={properties} entries={entries} onPick={(p) => { setPickedClient(p.name); setQuickPickDate(range.to); }} />
          )}

          {/* Clean 1-Row Filter + Search + Cards/Table Switcher */}
          <div className="ck-surface" style={{ padding: '9px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'inline-flex', gap: 3, padding: 3, borderRadius: 9, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', flexWrap: 'wrap' }}>
              {B2B_STATUS_FILTERS.map((f) => (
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
                  {f.label} ({counts[f.id]})
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ck-text-muted)' }} />
                <input
                  type="text"
                  className="ck-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Client, batch, item…"
                  style={{ paddingLeft: 28, height: 32, minWidth: 170, fontSize: 12 }}
                />
              </div>
              <div style={{ display: 'inline-flex', padding: 2, borderRadius: 8, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
                <button type="button" onClick={() => setViewMode('cards')} title="Cards view" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 26, borderRadius: 6, border: 'none', cursor: 'pointer', background: viewMode === 'cards' ? 'var(--ck-surface)' : 'transparent', color: viewMode === 'cards' ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}>
                  <LayoutGrid size={13} />
                </button>
                <button type="button" onClick={() => setViewMode('table')} title="Table view" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 26, borderRadius: 6, border: 'none', cursor: 'pointer', background: viewMode === 'table' ? 'var(--ck-surface)' : 'transparent', color: viewMode === 'table' ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}>
                  <Table2 size={13} />
                </button>
              </div>
            </div>
          </div>

          {entries.length === 0 ? (
            <EmptyState
              title="No B2B entries for these dates"
              sub={lastLoggedDate
                ? `Last B2B batch logged on ${fmtDay(lastLoggedDate)}. Tap “Add B2B Entry” to log a new batch.`
                : 'Tap “Add B2B Entry” to log a client batch.'}
            />
          ) : list.length === 0 ? (
            <EmptyState title="No matches" sub="Try another filter or search term." />
          ) : viewMode === 'table' ? (
            <div className="ck-table-wrap">
              <table className="ck-table" style={{ minWidth: 720 }}>
                <thead>
                  <tr>
                    <th>Client &amp; Batch</th>
                    <th>Date</th>
                    <th style={{ textAlign: 'right' }}>Weight</th>
                    <th style={{ textAlign: 'right' }}>Clothes</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {listWin.visible.map((e) => {
                    const countOnDate = isHostel99Client(e.client) ? (h99CountsByDate[e.date] || 1) : 1;
                    const displayKg = num(e.kg) > 0 ? num(e.kg) : calculateBatchWeight(e.items);
                    const displayAmount = calculateB2bBatchRevenue(e, countOnDate);
                    const isManual = hasManualB2bAmount(e);
                    return (
                      <tr key={e.id}>
                        <td>
                          <div style={{ fontWeight: 600, color: 'var(--ck-text)' }}>{displayB2bClientName(e.client)}</div>
                          <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                            Batch {e.batchNo}{e.students > 0 ? ` · ${e.students} students` : ''}{e.note ? ` · ${e.note}` : ''}
                          </div>
                        </td>
                        <td className="tabular" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{fmtDay(e.date)}</td>
                        <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{displayKg > 0 ? fmtKg(displayKg) : '—'}</td>
                        <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{e.clothes} pcs</td>
                        <td className="tabular" style={{ textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700 }}>
                          ₹{displayAmount.toLocaleString('en-IN')}
                          <span style={{ marginLeft: 5, fontSize: 9.5, fontWeight: 700, padding: '1px 4px', borderRadius: 4, background: isManual ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)', color: isManual ? 'var(--ck-warn)' : 'var(--ck-accent-2)' }}>
                            {isManual ? 'M' : 'A'}
                          </span>
                        </td>
                        <td><StatusBadge status={e.status} locked={!!e.adminLockedAt} /></td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 4 }}>
                            {e.photoUrl && (
                              <button type="button" className="ck-icon-btn" style={{ width: 26, height: 26 }} title="View challan photo" onClick={() => setZoomPhoto({ url: e.photoUrl, title: `${displayB2bClientName(e.client)} (Batch ${e.batchNo})` })}>
                                <Camera size={12} />
                              </button>
                            )}
                            {!isViewer && !e.adminLockedAt && (
                              <>
                                <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setEditingPayment(e)}>Amount</button>
                                <button type="button" className="ck-btn-secondary" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => setEditing(e)}>Edit</button>
                                {e.status !== 'cancelled' && (
                                  <button type="button" className="ck-btn-ghost" style={{ padding: '4px 7px', fontSize: 11, color: 'var(--ck-danger)' }} title="Cancel batch" onClick={() => setCancelling(e)}>
                                    Cancel
                                  </button>
                                )}
                                {allowDelete && (
                                  <button type="button" className="ck-icon-btn" style={{ width: 26, height: 26, color: 'var(--ck-danger)' }} title="Delete batch" onClick={() => setDeleting(e)}>
                                    <Trash2 size={12} />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {listWin.visible.map((e) => (
                <EntryRow
                  key={e.id}
                  entry={e}
                  isViewer={isViewer}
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

          {listWin.hasMore && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '12px 0 4px' }}>
              <div ref={listWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
              <button
                type="button"
                className="ck-btn-secondary"
                onClick={listWin.showMore}
                style={{ fontSize: 12, padding: '6px 14px' }}
              >
                Show more ({listWin.remaining} remaining)
              </button>
            </div>
          )}

          <StoreReference
            range={range}
            entries={entries}
            isViewer={isViewer}
            onImportRow={(r) => {
              setPickedClient(r.client);
              setQuickPickDate(range.to);
              setImportDraft({
                clothes: r.clothes || '',
                note: `Imported from Store App Records (${r.orders || 1} order${r.orders === 1 ? '' : 's'})`,
              });
            }}
          />
        </div>

        <BusinessTallySidebar range={range} items={businessTally.items} grandTotal={businessTally.grandTotal} />
      </div>

      {!isViewer && (adding || editing || pickedClient) && (
        <EntrySheet
          entry={editing}
          countOnDate={editing && isHostel99Client(editing.client) ? (h99CountsByDate[editing.date] || 1) : 1}
          getCountOnDate={(clientName, dateKey) => (isHostel99Client(clientName) ? (h99CountsByDate[dateKey] || 1) : 1)}
          defaultDate={quickPickDate || range.to}
          defaultFrom={quickPickDate || range.from}
          defaultTo={quickPickDate || range.to}
          defaultClient={pickedClient}
          defaultClothes={importDraft?.clothes ?? ''}
          defaultNote={importDraft?.note ?? ''}
          clients={clientList}
          properties={properties}
          onClose={() => { setEditing(null); setPickedClient(null); setImportDraft(null); setQuickPickDate(''); onAddClose(); }}
          onDelete={allowDelete ? setDeleting : undefined}
        />
      )}
      {!isViewer && editingPayment && (
        <B2bPaymentSheet
          entry={editingPayment}
          countOnDate={isHostel99Client(editingPayment.client) ? (h99CountsByDate[editingPayment.date] || 1) : 1}
          onClose={() => setEditingPayment(null)}
        />
      )}
      {!isViewer && cancelling && (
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
          await deleteB2bEntry(deleting.id, { skipReport: false, reason });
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
