import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, MapPin, Plus, Search, X } from 'lucide-react';
import { ALL_PUNE_AREAS, normalizeAreaKey } from '../../lib/puneAreas';
import { useOverlayEscape } from '../../lib/overlayStack';

export default function ManagerAreaPickerModal({
  open,
  title,
  subtitle,
  initialAreas = [],
  claimedByOther = new Map(),
  showApplyAllShelvesOption = false,
  onSave,
  onClose,
}) {
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState('');
  const [customArea, setCustomArea] = useState('');
  const [applyAllShelves, setApplyAllShelves] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);
  const startedOnBackdropRef = useRef(false);

  useOverlayEscape(open && !saving, onClose);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSelected(Array.isArray(initialAreas) ? [...initialAreas] : []);
      setSearch('');
      setCustomArea('');
      setApplyAllShelves(false);
      setError('');
    }
    wasOpenRef.current = Boolean(open);
  }, [open, initialAreas]);

  const selectedKeys = useMemo(
    () => new Set(selected.map((x) => normalizeAreaKey(x)).filter(Boolean)),
    [selected],
  );

  const toggleArea = (areaName) => {
    const key = normalizeAreaKey(areaName);
    if (!key) return;
    setSelected((prev) => {
      const exists = prev.some((x) => normalizeAreaKey(x) === key || x.toLowerCase() === areaName.toLowerCase());
      if (exists) {
        return prev.filter((x) => normalizeAreaKey(x) !== key && x.toLowerCase() !== areaName.toLowerCase());
      }
      return [...prev, areaName];
    });
  };

  const filteredAreas = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = ALL_PUNE_AREAS.filter((a) => !q || a.name.toLowerCase().includes(q) || a.pincode.includes(q));
    const customList = selected.filter(
      (s) => !ALL_PUNE_AREAS.some((a) => normalizeAreaKey(a.name) === normalizeAreaKey(s)),
    );
    return {
      list,
      customList: customList.filter((c) => !q || c.toLowerCase().includes(q)),
    };
  }, [search, selected]);

  if (!open) return null;

  const modalContent = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9700,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(6px)',
        padding: 16,
      }}
      onMouseDown={(e) => { startedOnBackdropRef.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (startedOnBackdropRef.current && e.target === e.currentTarget && !saving) onClose?.();
        startedOnBackdropRef.current = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="ck-bento"
        style={{
          width: '100%',
          maxWidth: 580,
          background: 'var(--ck-surface)',
          border: '1px solid var(--ck-border-strong)',
          boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '14px 18px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>
              <MapPin size={16} style={{ color: 'var(--ck-accent-2)' }} />
              <span>{title}</span>
            </div>
            {subtitle && <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', marginTop: 2 }}>{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ck-btn-ghost"
            style={{ padding: 6, borderRadius: 8 }}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-text-muted)', pointerEvents: 'none' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search area name or pincode..."
              className="ck-input"
              style={{ paddingLeft: 32, fontSize: 12.5, fontWeight: 600 }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 240, overflowY: 'auto', padding: 10, background: 'var(--ck-surface-2)', borderRadius: 12, border: '1px solid var(--ck-border)' }}>
            {filteredAreas.list.map((area) => {
              const areaKey = normalizeAreaKey(area.name);
              const isSel = selectedKeys.has(areaKey);
              const otherOwner = claimedByOther.get(areaKey) || claimedByOther.get(area.name.toLowerCase());
              return (
                <button
                  key={area.name}
                  type="button"
                  onClick={() => toggleArea(area.name)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: isSel ? '1px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
                    background: isSel ? 'var(--ck-accent)' : 'var(--ck-surface)',
                    color: isSel ? '#fafafa' : 'var(--ck-text-dim)',
                  }}
                >
                  {isSel && <Check size={11} />}
                  <span>{area.name}</span>
                  {area.isWebsiteArea && (
                    <span
                      style={{
                        borderRadius: 4,
                        padding: '1px 4px',
                        fontSize: 9,
                        fontWeight: 800,
                        background: isSel ? 'rgba(255,255,255,0.22)' : 'var(--ck-accent-soft)',
                        color: isSel ? '#fafafa' : 'var(--ck-accent-2)',
                      }}
                    >
                      Website
                    </span>
                  )}
                  {otherOwner && !isSel && (
                    <span style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--ck-warn)' }}>({otherOwner})</span>
                  )}
                </button>
              );
            })}
            {filteredAreas.customList.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => toggleArea(name)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  borderRadius: 8,
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: '1px solid var(--ck-accent)',
                  background: 'var(--ck-accent)',
                  color: '#fafafa',
                }}
              >
                <Check size={11} /> {name}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <input
              value={customArea}
              onChange={(e) => setCustomArea(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const clean = customArea.trim();
                  if (clean) {
                    toggleArea(clean);
                    setCustomArea('');
                  }
                }
              }}
              placeholder="Add custom locality..."
              className="ck-input"
              style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}
            />
            <button
              type="button"
              onClick={() => {
                const clean = customArea.trim();
                if (clean) {
                  toggleArea(clean);
                  setCustomArea('');
                }
              }}
              className="ck-btn-secondary"
              style={{ fontWeight: 700 }}
            >
              <Plus size={12} /> Add
            </button>
          </div>

          {showApplyAllShelvesOption && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', fontSize: 12, fontWeight: 700, color: 'var(--ck-text-dim)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={applyAllShelves}
                onChange={(e) => setApplyAllShelves(e.target.checked)}
              />
              <span>Also overwrite custom shelf areas on this rack</span>
            </label>
          )}
          {error && (
            <div style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
              {error}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
          <button
            type="button"
            onClick={() => setSelected([])}
            className="ck-btn-ghost"
          >
            Clear All
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              className="ck-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                setError('');
                try {
                  await onSave(selected, { applyAllShelves });
                  onClose();
                } catch (err) {
                  setError(err?.message || 'Could not save areas.');
                } finally {
                  setSaving(false);
                }
              }}
              className="ck-btn-primary"
            >
              {saving ? 'Saving...' : `Save Areas (${selected.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
