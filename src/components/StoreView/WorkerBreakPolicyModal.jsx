import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, Coffee, X } from 'lucide-react';
import { useOverlayEscape } from '../../lib/overlayStack';
import {
  BREAK_POLICY_MODES,
  computeWindowSpanMins,
  formatBreakPolicySummary,
  hhmmToMins,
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
  const [policy, setPolicy] = useState(() => extractBreakPolicyFromWorker(worker || {}));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (worker) {
      setPolicy(extractBreakPolicyFromWorker(worker));
      setErr('');
    }
  }, [worker?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useOverlayEscape(Boolean(worker) && !saving, onClose);

  if (!worker || typeof document === 'undefined') return null;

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
    if (showWindow && policy.break_window_start && policy.break_window_end) {
      const s = hhmmToMins(policy.break_window_start);
      const en = hhmmToMins(policy.break_window_end);
      if (s != null && en != null && en <= s) {
        setErr('Window end time must be after window start time.');
        return;
      }
    }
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

  return createPortal(
    <div className="modal-overlay" style={{ zIndex: 9800, background: 'var(--ck-backdrop)' }} onClick={() => !saving && onClose?.()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={`Edit Break Policy for ${worker.name}`}
        className="ck-bento"
        style={{ width: '100%', maxWidth: 540, background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)', overflow: 'hidden', display: 'flex', flexDirection: 'column', maxHeight: '90vh' }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 34, height: 34, borderRadius: 10, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <Coffee size={16} />
            </span>
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: 'var(--ck-text)' }}>Edit Break Policy · {worker.name}</h3>
              <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)', marginTop: 2 }}>
                Configure total break time, allowed duration inside a period window, and grace rules.
              </div>
            </div>
          </div>
          <button type="button" className="ck-btn-ghost" disabled={saving} style={{ padding: 6, borderRadius: 8 }} onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PRESETS.map((p) => {
              const activeNoBreak = p.id === 'no_break' && isNoBreak;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => set(p.patch)}
                  style={{
                    border: `1px solid ${activeNoBreak ? 'var(--ck-accent)' : 'var(--ck-accent-border)'}`,
                    background: activeNoBreak ? 'var(--ck-accent)' : 'var(--ck-accent-soft)',
                    color: activeNoBreak ? '#fafafa' : 'var(--ck-accent-2)',
                    borderRadius: 8,
                    padding: '4px 9px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', gridColumn: isNoBreak ? '1 / -1' : undefined }}>
              Policy Mode
              <select
                className="ck-input"
                style={{ marginTop: 4, fontWeight: 700 }}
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
              <div style={{ gridColumn: '1 / -1', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface-2)', color: 'var(--ck-text)', fontSize: 12, fontWeight: 700 }}>
                No breaks allowed — Break buttons are hidden in the Store App for this worker.
              </div>
            ) : (
              <>
                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                  Total Break Budget (mins)
                  <input
                    type="number"
                    min={0}
                    max={240}
                    className="ck-input tabular"
                    style={{ marginTop: 4, fontWeight: 700 }}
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
                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                      Window Start (IST)
                      <input
                        type="time"
                        className="ck-input tabular"
                        style={{ marginTop: 4, fontWeight: 700 }}
                        value={policy.break_window_start || ''}
                        onChange={(e) => set({ break_window_start: e.target.value })}
                      />
                    </label>

                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                      Window End (IST){winSpan > 0 ? ` · ${winSpan}m span` : ''}
                      <input
                        type="time"
                        className="ck-input tabular"
                        style={{ marginTop: 4, fontWeight: 700 }}
                        value={policy.break_window_end || ''}
                        onChange={(e) => set({ break_window_end: e.target.value })}
                      />
                    </label>

                    <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                      Allowed Inside Window (mins)
                      <input
                        type="number"
                        min={0}
                        max={240}
                        className="ck-input tabular"
                        style={{ marginTop: 4, fontWeight: 700 }}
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
                      style={{ border: 'none', background: 'none', color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, padding: 0 }}
                    >
                      <Clock size={12} /> + Configure specific break time window (e.g. 60m within 75m period)
                    </button>
                  </div>
                )}

                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                  Grace Buffer (mins)
                  <input
                    type="number"
                    min={0}
                    max={60}
                    className="ck-input tabular"
                    style={{ marginTop: 4, fontWeight: 700 }}
                    value={policy.break_grace_mins}
                    onChange={(e) => set({ break_grace_mins: e.target.value })}
                  />
                </label>

                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                  Max Breaks / Shift
                  <select
                    className="ck-input"
                    style={{ marginTop: 4, fontWeight: 700 }}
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
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(policy.break_enforce_window)}
                onChange={(e) => set({ break_enforce_window: e.target.checked })}
              />
              Strict Store App block outside allowed window or split limit
            </label>
          )}

          <div style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 700 }}>
            Preview: {formatBreakPolicySummary(normalizeBreakPolicyPayload(policy))}
          </div>

          {err && (
            <div style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
              {err}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, padding: '14px 20px', borderTop: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
          <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="ck-btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Break Policy'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
