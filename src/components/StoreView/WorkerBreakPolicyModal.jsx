import React, { useState } from 'react';
import { Clock, Coffee, X } from 'lucide-react';
import {
  BREAK_POLICY_MODES,
  computeWindowSpanMins,
  formatBreakPolicySummary,
  normalizeBreakPolicyPayload,
} from '../../lib/orderBagDetails';

const PRESETS = [
  {
    id: 'no_break',
    label: 'No breaks (0m)',
    patch: {
      break_policy_mode: 'no_break',
      break_duration_mins: 0,
      break_window_allowance_mins: 0,
      break_window_start: '',
      break_window_end: '',
      break_grace_mins: 0,
      break_max_splits: 0,
      break_enforce_window: false,
    },
  },
  {
    id: '60_anytime',
    label: '60m anytime',
    patch: {
      break_policy_mode: 'anytime',
      break_duration_mins: 60,
      break_window_allowance_mins: 60,
      break_window_start: '',
      break_window_end: '',
      break_grace_mins: 0,
      break_max_splits: 1,
      break_enforce_window: false,
    },
  },
  {
    id: '60_in_75_window',
    label: '60m in 13:00–14:15 (75m window)',
    patch: {
      break_policy_mode: 'window_capped',
      break_duration_mins: 60,
      break_window_allowance_mins: 60,
      break_window_start: '13:00',
      break_window_end: '14:15',
      break_grace_mins: 5,
      break_max_splits: 1,
      break_enforce_window: false,
    },
  },
  {
    id: '75_with_60_window',
    label: '75m budget · 60m in 13:00–14:15',
    patch: {
      break_policy_mode: 'window_capped',
      break_duration_mins: 75,
      break_window_allowance_mins: 60,
      break_window_start: '13:00',
      break_window_end: '14:15',
      break_grace_mins: 5,
      break_max_splits: 2,
      break_enforce_window: false,
    },
  },
  {
    id: 'split_lunch_tea',
    label: '60m Split (2 breaks)',
    patch: {
      break_policy_mode: 'split_flexible',
      break_duration_mins: 60,
      break_window_allowance_mins: 45,
      break_window_start: '13:00',
      break_window_end: '14:00',
      break_grace_mins: 5,
      break_max_splits: 2,
      break_enforce_window: false,
    },
  },
  {
    id: '30_anytime',
    label: '30m anytime',
    patch: {
      break_policy_mode: 'anytime',
      break_duration_mins: 30,
      break_window_allowance_mins: 30,
      break_window_start: '',
      break_window_end: '',
      break_grace_mins: 0,
      break_max_splits: 1,
      break_enforce_window: false,
    },
  },
];

export function extractBreakPolicyFromWorker(w = {}) {
  const hasTotal = w.break_duration_mins !== undefined && w.break_duration_mins !== null && w.break_duration_mins !== '';
  const hasAllow = w.break_allowance_mins !== undefined && w.break_allowance_mins !== null && w.break_allowance_mins !== '';
  const base = hasTotal ? Number(w.break_duration_mins) : hasAllow ? Number(w.break_allowance_mins) : 60;
  const safeBase = Number.isFinite(base) ? Math.max(0, base) : 60;
  const isNoBreak = w.break_policy_mode === 'no_break' || ((hasTotal || hasAllow) && safeBase === 0);
  if (isNoBreak) {
    return {
      break_duration_mins: 0,
      break_policy_mode: 'no_break',
      break_window_start: '',
      break_window_end: '',
      break_window_allowance_mins: 0,
      break_grace_mins: 0,
      break_max_splits: 0,
      break_enforce_window: false,
    };
  }
  const hasWinAllow = w.break_window_allowance_mins !== undefined && w.break_window_allowance_mins !== null && w.break_window_allowance_mins !== '';
  return {
    break_duration_mins: safeBase,
    break_policy_mode: w.break_policy_mode || 'anytime',
    break_window_start: w.break_window_start || '',
    break_window_end: w.break_window_end || '',
    break_window_allowance_mins: hasWinAllow ? Math.max(0, Number(w.break_window_allowance_mins) || 0) : safeBase,
    break_grace_mins: Number(w.break_grace_mins ?? 0),
    break_max_splits: Number(w.break_max_splits ?? (w.break_policy_mode === 'split_flexible' ? 2 : 1)),
    break_enforce_window: Boolean(w.break_enforce_window),
  };
}

