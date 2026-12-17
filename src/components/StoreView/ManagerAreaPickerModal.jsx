import React, { useEffect, useMemo, useState } from 'react';
import { Check, MapPin, Plus, Search, X } from 'lucide-react';
import { ALL_PUNE_AREAS, normalizeAreaKey } from '../../lib/puneAreas';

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

  useEffect(() => {
    if (open) {
      setSelected(Array.isArray(initialAreas) ? [...initialAreas] : []);
      setSearch('');
      setCustomArea('');
      setApplyAllShelves(false);
    }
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

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.55)',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 580,
          borderRadius: 16,
          background: '#fff',
          boxShadow: '0 24px 50px rgba(15, 23, 42, 0.25)',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '14px 18px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 900, color: '#0f172a' }}>
              <MapPin size={16} color="#2563eb" />
              <span>{title}</span>
            </div>
            {subtitle && <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: 4 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: '#94a3b8' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search area name or pincode..."
              style={{
                width: '100%',
                border: '1px solid #cbd5e1',
                borderRadius: 10,
                padding: '8px 12px 8px 30px',
                fontSize: 12,
                fontWeight: 600,
                outline: 'none',
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 240, overflowY: 'auto', padding: 10, background: '#f8fafc', borderRadius: 12, border: '1px solid #e2e8f0' }}>
            {filteredAreas.list.map((area) => {
              const isSel = selectedKeys.has(area.name.toLowerCase());
              const otherOwner = claimedByOther.get(area.name.toLowerCase());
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
                    border: isSel ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: isSel ? '#2563eb' : '#fff',
                    color: isSel ? '#fff' : '#334155',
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
                        background: isSel ? 'rgba(255,255,255,0.22)' : '#eff6ff',
                        color: isSel ? '#fff' : '#1d4ed8',
                      }}
                    >
                      Website
                    </span>
                  )}
                  {otherOwner && !isSel && (
                    <span style={{ fontSize: 9.5, fontWeight: 700, color: '#b45309' }}>({otherOwner})</span>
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
                  border: '1px solid #2563eb',
                  background: '#2563eb',
                  color: '#fff',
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
              style={{ flex: 1, border: '1px solid #cbd5e1', borderRadius: 10, padding: '7px 10px', fontSize: 12, fontWeight: 600 }}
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
              className="jb-btn"
              style={{ padding: '7px 12px', fontWeight: 800 }}
            >
              <Plus size={12} /> Add
            </button>
          </div>

          {showApplyAllShelvesOption && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, border: '1px solid #e2e8f0', background: '#f8fafc', fontSize: 12, fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={applyAllShelves}
                onChange={(e) => setApplyAllShelves(e.target.checked)}
              />
              <span>Also overwrite custom shelf areas on this rack</span>
            </label>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid #e2e8f0', background: '#f8fafc' }}>
          <button
            type="button"
            onClick={() => setSelected([])}
            style={{ border: '1px solid #cbd5e1', background: '#fff', color: '#475569', borderRadius: 10, padding: '7px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
          >
            Clear All
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              style={{ border: '1px solid #cbd5e1', background: '#fff', color: '#475569', borderRadius: 10, padding: '7px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onSave(selected, { applyAllShelves });
                  onClose();
                } finally {
                  setSaving(false);
                }
              }}
              style={{ border: 'none', background: '#2563eb', color: '#fff', borderRadius: 10, padding: '8px 16px', fontSize: 12, fontWeight: 800, cursor: 'pointer', opacity: saving ? 0.6 : 1 }}
            >
              {saving ? 'Saving...' : `Save Areas (${selected.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
