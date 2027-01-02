import React, { Suspense, useDeferredValue, useState, useEffect, useMemo } from 'react';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { Plus, Trash2, Unlink, Loader2, ShoppingBag } from 'lucide-react';
import { auth, db, subscribeJuteBags, addJuteBag, unassignJuteBag, deleteJuteBag } from '../../firebase';
import { bagDisplayCode, bagIsInCirculation } from '../../lib/darkStore';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
import useRenderWindow from '../../hooks/useRenderWindow';
import { ConfirmDeleteSheet } from '../Ops/shared';
const ManagerManualBagOrderModal = lazyWithRetry(() => import('../StoreView/ManagerManualBagOrderModal'));

const FILTERS = [
  { key: 'all', label: 'In the system' },
  { key: 'used', label: 'In use' },
  { key: 'free', label: 'Unassigned' },
];

const fmtWhen = (ts) => {
  const d = ts?.toDate?.();
  return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
};

// Natural sort so "2" < "10" and "ANDES-9" < "ANDES-12".
const byId = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' });

const describeError = (err) => (err?.code === 'permission-denied' ? 'No permission to change jute bags.' : err?.message || 'Something went wrong.');

export default function JuteBagsSection({ canEdit = false, isViewer = false }) {
  const allowEdit = Boolean(canEdit && !isViewer);
  const [bags, setBags] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [newId, setNewId] = useState('');
  const [busy, setBusy] = useState(''); // bag id (or 'add') being worked on
  const [pendingAction, setPendingAction] = useState(null); // { kind: 'unassign' | 'delete', bag }
  const [inspectedBag, setInspectedBag] = useState(null);
  const [storeSlots, setStoreSlots] = useState([]);
  const [storeRacks, setStoreRacks] = useState([]);

  useEffect(() => subscribeJuteBags(
    (list) => setBags(list.sort(byId)),
    (err) => { console.error(err); setError('Could not load jute bags. Check Firestore permissions.'); setBags([]); },
  ), []);

  const openBagInspector = async (bag) => {
    setInspectedBag(bag);
    if (storeSlots.length === 0) {
      const [slotsSnap, layoutSnap] = await Promise.all([
        getDocs(collection(db, 'dark_store_slots')).catch(() => null),
        getDoc(doc(db, 'dark_store_config', 'layout')).catch(() => null),
      ]);
      if (slotsSnap) {
        setStoreSlots(slotsSnap.docs.map((d) => ({ slotId: d.id, ...d.data() })));
      }
      if (layoutSnap?.exists()) {
        setStoreRacks(layoutSnap.data()?.racks || []);
      }
    }
  };

  const used = useMemo(() => (bags || []).filter(bagIsInCirculation), [bags]);
  const counts = { all: bags?.length || 0, used: used.length, free: (bags?.length || 0) - used.length };

  const shown = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return (bags || []).filter((b) => {
      if (filter === 'used' && !bagIsInCirculation(b)) return false;
      if (filter === 'free' && bagIsInCirculation(b)) return false;
      if (!q) return true;
      return [b.id, bagDisplayCode(b), b.current_order_id, b.current_customer_name].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [bags, filter, deferredSearch]);
  const bagsWin = useRenderWindow(shown, { initialCount: 60, step: 60, resetKey: `${filter}|${deferredSearch}` });

  const run = async (key, fn, { rethrow = false } = {}) => {
    if (!allowEdit) return;
    setBusy(key);
    setError('');
    try { await fn(); } catch (err) {
      console.error(err);
      setError(describeError(err));
      if (rethrow) throw err;
    } finally { setBusy(''); }
  };

  const handleAdd = (e) => {
    e.preventDefault();
    run('add', async () => { await addJuteBag(newId); setNewId(''); });
  };
  const handleUnassign = (b) => {
    setPendingAction({ kind: 'unassign', bag: b });
  };
  const handleDelete = (b) => {
    setPendingAction({ kind: 'delete', bag: b });
  };

  return (
    <section className="ck-bento inv-section" id="inv-jutebags" style={{ padding: 16 }}>
      <div className="inv-section-head">
        <div className="panel-title" style={{ marginBottom: 0 }}><ShoppingBag size={16} /> Jute bags</div>
        <span className="inv-hint">Live from the rider app</span>
      </div>

      {bags === null ? (
        <div className="loading-state"><Loader2 size={18} className="spin" /><span>Loading bags…</span></div>
      ) : (
        <>
          <div className="jb-stats">
            {FILTERS.map((f) => (
              <button key={f.key} type="button" className={`jb-stat ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>
                <strong>{counts[f.key]}</strong><span>{f.label}</span>
              </button>
            ))}
          </div>

          <div className="jb-toolbar">
            <input className="ck-input" placeholder="Search bag, order or customer" value={search} onChange={(e) => setSearch(e.target.value)} />
            {allowEdit && (
              <form onSubmit={handleAdd} style={{ display: 'flex', gap: 8, flex: 1, minWidth: 220 }}>
                <input className="ck-input" placeholder="New bag ID, e.g. ANDES-125" value={newId} onChange={(e) => setNewId(e.target.value)} style={{ margin: 0, flex: 1 }} />
                <button type="submit" className="ck-btn-primary" disabled={!newId.trim() || busy === 'add'}>
                  {busy === 'add' ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}<span>Add bag</span>
                </button>
              </form>
            )}
          </div>

          {error && <div className="form-error" style={{ marginBottom: 10 }}>{error}</div>}

          <div className="jb-list">
            {shown.length === 0 && <div className="inv-hint" style={{ padding: 10 }}>No bags here.</div>}
            {bagsWin.visible.map((b) => {
              const inUse = bagIsInCirculation(b);
              const displayCode = bagDisplayCode(b);
              return (
                <div key={b.id} className="jb-row">
                  <span>
                    <button
                      type="button"
                      onClick={() => openBagInspector(b)}
                      title={`Inspect timeline & details for bag ${displayCode}`}
                      style={{
                        border: '1px solid var(--ck-accent-border)',
                        background: 'var(--ck-accent-soft)',
                        color: 'var(--ck-accent-2)',
                        borderRadius: 7,
                        padding: '2px 8px',
                        fontFamily: 'monospace',
                        fontWeight: 800,
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                    >
                      {displayCode}
                    </button>{' '}
                    {inUse ? <span className="badge badge-amber">In use</span> : <span className="badge badge-sky">Free</span>}
                  </span>
                  <em>
                    {inUse
                      ? `${b.current_customer_name || 'Customer'} · order ${b.current_order_id || '—'}${fmtWhen(b.assigned_at) ? ` · since ${fmtWhen(b.assigned_at)}` : ''}`
                      : fmtWhen(b.updated_at) ? `Free since ${fmtWhen(b.updated_at)}` : ''}
                  </em>
                  {allowEdit && (
                    <span className="jb-actions">
                      {inUse && (
                        <button type="button" className="ck-btn-secondary" style={{ fontSize: 11.5, padding: '5px 10px' }} disabled={!!busy} onClick={() => handleUnassign(b)}>
                          {busy === b.id ? <Loader2 size={12} className="spin" /> : <Unlink size={12} />} Unassign
                        </button>
                      )}
                      <button type="button" className="ck-btn-secondary" style={{ fontSize: 11.5, padding: '5px 10px', color: 'var(--ck-rose)' }} disabled={!!busy || inUse}
                        title={inUse ? 'Unassign before deleting' : 'Delete bag'} onClick={() => handleDelete(b)}>
                        <Trash2 size={12} /> Delete
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {bagsWin.hasMore && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, paddingTop: 10 }}>
              <div ref={bagsWin.sentinelRef} style={{ height: 1, width: '100%' }} aria-hidden="true" />
              <button
                type="button"
                className="ck-btn-secondary"
                style={{ fontSize: 12, padding: '6px 14px' }}
                onClick={bagsWin.showMore}
              >
                Show more ({bagsWin.visible.length} of {bagsWin.total})
              </button>
            </div>
          )}
        </>
      )}
      {pendingAction && (
        <ConfirmDeleteSheet
          title={pendingAction.kind === 'delete' ? `Delete Jute Bag ${pendingAction.bag.id}` : `Unassign Bag ${pendingAction.bag.id}`}
          consequences={
            pendingAction.kind === 'delete'
              ? [
                  `Permanently removes jute bag ${pendingAction.bag.id} from Firestore.`,
                  'Floor workers and riders will no longer be able to scan or assign this bag.',
                ]
              : [
                  `Unassigns bag ${pendingAction.bag.id} from ${pendingAction.bag.current_customer_name || 'its order'}.`,
                  'Removes the bag link from its current order and returns the bag to Unassigned.',
                ]
          }
          requireKeyword={pendingAction.kind === 'delete' ? 'DELETE' : ''}
          confirmLabel={pendingAction.kind === 'delete' ? 'Delete bag' : 'Unassign bag'}
          onConfirm={() =>
            pendingAction.kind === 'delete'
              ? run(pendingAction.bag.id, () => deleteJuteBag(pendingAction.bag.id), { rethrow: true })
              : run(pendingAction.bag.id, () => unassignJuteBag(pendingAction.bag.id), { rethrow: true })
          }
          onClose={() => setPendingAction(null)}
        />
      )}
      {inspectedBag && (
        <Suspense fallback={null}>
          <ManagerManualBagOrderModal
            bag={(bags || []).find((x) => x.id === inspectedBag.id) || inspectedBag}
            bags={bags || []}
            slots={storeSlots}
            racks={storeRacks}
            user={auth.currentUser}
            canEdit={allowEdit}
            canDeleteBag={allowEdit}
            onSelectBag={(nb) => nb && setInspectedBag(nb)}
            onClose={() => setInspectedBag(null)}
            onSaved={() => {}}
          />
        </Suspense>
      )}
    </section>
  );
}
