import React, { useEffect, useMemo, useState } from 'react';
import {
  Bike,
  BookOpen,
  Compass,
  Edit3,
  Keyboard,
  Mic,
  MousePointerClick,
  Package,
  Search,
  User,
  X,
} from 'lucide-react';
import { SlideOverDrawer } from '../ui';
import { MANAGER_EXPLAINER_GROUPS, MANAGER_EXPLAINERS } from '../../lib/managerExplainers';
import { getShortcutLabels } from '../../lib/platformShortcuts';

export const CLICK_GUIDE_ITEMS = [
  {
    Icon: MousePointerClick,
    target: 'Click any Order row or card',
    result: 'Opens the 7-section Order Details drawer (journey stepper, items, bill, bags, full activity log, and cancellation attribution). Works identically across Orders, Walk-Ins, Dispatch, Delays, and Customer History.',
  },
  {
    Icon: Edit3,
    target: 'Click #Order ID (e.g. #3757)',
    result: 'Opens the Full Order Editor / Override workbench to adjust items, weights, pricing, dates, or status directly.',
  },
  {
    Icon: User,
    target: 'Click a Customer name',
    result: 'Opens the Customer Profile, past orders, subscription/pass status, and wallet drawer.',
  },
  {
    Icon: Package,
    target: 'Click a Bag code chip (e.g. DN9S)',
    result: 'Jumps straight to Floor & Bags and highlights that exact jute bag and rack slot.',
  },
  {
    Icon: Bike,
    target: 'Click a Rider name',
    result: 'Opens the Rider Profile drawer with shift status, active-leg load, completed orders, and area assignments.',
  },
  {
    Icon: Mic,
    target: 'Tap the Mic icon in any search bar',
    result: 'Starts voice search (Indian English). Say "order 3757", "hash 3630", a customer name, phone digits, or a Pune area like "Kothrud".',
  },
];

export const PRIORITY_TIER_ITEMS = [
  {
    tier: 'P0',
    tone: 'danger',
    label: 'Critical',
    detail: 'Pickup delayed 48h+ (2+ days), Delivery delayed 2+ days, or any Stuck order (3+ days / 72h+). Always sorted first.',
  },
  {
    tier: 'P1',
    tone: 'warn',
    label: 'High',
    detail: 'Pickup delayed 24 to 48h (1 day), Processing in-store delayed 1 to 2 days (24 to 72h), or Delivery delayed under 2 days.',
  },
  {
    tier: 'P2',
    tone: 'blue',
    label: 'Early Warning',
    detail: 'Pickup or Processing just past SLA (under 24h overdue). Catch these before they turn into P1/P0.',
  },
  {
    tier: 'HOLD',
    tone: 'violet',
    label: 'Customer Delayed',
    detail: 'Customer rescheduled, unavailable, unreachable, denied delivery, rider delivery issue, or rewash. Kept separate from ops delays.',
  },
  {
    tier: 'WALK-IN',
    tone: 'neutral',
    label: 'Store Walk-In',
    detail: 'Counter drop-offs and self-pickups, kept in their own Walk-Ins tab so they never distort rider delays.',
  },
];

/**
 * Unified Help, Click Guide & Logic Rules drawer for the Manager Dashboard.
 * Opens on "How to Click & Shortcuts" from the topbar `?` icon, or directly on
 * "Formulas & Rules" when triggered from a metric formula button.
 */
