import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Search, X } from 'lucide-react';
import { SlideOverDrawer } from '../ui';
import { MANAGER_EXPLAINER_GROUPS, MANAGER_EXPLAINERS } from '../../lib/managerExplainers';

/**
 * Interactive Logic & Algorithms Guide drawer for the Manager Dashboard.
 * Opens directly on the active tab's rules and supports live search across all algorithms.
 */
export default function ManagerLogicGuideDrawer({ open, onClose, initialGroup = 'overview' }) {
  const [selectedGroup, setSelectedGroup] = useState(
    MANAGER_EXPLAINERS[initialGroup] ? initialGroup : 'overview',
  );
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) {
      setSelectedGroup(MANAGER_EXPLAINERS[initialGroup] ? initialGroup : 'overview');
      setQuery('');
    }
  }, [open, initialGroup]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return MANAGER_EXPLAINER_GROUPS.filter((g) => g.id === selectedGroup);
    }
    return MANAGER_EXPLAINER_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((item) =>
        `${g.tabLabel} ${item.title} ${item.formula} ${item.algorithm} ${(item.rules || []).join(' ')} ${item.source}`
          .toLowerCase()
          .includes(q),
      ),
    })).filter((g) => g.items.length > 0);
  }, [query, selectedGroup]);

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title="Logic & Algorithms Guide"
      subtitle="Exact formulas, routing rules, SLA tiers, and scoring behind every Manager number"
      widthClass="max-w-[560px]"
      zIndex={9400}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--ck-text)' }}>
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
                    padding: '5px 10px',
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
                  {item.source && (
                    <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', borderTop: '1px solid var(--ck-border)', paddingTop: 5 }}>
                      Code ref: <span style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--ck-text-dim)' }}>{item.source}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </SlideOverDrawer>
  );
}