export default function WorkerBreakPolicyModal({ worker, onClose, onSave }) {
  const [policy, setPolicy] = useState(() => extractBreakPolicyFromWorker(worker));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  if (!worker) return null;

  const set = (patch) => setPolicy((prev) => ({ ...prev, ...patch }));
  const mode = policy.break_policy_mode || 'anytime';
  const isNoBreak = mode === 'no_break' || (policy.break_duration_mins !== '' && policy.break_duration_mins != null && Number(policy.break_duration_mins) <= 0);
  const winSpan = computeWindowSpanMins(policy.break_window_start, policy.break_window_end);
  const showWindow =
    !isNoBreak &&
    (mode === 'window_capped' ||
      mode === 'fixed_window' ||
      mode === 'split_flexible' ||
      Boolean(policy.break_window_start || policy.break_window_end));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      const clean = normalizeBreakPolicyPayload(policy);
      await onSave(worker, { ...clean, _policyOnly: true });
      onClose?.();
    } catch (e2) {
      setErr(e2?.message || 'Could not update break policy.');
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" style={{ zIndex: 9800 }} onClick={() => !saving && onClose?.()}>
      <form
        className="modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 32, height: 32, borderRadius: 9, background: '#eff6ff', color: '#1d4ed8', display: 'grid', placeItems: 'center' }}>
              <Coffee size={16} />
            </span>
            <div>
              <h3 style={{ margin: 0 }}>Edit Break Policy · {worker.name}</h3>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                Configure total break time, allowed duration inside a period window, and grace rules.
              </div>
            </div>
          </div>
          <button type="button" className="modal-close" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => set(p.patch)}
                style={{
                  border: `1px solid ${p.id === 'no_break' && isNoBreak ? '#1e3a8a' : '#bfdbfe'}`,
                  background: p.id === 'no_break' && isNoBreak ? '#1e3a8a' : '#eff6ff',
                  color: p.id === 'no_break' && isNoBreak ? '#ffffff' : '#1e40af',
                  borderRadius: 8,
                  padding: '4px 9px',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', gridColumn: isNoBreak ? '1 / -1' : undefined }}>
              Policy Mode
              <select
                className="form-input"
                style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                value={isNoBreak ? 'no_break' : mode}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === 'no_break') {
                    set({
                      break_policy_mode: 'no_break',
                      break_duration_mins: 0,
                      break_window_allowance_mins: 0,
                      break_window_start: '',
                      break_window_end: '',
                      break_grace_mins: 0,
                      break_max_splits: 0,
                      break_enforce_window: false,
                    });
                    return;
                  }
                  const patch = {
                    break_policy_mode: next,
                    ...(isNoBreak ? { break_duration_mins: 60, break_window_allowance_mins: 60, break_max_splits: 1 } : {}),
                  };
                  if ((next === 'window_capped' || next === 'fixed_window') && !policy.break_window_start) {
                    patch.break_window_start = '13:00';
                    patch.break_window_end = '14:15';
                  }
                  if (next === 'split_flexible' && Number(policy.break_max_splits || 1) < 2) {
                    patch.break_max_splits = 2;
                  }
                  set(patch);
                }}
              >
                {BREAK_POLICY_MODES.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>

            {isNoBreak ? (
              <div style={{ gridColumn: '1 / -1', padding: '10px 12px', borderRadius: 10, border: '1px solid #cbd5e1', background: '#f1f5f9', color: '#1e293b', fontSize: 12, fontWeight: 700 }}>
                No breaks allowed — Break buttons are hidden in the Store App for this worker.
              </div>
            ) : (
              <>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                  Total Break Budget (mins)
                  <input
                    type="number"
                    min={0}
                    max={240}
                    className="form-input"
                    style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                    value={policy.break_duration_mins}
                    onChange={(e) => {
                      const val = e.target.value;
                      set({
                        break_duration_mins: val,
                        ...(mode === 'anytime' ? { break_window_allowance_mins: val } : {}),
                        ...(val !== '' && Number(val) <= 0 ? { break_policy_mode: 'no_break' } : {}),
                      });
                    }}
                  />
                </label>

                {showWindow ? (
                  <>
                    <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                      Window Start (IST)
                      <input
                        type="time"
                        className="form-input"
                        style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                        value={policy.break_window_start || ''}
                        onChange={(e) => set({ break_window_start: e.target.value })}
                      />
                    </label>

                    <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                      Window End (IST){winSpan > 0 ? ` · ${winSpan}m span` : ''}
                      <input
                        type="time"
                        className="form-input"
                        style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                        value={policy.break_window_end || ''}
                        onChange={(e) => set({ break_window_end: e.target.value })}
                      />
                    </label>

                    <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                      Allowed Inside Window (mins)
                      <input
                        type="number"
                        min={0}
                        max={240}
                        className="form-input"
                        style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                        value={policy.break_window_allowance_mins}
                        onChange={(e) => set({ break_window_allowance_mins: e.target.value })}
                      />
                    </label>
                  </>
                ) : (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <button
                      type="button"
                      onClick={() => set({ break_policy_mode: 'window_capped', break_window_start: '13:00', break_window_end: '14:15' })}
                      style={{ border: 'none', background: 'none', color: '#2563eb', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, padding: 0 }}
                    >
                      <Clock size={12} /> + Configure specific break time window (e.g. 60m within 75m period)
                    </button>
                  </div>
                )}

                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                  Grace Buffer (mins)
                  <input
                    type="number"
                    min={0}
                    max={60}
                    className="form-input"
                    style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                    value={policy.break_grace_mins}
                    onChange={(e) => set({ break_grace_mins: e.target.value })}
                  />
                </label>

                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                  Max Breaks / Shift
                  <select
                    className="form-input"
                    style={{ marginTop: 4, marginBottom: 0, fontWeight: 700 }}
                    value={policy.break_max_splits}
                    onChange={(e) => set({ break_max_splits: Number(e.target.value) })}
                  >
                    <option value={1}>1 break per shift</option>
                    <option value={2}>Up to 2 splits (lunch + tea)</option>
                    <option value={3}>Up to 3 splits</option>
                  </select>
                </label>
              </>
            )}
          </div>

          {showWindow && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, color: '#1e293b', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(policy.break_enforce_window)}
                onChange={(e) => set({ break_enforce_window: e.target.checked })}
              />
              Strict Store App block outside allowed window or split limit
            </label>
          )}

          <div style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid #bfdbfe', background: '#eff6ff', color: '#1e3a8a', fontSize: 12, fontWeight: 700 }}>
            Preview: {formatBreakPolicySummary(normalizeBreakPolicyPayload(policy))}
          </div>

          {err && <div className="form-error">{err}</div>}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-action-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Break Policy'}
          </button>
        </div>
      </form>
    </div>
  );
}
