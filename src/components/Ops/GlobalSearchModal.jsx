import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, X, Loader2, ClipboardList, Building2, Users, Bike, Package, Clock, ArrowRight,
} from 'lucide-react';
import { searchEverythingInManager } from '../../firebase';

const GLOBAL_HISTORY_KEY = 'andes_mgr_global_search_history_v1';
const MAX_HISTORY = 8;

function readHistory() {
  try {
    const raw = window.localStorage.getItem(GLOBAL_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  try {
    window.localStorage.setItem(GLOBAL_HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  } catch {
    // ignore storage errors
  }
}

const CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'orders', label: 'Orders', Icon: ClipboardList },
  { id: 'b2b', label: 'B2B', Icon: Building2 },
  { id: 'customers', label: 'Customers', Icon: Users },
  { id: 'riders', label: 'Riders', Icon: Bike },
  { id: 'bags', label: 'Bags', Icon: Package },
];

export default function GlobalSearchModal({
  open,
  onClose,
  initialQuery = '',
  b2cRows = [],
  b2bEntries = [],
  onSelectOrder,
  onSelectB2b,
  onSelectCustomer,
  onSelectRider,
  onSelectBag,
}) {
  const [query, setQuery] = useState(() => String(initialQuery || ''));
  const [activeCat, setActiveCat] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState({ orders: [], b2b: [], customers: [], riders: [], bags: [] });
  const [history, setHistory] = useState(() => readHistory());
  const inputRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) return undefined;
    setQuery(String(initialQuery || ''));
    setActiveCat('all');
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const trimmed = query.trim();

  useEffect(() => {
    if (!open) return undefined;
    if (trimmed.length < 2 && !/^\d+$/.test(trimmed.replace(/^#/, ''))) {
      seqRef.current += 1;
      setLoading(false);
      setError('');
      setResults({ orders: [], b2b: [], customers: [], riders: [], bags: [] });
      return undefined;
    }

    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchEverythingInManager(trimmed, { b2cRows, b2bEntries });
        if (seq !== seqRef.current) return;
        setResults(res);
        setLoading(false);
        setHistory((prev) => {
          const next = [trimmed, ...prev.filter((x) => x.toLowerCase() !== trimmed.toLowerCase())].slice(0, MAX_HISTORY);
          saveHistory(next);
          return next;
        });
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err?.message || 'Search failed. Please try again.');
        setLoading(false);
      }
    }, 300);

    return () => window.clearTimeout(timer);
  }, [open, trimmed, b2cRows, b2bEntries]);

  const counts = useMemo(() => ({
    orders: results.orders.length,
    b2b: results.b2b.length,
    customers: results.customers.length,
    riders: results.riders.length,
    bags: results.bags.length,
    all: results.orders.length + results.b2b.length + results.customers.length + results.riders.length + results.bags.length,
  }), [results]);

  if (!open) return null;

  const showSection = (id) => activeCat === 'all' || activeCat === id;
  const pickOrder = (o) => { onSelectOrder?.(o); onClose?.(); };
  const pickB2b = (e) => { onSelectB2b?.(e); onClose?.(); };
  const pickCustomer = (c) => { onSelectCustomer?.(c); onClose?.(); };
  const pickRider = (r) => { onSelectRider?.(r); onClose?.(); };
  const pickBag = (b) => { onSelectBag?.(b); onClose?.(); };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9600,
        background: 'rgba(11, 19, 41, 0.58)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: 'clamp(12px, 6vh, 64px) 12px 12px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Search everything"
        style={{
          width: '100%',
          maxWidth: 680,
          maxHeight: '86vh',
          background: '#ffffff',
          borderRadius: 18,
          boxShadow: '0 24px 60px rgba(11, 19, 41, 0.35)',
          border: '1px solid #e2e8f0',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Top Input */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid #e2e8f0' }}>
          {loading ? (
            <Loader2 size={18} className="spin" style={{ color: '#2563eb', flexShrink: 0 }} />
          ) : (
            <Search size={18} style={{ color: '#2563eb', flexShrink: 0 }} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search everything: #order, phone, customer, B2B, rider, or bag code…"
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              fontSize: 15,
              fontWeight: 600,
              color: '#0f172a',
              background: 'transparent',
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(''); inputRef.current?.focus(); }}
              style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, padding: '4px 8px', fontSize: 11.5, fontWeight: 700, color: '#475569', cursor: 'pointer' }}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, padding: 6, color: '#334155', cursor: 'pointer', flexShrink: 0 }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Category Filter Chips */}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', padding: '10px 14px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
          {CATEGORIES.map(({ id, label }) => {
            const active = activeCat === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveCat(id)}
                className={`chip ${active ? 'chip-active' : ''}`}
                style={{
                  whiteSpace: 'nowrap',
                  minHeight: 30,
                  padding: '0 10px',
                  fontSize: 12,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                {label} {trimmed ? `(${counts[id] ?? 0})` : ''}
              </button>
            );
          })}
        </div>

        {/* Results Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12 }}>
          {error && <div className="form-error" style={{ marginBottom: 10 }}>{error}</div>}

          {!trimmed ? (
            <div style={{ padding: '6px 4px' }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>
                {history.length > 0 ? 'Recent global searches' : 'Quick tips'}
              </div>
              {history.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {history.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setQuery(item)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        width: '100%', padding: '9px 10px', borderRadius: 10, border: '1px solid #f1f5f9',
                        background: '#ffffff', cursor: 'pointer', textAlign: 'left', fontSize: 13, color: '#0f172a',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Clock size={14} style={{ color: '#94a3b8' }} />
                        <span>{item}</span>
                      </span>
                      <ArrowRight size={13} style={{ color: '#94a3b8' }} />
                    </button>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: 13, color: '#64748b', margin: 0, lineHeight: 1.6 }}>
                  Type an order number (like <strong>3642</strong>), phone number, customer name, B2B hostel, rider name, or jute bag code to jump straight to it from anywhere.
                </p>
              )}
            </div>
          ) : loading && counts.all === 0 ? (
            <div style={{ padding: '36px 12px', textAlign: 'center', color: '#64748b', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <Loader2 size={16} className="spin" /> Searching across orders, B2B, customers, riders &amp; bags…
            </div>
          ) : counts.all === 0 ? (
            <div style={{ padding: '36px 12px', textAlign: 'center', color: '#64748b', fontSize: 13 }}>
              No matches found for <strong>“{trimmed}”</strong> anywhere.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {showSection('orders') && results.orders.length > 0 && (
                <section>
                  <div style={{ fontSize: 11, fontWeight: 800, color: '#1d4ed8', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <ClipboardList size={13} /> Orders ({results.orders.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {results.orders.map((o) => {
                      const ordNum = o.globalOrderNumber ? `#${o.globalOrderNumber}` : `#${String(o.id || '').slice(-6).toUpperCase()}`;
                      const name = o.userName || o.customerName || o.name || 'Customer';
                      const phone = o.userMobile || o.phoneNumber || o.mobile || '';
                      const amt = Number(o.totalCost ?? o.originalTotalCost ?? o.totalAmount ?? 0);
                      return (
                        <button
                          key={`go-${o.id}`}
                          type="button"
                          onClick={() => pickOrder(o)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                            width: '100%', padding: '10px 12px', borderRadius: 12,
                            border: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', textAlign: 'left',
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 800, fontSize: 13, color: '#0f172a', background: '#fef08a', padding: '1px 6px', borderRadius: 6 }}>{ordNum}</span>
                              <span style={{ fontWeight: 700, fontSize: 13, color: '#0f172a' }}>{name}</span>
                              {phone && <span style={{ fontSize: 12, color: '#475569' }}>{phone}</span>}
                            </div>
                            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {[o.status, o.area || o.areaZone, o.pickupDate || ''].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            <div style={{ fontWeight: 800, fontSize: 13, color: '#1d4ed8' }}>₹{Math.round(amt)}</div>
                            <div style={{ fontSize: 10.5, color: '#64748b', fontWeight: 600 }}>Open controls</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('b2b') && results.b2b.length > 0 && (
                <section>
                  <div style={{ fontSize: 11, fontWeight: 800, color: '#0369a1', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Building2 size={13} /> B2B ({results.b2b.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {results.b2b.map((e) => (
                      <button
                        key={`gb-${e.id}`}
                        type="button"
                        onClick={() => pickB2b(e)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                          width: '100%', padding: '10px 12px', borderRadius: 12,
                          border: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', textAlign: 'left',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 800, fontSize: 13, color: '#0f172a' }}>{e.client || e.clientName || e.hostel || e.propertyName || 'B2B Entry'}</div>
                          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                            {[e.date, e.kg ? `${e.kg} kg` : '', e.clothes ? `${e.clothes} pcs` : '', e.status].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                        <ArrowRight size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {showSection('customers') && results.customers.length > 0 && (
                <section>
                  <div style={{ fontSize: 11, fontWeight: 800, color: '#6d28d9', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Users size={13} /> Customers &amp; Subscribers ({results.customers.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {results.customers.map((c, idx) => (
                      <button
                        key={`gc-${c.uid || idx}`}
                        type="button"
                        onClick={() => pickCustomer(c)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                          width: '100%', padding: '10px 12px', borderRadius: 12,
                          border: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', textAlign: 'left',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 800, fontSize: 13, color: '#0f172a' }}>{c.name || 'Customer'}</span>
                            {c.hasActiveSub && (
                              <span style={{ fontSize: 10, fontWeight: 800, background: '#ede9fe', color: '#6d28d9', padding: '1px 6px', borderRadius: 999 }}>
                                {c.subscriptionPlanLabel || 'Pass Active'}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {[c.phone, c.email, c.address].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                        <ArrowRight size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {showSection('riders') && results.riders.length > 0 && (
                <section>
                  <div style={{ fontSize: 11, fontWeight: 800, color: '#0f766e', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Bike size={13} /> Riders ({results.riders.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {results.riders.map((r) => (
                      <button
                        key={`gr-${r.id}`}
                        type="button"
                        onClick={() => pickRider(r)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                          width: '100%', padding: '10px 12px', borderRadius: 12,
                          border: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', textAlign: 'left',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 800, fontSize: 13, color: '#0f172a' }}>{r.name || r.fullName || 'Rider'}</div>
                          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                            {[r.phone || r.mobile || r.phoneNumber, r.area, r.status].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                        <ArrowRight size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {showSection('bags') && results.bags.length > 0 && (
                <section>
                  <div style={{ fontSize: 11, fontWeight: 800, color: '#b45309', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Package size={13} /> Jute Bags ({results.bags.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {results.bags.map((b) => {
                      const code = b.bagCode || b.bag_code || b.code || b.id;
                      const linkedOrderId = b.current_order_id || b.currentOrderId || '';
                      return (
                        <button
                          key={`gbag-${b.id}`}
                          type="button"
                          onClick={() => pickBag(b)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                            width: '100%', padding: '10px 12px', borderRadius: 12,
                            border: '1px solid #e2e8f0', background: '#f8fafc', cursor: 'pointer', textAlign: 'left',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 800, fontSize: 13, color: '#0f172a' }}>{code}</div>
                            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
                              {[b.status, b.current_rack || b.rack ? `Rack ${b.current_rack || b.rack}` : '', b.customer_name || b.customerName || '', linkedOrderId ? 'Linked to order' : 'Unassigned'].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <ArrowRight size={14} style={{ color: '#94a3b8', flexShrink: 0 }} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 14px', borderTop: '1px solid #f1f5f9', background: '#f8fafc', fontSize: 11, color: '#64748b' }}>
          <span>Searches full database automatically</span>
          <span>Shortcut: <strong>Ctrl+K</strong> · <strong>Esc</strong> to close</span>
        </div>
      </div>
    </div>
  );
}