export default function ManagerLogicGuideDrawer({
  open,
  onClose,
  initialGroup = 'overview',
  initialMode = 'guide',
  isDeveloper = false,
}) {
  const [mode, setMode] = useState(initialMode);
  const [selectedGroup, setSelectedGroup] = useState(
    MANAGER_EXPLAINERS[initialGroup] ? initialGroup : 'overview',
  );
  const [query, setQuery] = useState('');
  const shortcuts = getShortcutLabels();

  useEffect(() => {
    if (open) {
      setMode(initialMode || 'guide');
      setSelectedGroup(MANAGER_EXPLAINERS[initialGroup] ? initialGroup : 'overview');
      setQuery('');
    }
  }, [open, initialGroup, initialMode]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return MANAGER_EXPLAINER_GROUPS.filter((g) => g.id === selectedGroup);
    }
    return MANAGER_EXPLAINER_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((item) =>
        `${g.tabLabel} ${item.title} ${item.formula} ${item.algorithm} ${(item.rules || []).join(' ')}`
          .toLowerCase()
          .includes(q),
      ),
    })).filter((g) => g.items.length > 0);
  }, [query, selectedGroup]);

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title="Help, Shortcuts & Logic Guide"
      subtitle="What each click does, voice search tips, and how every number is calculated"
      widthClass="max-w-[580px]"
      zIndex={9450}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
        {/* 2-Tab Mode Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 4,
            borderRadius: 10,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border)',
          }}
        >
          {[
            { id: 'guide', label: 'How to Click & Shortcuts', Icon: Compass },
            { id: 'rules', label: 'Formulas & Rules', Icon: BookOpen },
          ].map((t) => {
            const active = mode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setMode(t.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  minHeight: 36,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: `1px solid ${active ? 'var(--ck-border-strong)' : 'transparent'}`,
                  background: active ? 'var(--ck-surface)' : 'transparent',
                  color: active ? 'var(--ck-text)' : 'var(--ck-text-dim)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: 'var(--ck-font)',
                }}
              >
                <t.Icon size={13.5} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {mode === 'guide' ? (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-text-muted)' }}>
                Click Targets Across Every Screen
              </div>
              {CLICK_GUIDE_ITEMS.map((item) => {
                const ItemIcon = item.Icon || item.icon;
                return (
                <div
                  key={item.target}
                  className="ck-bento"
                  style={{
                    padding: '11px 13px',
                    borderRadius: 11,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 11,
                  }}
                >
                  <div
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      background: 'var(--ck-accent-soft)',
                      border: '1px solid var(--ck-accent-border)',
                      color: 'var(--ck-accent-2)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {ItemIcon ? <ItemIcon size={14} /> : null}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>{item.target}</div>
                    <div style={{ fontSize: 12, color: 'var(--ck-text-dim)', lineHeight: 1.45, marginTop: 2 }}>{item.result}</div>
                  </div>
                </div>
                );
              })}
            </div>

            <div className="ck-bento" style={{ padding: '12px 14px', borderRadius: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ck-text-muted)' }}>
                Priority Tiers (P0 / P1 / P2 / Hold)
              </div>
              {PRIORITY_TIER_ITEMS.map((p) => (
                <div
                  key={p.tier}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    borderTop: '1px solid var(--ck-border)',
                    paddingTop: 8,
                    fontSize: 12,
                  }}
                >
                  <span
                    className={`ck-pill ck-pill-xs ck-pill-${p.tone}`}
                    style={{ flexShrink: 0, minWidth: 60, justifyContent: 'center', marginTop: 1 }}
                  >
                    {p.tier}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, color: 'var(--ck-text)', fontSize: 12 }}>{p.label}</div>
                    <div style={{ color: 'var(--ck-text-dim)', lineHeight: 1.45, marginTop: 1 }}>{p.detail}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="ck-bento" style={{ padding: '12px 14px', borderRadius: 11, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                <Keyboard size={14} style={{ color: 'var(--ck-accent-2)' }} /> Keyboard Shortcuts
              </div>
              {[
                { keys: shortcuts.searchText, desc: 'Open global search across orders, customers, bags, riders, and settings' },
                { keys: '/all', desc: 'Type inside Orders search and press Enter to jump to global search' },
                { keys: shortcuts.lockText, desc: 'Lock screen immediately' },
                { keys: 'Esc', desc: 'Close the active drawer, menu, or dialog' },
              ].map((s) => (
                <div key={s.keys} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px', fontSize: 12, borderTop: '1px solid var(--ck-border)', paddingTop: 7 }}>
                  <span style={{ color: 'var(--ck-text-dim)', flex: '1 1 180px', minWidth: 0 }}>{s.desc}</span>
                  <span className="ck-kbd" style={{ flexShrink: 0, width: 'auto', padding: '0 7px' }}>{s.keys}</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <div style={{ position: 'relative' }}>
              <Search
                size={14}
                style={{
                  position: 'absolute',
                  left: 11,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--ck-text-muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                className="ck-input"
                type="text"
                placeholder="Search rules, SLA, racks, priority score, bill formula…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ paddingLeft: 34, paddingRight: query ? 32 : 12, width: '100%' }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  style={{
                    position: 'absolute',
                    right: 8,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--ck-text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {!query && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {MANAGER_EXPLAINER_GROUPS.map((g) => {
                  const active = g.id === selectedGroup;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setSelectedGroup(g.id)}
                      style={{
                        minHeight: 36,
                        padding: '6px 11px',
                        borderRadius: 999,
                        border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                        background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                        color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'var(--ck-font)',
                      }}
                    >
                      {g.tabLabel}
                    </button>
                  );
                })}
              </div>
            )}

            {filteredGroups.length === 0 ? (
              <div
                className="ck-bento"
                style={{
                  padding: 28,
                  textAlign: 'center',
                  color: 'var(--ck-text-muted)',
                  fontSize: 12.5,
                }}
              >
                No matching rules found for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.id} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, paddingTop: 2 }}>
                    <BookOpen size={14} style={{ color: 'var(--ck-accent-2)' }} />
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                        {group.tabLabel}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ck-text-muted)' }}>
                        {group.summary}
                      </div>
                    </div>
                  </div>

                  {group.items.map((item) => (
                    <div
                      key={item.id}
                      className="ck-bento"
                      style={{
                        padding: '13px 14px',
                        borderRadius: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                        {item.title}
                      </div>
                      {item.formula && (
                        <div
                          style={{
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontSize: 10.8,
                            lineHeight: 1.45,
                            color: 'var(--ck-accent-2)',
                            background: 'var(--ck-surface-2)',
                            border: '1px solid var(--ck-border)',
                            borderRadius: 8,
                            padding: '7px 9px',
                            overflowWrap: 'anywhere',
                            wordBreak: 'break-word',
                          }}
                        >
                          {item.formula}
                        </div>
                      )}
                      <div style={{ fontSize: 11.8, lineHeight: 1.48, color: 'var(--ck-text-dim)' }}>
                        {item.algorithm}
                      </div>
                      {Array.isArray(item.rules) && item.rules.length > 0 && (
                        <ul style={{ margin: 0, paddingLeft: 17, fontSize: 11.3, color: 'var(--ck-text-muted)', lineHeight: 1.5 }}>
                          {item.rules.map((r, i) => (
                            <li key={i} style={{ marginBottom: 2 }}>{r}</li>
                          ))}
                        </ul>
                      )}
                      {isDeveloper && item.source && (
                        <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', borderTop: '1px solid var(--ck-border)', paddingTop: 5 }}>
                          Ref: <span style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--ck-text-dim)' }}>{item.source}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))
            )}
          </>
        )}
      </div>
    </SlideOverDrawer>
  );
}
