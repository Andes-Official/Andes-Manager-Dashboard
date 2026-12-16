import React, { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Coffee,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Footprints,
  Grid3X3,
  KeyRound,
  Layers,
  MapPin,
  MessageSquareWarning,
  MoveRight,
  Package,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  Trash2,
  UserCheck,
  WashingMachine,
  X,
} from 'lucide-react';
import { auth, db } from '../../firebase';
import { recordManagerDeletionReport } from '../../lib/deletionReports';
import { ConfirmDeleteSheet } from '../Ops/shared';
import ManagerManualBagOrderModal from './ManagerManualBagOrderModal';
import {
  BAG_STAGES,
  bagDisplayCode,
  bagIsInCirculation,
  generateQrDataUrl,
  generateShortCode,
  isShortCode,
  laneMeta,
  parseBagCode,
  printBagStickers,
  purposeMeta,
  stageMeta,
  WORKFLOW_LANES,
} from '../../lib/darkStore';

const STORE_SECTIONS = [
  { id: 'floor', label: 'Floor Map & Racks', icon: Grid3X3 },
  { id: 'priority', label: 'Live Priority Queue', icon: Star },
  { id: 'orders', label: 'Store Orders (B2C)', icon: Layers },
  { id: 'scan', label: 'Scan / Lookup Bag', icon: QrCode },
  { id: 'bags', label: 'Jute Bags & Stickers', icon: Package },
  { id: 'footwear', label: 'Footwear & Bags (2-Day)', icon: Footprints },
  { id: 'ops', label: 'Complaints, Machines & Shifts', icon: WashingMachine },
];

const SHELF_ORDER = ['U', '1', '2', '3', '4'];
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function fmtTime(val) {
  if (!val) return '—';
  const d = typeof val?.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
}

function fmtDate(val) {
  if (!val) return '—';
  const d = typeof val?.toDate === 'function' ? val.toDate() : new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
}

const tsToMs = (val) => {
  if (!val) return null;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  if (typeof val === 'number' && Number.isFinite(val)) return val < 1e12 ? val * 1000 : val;
  const p = Date.parse(val);
  return Number.isNaN(p) ? null : p;
};

export default function StoreViewHub({
  isAdmin,
  permissions = {},
  section: controlledSection,
  onSectionChange,
  selectedRack: controlledRack,
  onRackChange,
}) {
  const [localSection, setLocalSection] = useState('floor');
  const section = controlledSection || localSection;
  const setSection = (val) => {
    const next = typeof val === 'function' ? val(section) : val;
    setLocalSection(next);
    if (onSectionChange) onSectionChange(next);
  };
  const [toast, setToast] = useState('');
  const [overrideTarget, setOverrideTarget] = useState(null);

  const canDeleteBags = Boolean(isAdmin || permissions?.canDelete);
  const canEditStoreConfig = Boolean(isAdmin || permissions?.canEditDarkStore);
  const canEditOrdersBags = Boolean(isAdmin || permissions?.canEditDarkStoreOrders);

  // Live Firestore state (mirrors everything from andes_now_store + dark_store_*)
  const [layout, setLayout] = useState(null);
  const [slots, setSlots] = useState([]);
  const [bags, setBags] = useState([]);
  const [orders, setOrders] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [machineLogs, setMachineLogs] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [todayShifts, setTodayShifts] = useState([]);
  const [workerActivityLogs, setWorkerActivityLogs] = useState([]);
  const [activityWorkerFilter, setActivityWorkerFilter] = useState('all');

  // Floor map state
  const [localRack, setLocalRack] = useState('A');
  const selectedRack = controlledRack || localRack;
  const setSelectedRack = (val) => {
    const next = typeof val === 'function' ? val(selectedRack) : val;
    setLocalRack(next);
    if (onRackChange) onRackChange(next);
  };
  const [selectedSlotId, setSelectedSlotId] = useState(null);

  // Live Priority Queue sort & filter state
  const [pqSearch, setPqSearch] = useState('');
  const [pqSortBy, setPqSortBy] = useState('score'); // score | age | code | slot | customer | lane | stage
  const [pqSortDir, setPqSortDir] = useState('desc'); // desc | asc
  const [pqStatusFilter, setPqStatusFilter] = useState('all'); // all | pinned | delayed | on_time
  const [pqLaneFilter, setPqLaneFilter] = useState('all');

  // Store Orders filter & sort
  const [orderView, setOrderView] = useState('unprocessed'); // unprocessed | ready
  const [orderSearch, setOrderSearch] = useState('');
  const [orderSortBy, setOrderSortBy] = useState('created'); // created | orderNumber | customer | status
  const [orderSortDir, setOrderSortDir] = useState('desc');
  const [maxStaleHours, setMaxStaleHours] = useState(200);
  const [showStaleOnly, setShowStaleOnly] = useState(false);

  // Bag Scanner / Lookup state
  const [scanInput, setScanInput] = useState('');
  const [lookedUpBagId, setLookedUpBagId] = useState('');

  // Bag Migration / Sticker Studio state
  const [bagFilter, setBagFilter] = useState('all');
  const [bagSearch, setBagSearch] = useState('');
  const [bagSortBy, setBagSortBy] = useState('code'); // code | slot | age | customer
  const [bagSortDir, setBagSortDir] = useState('asc');
  const [selectedBagIds, setSelectedBagIds] = useState(() => new Set());
  const [stickerModal, setStickerModal] = useState(null);
  const [stickerHeader, setStickerHeader] = useState('ANDES LAUNDRY');
  const [stickerFooter, setStickerFooter] = useState('');
  const [stickerCols, setStickerCols] = useState(3);
  const [showLegacy, setShowLegacy] = useState(true);
  const [previewQr, setPreviewQr] = useState('');

  // Revealed worker PINs
  const [revealedPins, setRevealedPins] = useState(() => new Set());
  const [confirmStoreAction, setConfirmStoreAction] = useState(null); // { kind: 'delete_bag' | 'reopen_shift', target }

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200);
  };

  // Core listeners: floor layout, slots, bags + top KPI counts (orders, today shifts, complaints)
  useEffect(() => {
    const unsubs = [];
    let active = true;
    let cartFallbackUnsub = null;
    const normComplaintMs = (c) => tsToMs(c?.createdAt) ?? tsToMs(c?.updatedAt) ?? tsToMs(c?.timestamp) ?? 0;

    const onSubErr = (label) => (err) => {
      console.error(`StoreViewHub ${label} listener failed:`, err);
      notify(`${label}: ${err?.message || 'sync error'}`);
    };

    unsubs.push(onSnapshot(doc(db, 'dark_store_config', 'layout'), (s) => {
      if (s.exists()) setLayout(s.data());
    }, onSubErr('floor layout')));
    unsubs.push(onSnapshot(collection(db, 'dark_store_slots'), (s) => {
      setSlots(s.docs.map((d) => ({ slotId: d.id, ...d.data() })));
    }, onSubErr('slots')));
    unsubs.push(onSnapshot(collection(db, 'jute_bags'), (s) => {
      const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' }));
      setBags(list);
    }, onSubErr('jute bags')));
    unsubs.push(onSnapshot(
      query(collection(db, 'worker_shifts'), where('date', '==', todayIst())),
      (s) => setTodayShifts(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      onSubErr('worker shifts'),
    ));
    unsubs.push(onSnapshot(
      query(collection(db, 'normal_complaint'), limit(40)),
      (s) => {
        const rows = s.docs.map((d) => ({ id: d.id, ...d.data() }));
        rows.sort((a, b) => normComplaintMs(b) - normComplaintMs(a));
        setComplaints(rows);
      },
      onSubErr('complaints'),
    ));
    unsubs.push(onSnapshot(
      query(collection(db, 'cartdetails'), orderBy('createdAt', 'desc'), limit(300)),
      (s) => setOrders(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {
        if (!active || cartFallbackUnsub) return;
        cartFallbackUnsub = onSnapshot(
          query(collection(db, 'cartdetails'), limit(300)),
          (s) => setOrders(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
          onSubErr('orders'),
        );
      },
    ));
    return () => {
      active = false;
      if (cartFallbackUnsub) cartFallbackUnsub();
      unsubs.forEach((u) => u());
    };
  }, []);

  // Lazy-attach machine logs & workers only on Ops tab
  useEffect(() => {
    if (section !== 'ops') return undefined;
    const unsubs = [
      onSnapshot(
        query(collection(db, 'machine_logs'), orderBy('startedAt', 'desc'), limit(40)),
        (s) => setMachineLogs(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => {},
      ),
      onSnapshot(collection(db, 'salary_workers'), (s) => {
        setWorkers(s.docs.map((d) => ({ id: d.id, ...d.data() })));
      }, () => {}),
      onSnapshot(
        query(collection(db, 'worker_activity_logs'), where('date', '==', todayIst())),
        (s) => {
          const list = s.docs.map((d) => ({ id: d.id, ...d.data() }));
          list.sort((a, b) => Number(b.timestampMs || 0) - Number(a.timestampMs || 0));
          setWorkerActivityLogs(list);
        },
        () => {},
      ),
    ];
    return () => unsubs.forEach((u) => u());
  }, [section]);

  useEffect(() => {
    let alive = true;
    const first = stickerModal?.[0];
    if (!first) { setPreviewQr(''); return undefined; }
    const code = first.pending_short_code || first.short_code || first.id;
    generateQrDataUrl(code, 200).then((url) => { if (alive) setPreviewQr(url); });
    return () => { alive = false; };
  }, [stickerModal]);

  const racks = layout?.racks || [];
  const landmarks = layout?.landmarks || [];

  const bagsBySlot = useMemo(() => {
    const m = new Map();
    for (const b of bags) {
      if (!b.slot_id) continue;
      if (!m.has(b.slot_id)) m.set(b.slot_id, []);
      m.get(b.slot_id).push(b);
    }
    return m;
  }, [bags]);

  const slotsByRack = useMemo(() => {
    const m = new Map();
    for (const s of slots) {
      if (!m.has(s.rackCode)) m.set(s.rackCode, []);
      m.get(s.rackCode).push(s);
    }
    return m;
  }, [slots]);

  const existingCodes = useMemo(() => {
    const set = new Set();
    for (const b of bags) {
      set.add(String(b.id || '').toUpperCase());
      if (b.short_code) set.add(String(b.short_code).toUpperCase());
      if (b.pending_short_code) set.add(String(b.pending_short_code).toUpperCase());
    }
    return set;
  }, [bags]);

  // Same active B2C store orders split as andes_now_store Dashboard.dart
  const inFlightOrders = useMemo(() => {
    const done = new Set(['delivered', 'delivered_at_next_door', 'completed', 'cancelled', 'archived', 'order placed']);
    return orders.filter((o) => {
      const st = String(o.status || '').toLowerCase().trim();
      return st && !done.has(st);
    });
  }, [orders]);

  const unprocessedOrders = useMemo(
    () => inFlightOrders.filter((o) => String(o.zoneStatus || o.status || '').toLowerCase().trim() !== 'ready for delivery'),
    [inFlightOrders],
  );
  const readyOrders = useMemo(
    () => inFlightOrders.filter((o) => String(o.zoneStatus || o.status || '').toLowerCase().trim() === 'ready for delivery'),
    [inFlightOrders],
  );

  const footwearOrders = useMemo(() => {
    return orders.filter((o) => {
      const st = String(o.status || '').toLowerCase().trim();
      if (['delivered', 'completed', 'cancelled', 'archived'].includes(st)) return false;
      if (o.hasShoes || o.shoeStage || (o.shoePairs && o.shoePairs > 0)) return true;
      const raw = JSON.stringify(o.services || o.bags || '').toLowerCase();
      return /shoe|sneaker|loafer|sandal|crocs|birkenstock|backpack|trolley|hand bag|laptop bag|leather bag|duffle/.test(raw);
    });
  }, [orders]);

  const lookedUpBag = useMemo(() => {
    if (!lookedUpBagId) return null;
    const clean = parseBagCode(lookedUpBagId).toUpperCase();
    return bags.find((b) => {
      if (String(b.id || '').toUpperCase() === clean) return true;
      if (String(b.short_code || '').toUpperCase() === clean) return true;
      if (String(b.pending_short_code || '').toUpperCase() === clean) return true;
      return (b.legacy_ids || []).some((x) => String(x).toUpperCase() === clean);
    }) || null;
  }, [bags, lookedUpBagId]);

  const lookedUpOrder = useMemo(() => {
    if (!lookedUpBag?.current_order_id) return null;
    return orders.find((o) => o.id === lookedUpBag.current_order_id) || null;
  }, [lookedUpBag, orders]);

  // Actions
  const moveBagToSlot = async (bag, targetSlotId) => {
    const cleanTarget = String(targetSlotId || '').trim().toUpperCase();
    if (!cleanTarget) return;
    if (slots.length > 0 && !slots.some((s) => s.slotId === cleanTarget)) {
      window.alert(`Slot "${cleanTarget}" does not exist on the floor map.`);
      return;
    }
    try {
      await runTransaction(db, async (tx) => {
        const bagRef = doc(db, 'jute_bags', bag.id);
        const bagSnap = await tx.get(bagRef);
        const liveSlotId = bagSnap.exists() ? (bagSnap.data()?.slot_id || '') : (bag.slot_id || '');
        const newSlotRef = doc(db, 'dark_store_slots', cleanTarget);
        const newSlotSnap = await tx.get(newSlotRef);
        const oldSlotRef = liveSlotId && liveSlotId !== cleanTarget ? doc(db, 'dark_store_slots', liveSlotId) : null;
        const oldSlotSnap = oldSlotRef ? await tx.get(oldSlotRef) : null;

        tx.set(bagRef, { slot_id: cleanTarget, updated_at: serverTimestamp() }, { merge: true });
        if (oldSlotSnap && oldSlotSnap.exists()) {
          const nextOldIds = (oldSlotSnap.data()?.bagIds || []).filter((x) => x !== bag.id);
          tx.set(oldSlotRef, { bagIds: nextOldIds, usedUnits: nextOldIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
        const existingNewIds = newSlotSnap.exists() ? (newSlotSnap.data()?.bagIds || []) : [];
        const nextIds = Array.from(new Set([...existingNewIds, bag.id]));
        tx.set(newSlotRef, { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      });
      notify(`Moved ${bagDisplayCode(bag)} -> ${cleanTarget}`);
    } catch (err) {
      notify(err?.message || `Failed to move ${bagDisplayCode(bag)}`);
    }
  };

  const togglePinBag = async (bag, pinned) => {
    let note = '';
    if (pinned) {
      note = window.prompt(`Priority note for ${bagDisplayCode(bag)} (shown at top of worker queue):`, bag.priority_pin_note || 'Heavy load — process first') ?? '';
    }
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        priority_pinned: pinned,
        priority_pin_note: pinned ? note : '',
        priority_pinned_at: pinned ? serverTimestamp() : null,
        priority_pinned_by: pinned ? (auth.currentUser?.email || 'manager') : null,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(pinned ? `Pinned ${bagDisplayCode(bag)} to top` : `Unpinned ${bagDisplayCode(bag)}`);
    } catch (err) {
      notify(err?.message || 'Failed to update pin');
    }
  };

  const overrideBagStage = async (bag, newStage) => {
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        bag_stage: newStage,
        updated_at: serverTimestamp(),
        last_scanned_by: auth.currentUser?.email || 'manager',
        last_scanned_at: serverTimestamp(),
      }, { merge: true });
      notify(`Updated ${bagDisplayCode(bag)} -> ${stageMeta(newStage).label}`);
    } catch (err) {
      notify(err?.message || 'Failed to update stage');
    }
  };

  const overrideBagLane = async (bag, newLane) => {
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        service_lane: newLane,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(`Re-tagged ${bagDisplayCode(bag)} -> ${laneMeta(newLane).label}`);
    } catch (err) {
      notify(err?.message || 'Failed to update lane');
    }
  };

  const generateBagQr = async (bag) => {
    try {
      const code = generateShortCode(existingCodes);
      await setDoc(doc(db, 'jute_bags', bag.id), {
        pending_short_code: code,
        qr_version: 2,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(`Generated 4-char QR ${code} for ${bag.id}`);
    } catch (err) {
      notify(err?.message || 'Failed to generate QR');
    }
  };

  const confirmPasted = async (bag) => {
    const code = bag.pending_short_code || bag.short_code;
    if (!code) return;
    if (!window.confirm(`Mark QR "${code}" as physically pasted on bag "${bag.id}"?`)) return;
    const legacyIds = Array.from(new Set([...(bag.legacy_ids || []), bag.id]));
    try {
      await setDoc(doc(db, 'jute_bags', bag.id), {
        short_code: code,
        pending_short_code: null,
        legacy_ids: legacyIds,
        pasted_confirmed_at: serverTimestamp(),
        pasted_confirmed_by: auth.currentUser?.email || 'manager',
        qr_version: 2,
        updated_at: serverTimestamp(),
      }, { merge: true });
      notify(`Activated ${code} as primary QR`);
    } catch (err) {
      notify(err?.message || 'Failed to activate QR');
    }
  };

  const addNewBag = async () => {
    const countRaw = window.prompt('How many new 4-char jute bags to create? (1–30)', '1');
    if (!countRaw) return;
    const count = Math.max(1, Math.min(30, Number(countRaw) || 1));
    const batch = writeBatch(db);
    const tmp = new Set(existingCodes);
    const created = [];
    for (let i = 0; i < count; i += 1) {
      const code = generateShortCode(tmp);
      tmp.add(code);
      const obj = {
        id: code,
        bag_id: code,
        short_code: code,
        pending_short_code: code,
        legacy_ids: [],
        status: 'unassigned',
        qr_version: 2,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };
      batch.set(doc(db, 'jute_bags', code), obj, { merge: true });
      created.push(obj);
    }
    try {
      await batch.commit();
      notify(`Created ${created.length} new 4-char bag${created.length === 1 ? '' : 's'}`);
      setStickerModal(created);
    } catch (err) {
      notify(err?.message || 'Failed to create bags');
    }
  };

  const deleteBag = (bag) => {
    setConfirmStoreAction({ kind: 'delete_bag', target: bag });
  };

  const executeDeleteBag = async (bag, reason) => {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'jute_bags', bag.id));
    if (bag.slot_id) {
      const oldS = slots.find((s) => s.slotId === bag.slot_id);
      if (oldS) {
        const nextIds = (oldS.bagIds || []).filter((x) => x !== bag.id);
        batch.set(doc(db, 'dark_store_slots', bag.slot_id), { bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() }, { merge: true });
      }
    }
    await batch.commit();
    await recordManagerDeletionReport(db, auth, {
      category: 'jute_bag_delete',
      actionLabel: `Deleted jute bag ${bag.id}`,
      reason,
      records: [bag],
    });
    notify(`Deleted bag ${bag.id}`);
  };

  const resetWorkerPin = async (w) => {
    const next = window.prompt(`Reset 4-digit passcode for ${w.name}:`, w.pin_code || String(Math.floor(1000 + Math.random() * 9000)));
    if (!next) return;
    if (!/^\d{4}$/.test(next.trim())) {
      window.alert('Passcode must be 4 digits.');
      return;
    }
    await updateDoc(doc(db, 'salary_workers', w.id), {
      pin_code: next.trim(),
      pin_updated_at: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
    notify(`Reset 4-digit PIN for ${w.name}`);
  };

  const reopenWorkerShift = (w) => {
    setConfirmStoreAction({ kind: 'reopen_shift', target: w });
  };

  const executeReopenWorkerShift = async (w) => {
    const actor = auth.currentUser?.email || 'manager';
    const sid = `${w.id}_${todayIst()}`;
    await setDoc(
      doc(db, 'worker_shifts', sid),
      {
        workerId: w.id,
        workerName: w.name,
        storeRole: w.store_role || w.role || '',
        internalEmail: w.internal_email || '',
        date: todayIst(),
        check_out_at: null,
        status: 'reopened',
        reopened_by: actor,
        reopened_at: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    await addDoc(collection(db, 'worker_activity_logs'), {
      workerId: w.id,
      workerName: w.name,
      storeRole: w.store_role || w.role || '',
      date: todayIst(),
      action: 'shift_reopened',
      timestamp: serverTimestamp(),
      timestampMs: Date.now(),
      actor,
      note: `Re-check-in enabled by ${actor}`,
    });
    notify(`Allowed re-check-in for ${w.name}`);
  };

  const dismissSignOutWarning = async (w) => {
    const sid = `${w.id}_${todayIst()}`;
    await setDoc(
      doc(db, 'worker_shifts', sid),
      {
        signed_out_warning: false,
        signed_out_warning_dismissed_by: auth.currentUser?.email || 'manager',
        signed_out_warning_dismissed_at: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    notify(`Dismissed sign-out alert for ${w.name}`);
  };

  const activeRackObj = racks.find((r) => r.code === selectedRack) || racks[0] || null;
  const selectedSlotObj = slots.find((s) => s.slotId === selectedSlotId) || null;
  const selectedSlotBags = selectedSlotObj ? (bagsBySlot.get(selectedSlotObj.slotId) || []) : [];

  const { filteredBags, staleBagsCount } = useMemo(() => {
    const q = bagSearch.trim().toLowerCase();
    const now = Date.now();
    let staleCount = 0;
    const out = bags.filter((b) => {
      const inCirc = bagIsInCirculation(b);
      const activeShort = isShortCode(b.id) || Boolean(b.short_code && b.pasted_confirmed_at);
      const pendingShort = Boolean(b.pending_short_code && !b.pasted_confirmed_at);
      if (bagFilter === 'circulation' && !inCirc) return false;
      if (bagFilter === 'free' && inCirc) return false;
      if (bagFilter === 'legacy' && (activeShort || pendingShort)) return false;
      if (bagFilter === 'pending' && !pendingShort) return false;
      if (inCirc && maxStaleHours > 0) {
        const ms = tsToMs(b.assigned_at || b.updated_at);
        const ageH = ms ? (now - ms) / 3600e3 : 0;
        const stale = ageH > maxStaleHours;
        if (stale) staleCount += 1;
        if (showStaleOnly ? !stale : stale) return false;
      } else if (showStaleOnly) {
        return false;
      }
      if (!q) return true;
      return [b.id, b.short_code, b.pending_short_code, b.current_order_id, b.current_customer_name, b.slot_id]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
    const mult = bagSortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => {
      let cmp = 0;
      if (bagSortBy === 'slot') {
        cmp = String(a.slot_id || 'ZZZ').localeCompare(String(b.slot_id || 'ZZZ'), undefined, { numeric: true });
      } else if (bagSortBy === 'customer') {
        cmp = String(a.current_customer_name || 'zzz').localeCompare(String(b.current_customer_name || 'zzz'));
      } else if (bagSortBy === 'age') {
        const aMs = tsToMs(a.assigned_at || a.updated_at) ?? now;
        const bMs = tsToMs(b.assigned_at || b.updated_at) ?? now;
        cmp = (now - aMs) - (now - bMs);
      }
      if (cmp === 0) cmp = String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
      return cmp * mult;
    });
    return { filteredBags: out, staleBagsCount: staleCount };
  }, [bags, bagFilter, bagSearch, maxStaleHours, showStaleOnly, bagSortBy, bagSortDir]);

  const { visiblePriorityQueue, stalePriorityBags } = useMemo(() => {
    const now = Date.now();
    const all = bags
      .filter(bagIsInCirculation)
      .map((b) => {
        const assignedMs = tsToMs(b.assigned_at || b.updated_at) ?? now;
        const ageHours = Math.max(0, (now - assignedMs) / 3600e3);
        const sla = laneMeta(b.service_lane).slaHours || 24;
        const isDelayed = ageHours > sla;
        const isStale = maxStaleHours > 0 && ageHours > maxStaleHours;
        const score = (b.priority_pinned ? 10000 : 0) + (isDelayed ? 5000 : 0) + (b.is_express ? 3000 : 0) + ageHours;
        return { ...b, ageHours, isDelayed, isStale, score };
      });

    const stale = all.filter((b) => b.isStale);
    const base = showStaleOnly ? stale : maxStaleHours === 0 ? all : all.filter((b) => !b.isStale);
    const q = pqSearch.trim().toLowerCase();
    const filtered = base.filter((b) => {
      if (pqStatusFilter === 'pinned' && !b.priority_pinned) return false;
      if (pqStatusFilter === 'delayed' && !b.isDelayed) return false;
      if (pqStatusFilter === 'on_time' && (b.priority_pinned || b.isDelayed)) return false;
      if (pqLaneFilter !== 'all' && (b.service_lane || 'wash_fold') !== pqLaneFilter) return false;
      if (!q) return true;
      return [bagDisplayCode(b), b.id, b.slot_id, b.current_order_id, b.current_customer_name, laneMeta(b.service_lane).label]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });

    const mult = pqSortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      let cmp = 0;
      if (pqSortBy === 'age') cmp = a.ageHours - b.ageHours;
      else if (pqSortBy === 'code') cmp = String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
      else if (pqSortBy === 'slot') cmp = String(a.slot_id || 'ZZZ').localeCompare(String(b.slot_id || 'ZZZ'), undefined, { numeric: true });
      else if (pqSortBy === 'customer') cmp = String(a.current_customer_name || 'zzz').localeCompare(String(b.current_customer_name || 'zzz'));
      else if (pqSortBy === 'lane') cmp = laneMeta(a.service_lane).label.localeCompare(laneMeta(b.service_lane).label);
      else if (pqSortBy === 'stage') cmp = stageMeta(a.bag_stage).label.localeCompare(stageMeta(b.bag_stage).label);
      else cmp = a.score - b.score;
      if (cmp !== 0) return cmp * mult;
      return String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, { numeric: true });
    });

    return { visiblePriorityQueue: filtered, stalePriorityBags: stale };
  }, [bags, maxStaleHours, showStaleOnly, pqSearch, pqStatusFilter, pqLaneFilter, pqSortBy, pqSortDir]);

  const { displayedOrders, staleOrdersCount } = useMemo(() => {
    const list = orderView === 'unprocessed' ? unprocessedOrders : readyOrders;
    const q = orderSearch.trim().toLowerCase();
    const now = Date.now();
    let staleCount = 0;
    const out = list.filter((o) => {
      if (maxStaleHours > 0) {
        const ms = tsToMs(o.createdAt || o.updatedAt);
        const ageH = ms ? (now - ms) / 3600e3 : 0;
        const stale = ageH > maxStaleHours;
        if (stale) staleCount += 1;
        if (showStaleOnly ? !stale : stale) return false;
      } else if (showStaleOnly) {
        return false;
      }
      if (!q) return true;
      return [o.id, o.globalOrderNumber, o.userName, o.phone, o.status, o.address].some((v) => String(v || '').toLowerCase().includes(q));
    });
    const mult = orderSortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => {
      let cmp = 0;
      if (orderSortBy === 'orderNumber') {
        cmp = String(a.globalOrderNumber || a.id).localeCompare(String(b.globalOrderNumber || b.id), undefined, { numeric: true });
      } else if (orderSortBy === 'customer') {
        cmp = String(a.userName || 'zzz').localeCompare(String(b.userName || 'zzz'));
      } else if (orderSortBy === 'status') {
        cmp = String(a.status || '').localeCompare(String(b.status || ''));
      } else {
        cmp = (tsToMs(a.createdAt || a.updatedAt) || 0) - (tsToMs(b.createdAt || b.updatedAt) || 0);
      }
      return cmp * mult;
    });
    return { displayedOrders: out, staleOrdersCount: staleCount };
  }, [orderView, unprocessedOrders, readyOrders, orderSearch, maxStaleHours, showStaleOnly, orderSortBy, orderSortDir]);

  const shiftByWorker = useMemo(() => {
    const m = new Map();
    for (const s of todayShifts) if (s.workerId) m.set(s.workerId, s);
    return m;
  }, [todayShifts]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* KPI summary banner (mirrors andes_now_store Dashboard cards) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
        {[
          { label: 'Unprocessed B2C', val: unprocessedOrders.length, color: '#2563eb', onClick: () => { setSection('orders'); setOrderView('unprocessed'); } },
          { label: 'Ready for Delivery', val: readyOrders.length, color: '#059669', onClick: () => { setSection('orders'); setOrderView('ready'); } },
          { label: 'Bags In Circulation', val: bags.filter(bagIsInCirculation).length, color: '#d97706', onClick: () => { setSection('bags'); setBagFilter('circulation'); } },
          { label: 'Footwear / 2-Day', val: footwearOrders.length, color: '#ea580c', onClick: () => setSection('footwear') },
          { label: 'Workers On Floor', val: todayShifts.filter((s) => s.check_in_at && !s.check_out_at && s.status !== 'reopened').length, color: '#7c3aed', onClick: () => setSection('ops') },
          { label: 'Normal Complaints', val: complaints.length, color: '#dc2626', onClick: () => setSection('ops') },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={k.onClick}
            style={{
              background: '#fff',
              border: '1px solid #e2e8f0',
              borderLeft: `4px solid ${k.color}`,
              borderRadius: 14,
              padding: '12px 14px',
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 900, color: '#0f172a', lineHeight: 1.1 }}>{k.val}</div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', marginTop: 4 }}>{k.label}</div>
          </button>
        ))}
      </div>

      {/* Store View Sub-Navigation (wraps cleanly, zero horizontal scrollbar) */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%', boxSizing: 'border-box' }}>
        {STORE_SECTIONS.map((s) => {
          const Icon = s.icon;
          const active = section === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                border: active ? '1px solid #2563eb' : '1px solid #e2e8f0',
                background: active ? '#2563eb' : '#fff',
                color: active ? '#fff' : '#334155',
                borderRadius: 10,
                padding: '7px 12px',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                boxShadow: active ? '0 3px 10px rgba(37,99,235,0.22)' : 'none',
              }}
            >
              <Icon size={14} /> {s.label}
            </button>
          );
        })}
      </div>

      {toast && (
        <div style={{ position: 'fixed', bottom: 20, right: 20, zIndex: 9600, background: '#0f172a', border: '1px solid #3b82f6', color: '#fff', padding: '10px 16px', borderRadius: 12, fontSize: 12, fontWeight: 700, boxShadow: '0 10px 30px rgba(15,23,42,0.28)' }}>
          {toast}
        </div>
      )}

      {/* 1. FLOOR MAP & RACKS */}
      {section === 'floor' && (
        <div className="sv-floor-grid">
          <div className="panel" style={{ padding: 14, minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>{layout?.floorLabel || 'Ground Floor · B2C Section'}</div>
                <div style={{ fontSize: 11, color: '#64748b' }}>Click any rack to view shelves (1–4 + Top U) and bags</div>
              </div>
              {!isAdmin && <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b', background: '#f1f5f9', padding: '3px 8px', borderRadius: 8 }}>Layout managed by Admin</span>}
            </div>
            <div style={{ position: 'relative', width: '100%', maxWidth: 390, margin: '0 auto', aspectRatio: '4 / 4.6', maxHeight: 470, border: '2px solid #0f172a', borderRadius: 14, background: '#f8fafc', overflow: 'hidden' }}>
              {landmarks.map((lm) => (
                <div
                  key={lm.id}
                  style={{
                    position: 'absolute', left: `${lm.x}%`, top: `${lm.y}%`, width: `${lm.w}%`, height: `${lm.h}%`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 4,
                    borderRadius: 10, fontSize: 10, fontWeight: 800,
                    background: lm.kind === 'entrance' ? '#1d4ed8' : lm.kind === 'machine' ? '#e0f2fe' : lm.kind === 'desk' ? '#e2e8f0' : '#eef2ff',
                    color: lm.kind === 'entrance' ? '#fff' : '#0f172a',
                    border: '1px solid #cbd5e1',
                  }}
                >
                  {lm.label}
                </div>
              ))}
              {racks.map((r) => {
                const pm = purposeMeta(r.purpose);
                const rSlots = slotsByRack.get(r.code) || [];
                const used = rSlots.reduce((sum, s) => sum + (bagsBySlot.get(s.slotId) || []).length, 0);
                const cap = rSlots.reduce((sum, s) => sum + (s.excluded ? 0 : Number(s.capacity ?? 2)), 0);
                const active = activeRackObj?.code === r.code;
                return (
                  <button
                    key={r.code}
                    type="button"
                    onClick={() => { setSelectedRack(r.code); setSelectedSlotId(null); }}
                    style={{
                      position: 'absolute', left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`,
                      borderRadius: 10, border: `2px solid ${active ? '#2563eb' : r.excluded ? '#ef4444' : pm.border}`,
                      background: r.excluded ? '#fef2f2' : pm.bg,
                      boxShadow: active ? '0 0 0 3px rgba(37, 99, 235, 0.35)' : 'none',
                      cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 2,
                    }}
                  >
                    <strong style={{ fontSize: 13, color: r.excluded ? '#b91c1c' : pm.color }}>{r.code}{r.excluded ? ' · OFF' : ''}</strong>
                    <span style={{ fontSize: 9, fontWeight: 700, color: '#334155' }}>{used}/{cap} bags</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="panel" style={{ padding: 16 }}>
            {activeRackObj ? (
              <>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 15, fontWeight: 900, color: '#0f172a' }}>{activeRackObj.name}</div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    {purposeMeta(activeRackObj.purpose).label} · Top (U): {purposeMeta(activeRackObj.upperPurpose || activeRackObj.purpose).label}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {SHELF_ORDER.map((shelf) => {
                    const row = [1, 2, 3].map((sec) => {
                      const sid = `${activeRackObj.code}${shelf}${sec}`;
                      return (slotsByRack.get(activeRackObj.code) || []).find((s) => s.slotId === sid) || { slotId: sid, shelf, section: sec, capacity: 2 };
                    });
                    return (
                      <div key={shelf} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span style={{ fontSize: 10, fontWeight: 900, background: '#0f172a', color: '#fff', padding: '2px 7px', borderRadius: 6 }}>
                            {shelf === 'U' ? 'TOP (U)' : `Shelf ${shelf}`}
                          </span>
                          {row[0]?.areas?.length > 0 && (
                            <span style={{ fontSize: 10, fontWeight: 700, color: '#1d4ed8' }}>{row[0].areas.join(', ')}</span>
                          )}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                          {row.map((sl) => {
                            const sBags = bagsBySlot.get(sl.slotId) || [];
                            const sel = selectedSlotId === sl.slotId;
                            const blocked = activeRackObj.excluded || sl.excluded;
                            return (
                              <button
                                key={sl.slotId}
                                type="button"
                                onClick={() => setSelectedSlotId(sl.slotId)}
                                style={{
                                  border: sel ? '2px solid #2563eb' : blocked ? '1px solid #fca5a5' : '1px solid #cbd5e1',
                                  background: sel ? '#2563eb' : blocked ? '#fef2f2' : '#fff',
                                  color: sel ? '#fff' : '#0f172a',
                                  borderRadius: 10, padding: 8, textAlign: 'left', cursor: 'pointer',
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 900, fontFamily: 'monospace' }}>
                                  <span>{sl.slotId}</span>
                                  <span>{blocked ? 'OFF' : `${sBags.length}/${sl.capacity ?? 2}`}</span>
                                </div>
                                <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                                  {sBags.length === 0 ? (
                                    <span style={{ fontSize: 10, opacity: 0.5 }}>{blocked ? 'Excluded' : 'Empty'}</span>
                                  ) : sBags.map((b) => (
                                    <span key={b.id} style={{ fontSize: 10, fontFamily: 'monospace', fontWeight: 800, background: b.priority_pinned ? '#e11d48' : sel ? 'rgba(255,255,255,0.2)' : '#0f172a', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                                      {bagDisplayCode(b)}
                                    </span>
                                  ))}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {selectedSlotObj && (
                  <div style={{ marginTop: 14, borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 8 }}>Slot {selectedSlotObj.slotId} ({selectedSlotBags.length} bags)</div>
                    {selectedSlotBags.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>No bags on this shelf section.</div>
                    ) : selectedSlotBags.map((b) => (
                      <div
                        key={b.id}
                        onClick={() => setOverrideTarget({ bag: b })}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: 10, borderRadius: 10, border: '1px solid #e2e8f0', background: '#f8fafc', marginBottom: 6, cursor: 'pointer' }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ fontFamily: 'monospace', fontSize: 13 }}>{bagDisplayCode(b)}</strong>{' '}
                          <span style={{ fontSize: 10, fontWeight: 700, background: laneMeta(b.service_lane).color, color: '#fff', padding: '2px 6px', borderRadius: 5 }}>{laneMeta(b.service_lane).label}</span>{' '}
                          <span style={{ fontSize: 11, color: '#475569' }}>{stageMeta(b.bag_stage).label}</span>
                          <div style={{ fontSize: 11, color: '#334155', marginTop: 2 }}>{b.current_customer_name || 'Customer'} · #{b.current_order_id}</div>
                        </div>
                        <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                          <button type="button" className="jb-btn" style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }} onClick={() => setOverrideTarget({ bag: b })}>
                            <Edit3 size={12} /> {canEditOrdersBags ? 'Edit' : 'Inspect'}
                          </button>
                          {canEditOrdersBags && (
                            <>
                              <button type="button" className="jb-btn" onClick={() => {
                                const next = window.prompt(`Move bag ${bagDisplayCode(b)} to slot:`, selectedSlotObj.slotId);
                                if (next) moveBagToSlot(b, next);
                              }}><MoveRight size={12} /> Move</button>
                              <button type="button" className="jb-btn" onClick={() => togglePinBag(b, !b.priority_pinned)}>
                                <Star size={12} /> {b.priority_pinned ? 'Unpin' : 'Pin'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: '#64748b', fontSize: 13 }}>Loading store layout…</div>
            )}
          </div>
        </div>
      )}

      {/* 1B. LIVE PRIORITY QUEUE (Sort Asc/Desc + Filters + Pinning) */}
      {section === 'priority' && (
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 900, color: '#0f172a' }}>
                {showStaleOnly ? `Stale Bags (> ${maxStaleHours}h) · ${visiblePriorityQueue.length}` : `Live Priority Queue (${visiblePriorityQueue.length})`}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                Sort Ascending/Descending by priority, age, bag code, rack slot, customer, lane, or stage.
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {[
                ['all', 'All'],
                ['pinned', 'Pinned'],
                ['delayed', 'Delayed'],
                ['on_time', 'On Time'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPqStatusFilter(id)}
                  style={{
                    padding: '6px 11px', borderRadius: 9, border: '1px solid #cbd5e1', cursor: 'pointer', fontSize: 11, fontWeight: 800,
                    background: pqStatusFilter === id ? '#2563eb' : '#fff', color: pqStatusFilter === id ? '#fff' : '#334155',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14 }}>
            <input
              className="form-input"
              style={{ margin: 0, width: 220, flex: '1 1 180px' }}
              placeholder="Search bag code, slot, order, customer..."
              value={pqSearch}
              onChange={(e) => setPqSearch(e.target.value)}
            />
            <select
              className="form-input"
              style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={pqSortBy}
              onChange={(e) => setPqSortBy(e.target.value)}
            >
              <option value="score">Sort: Priority Score</option>
              <option value="age">Sort: Age / Delay (hrs)</option>
              <option value="code">Sort: Bag Code</option>
              <option value="slot">Sort: Rack / Slot</option>
              <option value="customer">Sort: Customer Name</option>
              <option value="lane">Sort: Lane</option>
              <option value="stage">Sort: Stage</option>
            </select>
            <button
              type="button"
              onClick={() => setPqSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, padding: '8px 12px',
                borderRadius: 10, border: '1px solid #cbd5e1', background: '#eff6ff',
                color: '#1d4ed8', fontSize: 12, fontWeight: 800, cursor: 'pointer',
              }}
            >
              {pqSortDir === 'desc' ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
              {pqSortDir === 'desc' ? 'Desc' : 'Asc'}
            </button>
            <select
              className="form-input"
              style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={pqLaneFilter}
              onChange={(e) => setPqLaneFilter(e.target.value)}
            >
              <option value="all">All Lanes</option>
              {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
            <select
              className="form-input"
              style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
              value={maxStaleHours}
              onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
            >
              <option value={100}>Hide stale &gt; 100h</option>
              <option value={200}>Hide stale &gt; 200h (Default)</option>
              <option value={168}>Hide stale &gt; 7d</option>
              <option value={720}>Hide stale &gt; 30d</option>
              <option value={0}>Show all ages</option>
            </select>
            {stalePriorityBags.length > 0 && (
              <button
                type="button"
                onClick={() => setShowStaleOnly((v) => !v)}
                style={{ padding: '8px 11px', borderRadius: 10, border: '1px solid #fde68a', cursor: 'pointer', fontWeight: 800, fontSize: 11, background: showStaleOnly ? '#0f172a' : '#fffbeb', color: showStaleOnly ? '#fff' : '#92400e' }}
              >
                {showStaleOnly ? 'Back to Active' : `${stalePriorityBags.length} Stale Hidden`}
              </button>
            )}
          </div>

          {visiblePriorityQueue.length === 0 ? (
            <div style={{ color: '#94a3b8', fontSize: 12, padding: 20, textAlign: 'center' }}>No bags match these filters.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {visiblePriorityQueue.map((b, idx) => {
                const lm = laneMeta(b.service_lane);
                const sm = stageMeta(b.bag_stage);
                return (
                  <div
                    key={b.id}
                    onClick={() => setOverrideTarget({ bag: b })}
                    style={{
                      border: b.priority_pinned ? '1.5px solid #fda4af' : b.isDelayed ? '1.5px solid #fcd34d' : '1px solid #e2e8f0',
                      background: b.priority_pinned ? '#fff1f2' : b.isDelayed ? '#fffbeb' : '#fff',
                      borderRadius: 12, padding: 12, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 260px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, borderRadius: 8, background: '#0f172a', color: '#fff', fontSize: 12, fontWeight: 900, flexShrink: 0 }}>
                        #{idx + 1}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <strong style={{ fontFamily: 'monospace', fontSize: 14, color: '#0f172a' }}>{bagDisplayCode(b)}</strong>
                          {b.slot_id && (
                            <span style={{ fontSize: 10, fontFamily: 'monospace', fontWeight: 900, background: '#1e3a8a', color: '#dbeafe', padding: '2px 7px', borderRadius: 6 }}>
                              {b.slot_id}
                            </span>
                          )}
                          <span style={{ fontSize: 10, fontWeight: 800, background: lm.color, color: '#fff', padding: '2px 7px', borderRadius: 6 }}>{lm.label}</span>
                          <span style={{ fontSize: 10, fontWeight: 700, background: '#fff', border: '1px solid #e2e8f0', color: '#475569', padding: '2px 7px', borderRadius: 6 }}>{sm.label}</span>
                          {b.isDelayed && (
                            <span style={{ fontSize: 10, fontWeight: 900, background: '#dc2626', color: '#fff', padding: '2px 7px', borderRadius: 6 }}>
                              DELAYED ({Math.round(b.ageHours)}h)
                            </span>
                          )}
                          {b.priority_pinned && (
                            <span style={{ fontSize: 10, fontWeight: 900, background: '#e11d48', color: '#fff', padding: '2px 7px', borderRadius: 6 }}>
                              PINNED{b.priority_pin_note ? ` · ${b.priority_pin_note}` : ''}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: '#475569', marginTop: 3 }}>
                          <strong>{b.current_customer_name || 'Customer'}</strong> · Order <span style={{ fontFamily: 'monospace' }}>{b.current_order_id}</span> · Age {Math.round(b.ageHours)}h
                        </div>
                      </div>
                    </div>
                    <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="jb-btn" style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }} onClick={() => setOverrideTarget({ bag: b })}>
                        <Edit3 size={12} /> {canEditOrdersBags ? 'Edit Order / Bag' : 'Inspect'}
                      </button>
                      {canEditOrdersBags && (
                        <>
                          <button type="button" className="jb-btn" onClick={() => {
                            const next = window.prompt(`Move bag ${bagDisplayCode(b)} to slot:`, b.slot_id || '');
                            if (next) moveBagToSlot(b, next);
                          }}>
                            <MoveRight size={12} /> Move
                          </button>
                          <button type="button" className="jb-btn" onClick={() => togglePinBag(b, !b.priority_pinned)}>
                            <Star size={12} /> {b.priority_pinned ? 'Unpin' : 'Pin Top'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. STORE ORDERS (Unprocessed & Ready for Delivery from andes_now_store) */}
      {section === 'orders' && (
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => setOrderView('unprocessed')} style={{ padding: '7px 14px', borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 12, background: orderView === 'unprocessed' ? '#2563eb' : '#f1f5f9', color: orderView === 'unprocessed' ? '#fff' : '#334155' }}>
                Unprocessed ({unprocessedOrders.length})
              </button>
              <button type="button" onClick={() => setOrderView('ready')} style={{ padding: '7px 14px', borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 12, background: orderView === 'ready' ? '#1d4ed8' : '#f1f5f9', color: orderView === 'ready' ? '#fff' : '#334155' }}>
                Ready for Delivery ({readyOrders.length})
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="form-input"
                style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={orderSortBy}
                onChange={(e) => setOrderSortBy(e.target.value)}
              >
                <option value="created">Sort: Created Time</option>
                <option value="orderNumber">Sort: Order #</option>
                <option value="customer">Sort: Customer</option>
                <option value="status">Sort: Status</option>
              </select>
              <button
                type="button"
                onClick={() => setOrderSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '7px 10px',
                  borderRadius: 10, border: '1px solid #cbd5e1', background: '#eff6ff',
                  color: '#1d4ed8', fontSize: 11, fontWeight: 800, cursor: 'pointer',
                }}
              >
                {orderSortDir === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                {orderSortDir === 'desc' ? 'Desc' : 'Asc'}
              </button>
              <select
                className="form-input"
                style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={maxStaleHours}
                onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
              >
                <option value={100}>Hide stale &gt; 100h</option>
                <option value={168}>Hide stale &gt; 7d (168h)</option>
                <option value={200}>Hide stale &gt; 200h (Default)</option>
                <option value={720}>Hide stale &gt; 30d (720h)</option>
                <option value={0}>Show all ages</option>
              </select>
              {(staleOrdersCount > 0 || showStaleOnly) && (
                <button
                  type="button"
                  onClick={() => setShowStaleOnly((v) => !v)}
                  style={{ padding: '7px 11px', borderRadius: 10, border: '1px solid #fde68a', cursor: 'pointer', fontWeight: 800, fontSize: 11, background: showStaleOnly ? '#0f172a' : '#fffbeb', color: showStaleOnly ? '#fff' : '#92400e' }}
                >
                  {showStaleOnly ? 'Back to Active' : `${staleOrdersCount} Stale Hidden · Inspect`}
                </button>
              )}
              <input
                className="form-input"
                style={{ maxWidth: 240, margin: 0 }}
                placeholder="Search order #, customer, phone..."
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {displayedOrders.length === 0 && <div style={{ color: '#94a3b8', fontSize: 12, padding: 12 }}>No orders in this list.</div>}
            {displayedOrders.map((o) => {
              const orderBags = bags.filter((b) => b.current_order_id === o.id);
              return (
                <div
                  key={o.id}
                  onClick={() => setOverrideTarget({ order: o, bag: orderBags[0] || null })}
                  style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, alignItems: 'center', cursor: 'pointer', background: '#fff' }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 14 }}>#{o.globalOrderNumber || o.id.slice(0, 8)}</strong>
                      <span style={{ fontWeight: 700, fontSize: 13 }}>{o.userName || 'Customer'}</span>
                      <span style={{ fontSize: 11, background: '#f1f5f9', color: '#334155', padding: '2px 7px', borderRadius: 6, fontWeight: 700 }}>{o.status}</span>
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
                      {o.phone || '—'} · {o.address || 'Pune'} · Created {fmtDate(o.createdAt)}
                    </div>
                    {orderBags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        {orderBags.map((b) => (
                          <span key={b.id} style={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 800, background: '#1e3a8a', color: '#dbeafe', padding: '2px 7px', borderRadius: 6 }}>
                            {bagDisplayCode(b)}{b.slot_id ? ` @ ${b.slot_id}` : ''} · {laneMeta(b.service_lane).label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="jb-btn" style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }} onClick={() => setOverrideTarget({ order: o, bag: orderBags[0] || null })}>
                      <Edit3 size={12} /> {canEditOrdersBags ? 'Edit Order / Bag' : 'Inspect'}
                    </button>
                    {canEditOrdersBags && orderBags.map((b) => (
                      <button key={b.id} type="button" className="jb-btn" onClick={() => togglePinBag(b, !b.priority_pinned)}>
                        <Star size={12} /> {b.priority_pinned ? 'Unpin' : `Pin ${bagDisplayCode(b)}`}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. SCAN / LOOKUP BAG & MANAGER OVERRIDE */}
      {section === 'scan' && (
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>Universal Bag Lookup &amp; Manager Override</div>
          <div style={{ fontSize: 12, color: '#64748b', marginBottom: 12 }}>
            Scan with a USB/Bluetooth scanner or type any 4-char code (e.g. 3DXY) or legacy ID (ANDES-12, JB-0000001).
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); setLookedUpBagId(scanInput.trim()); }}
            style={{ display: 'flex', gap: 8, maxWidth: 460 }}
          >
            <input
              className="form-input"
              style={{ margin: 0, fontFamily: 'monospace', fontWeight: 800 }}
              placeholder="Scan or type Bag ID..."
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="btn-action-primary"><Search size={14} /> Lookup</button>
          </form>

          {lookedUpBagId && !lookedUpBag && (
            <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: '#fef2f2', color: '#b91c1c', fontSize: 12, fontWeight: 700 }}>
              No bag found matching &ldquo;{lookedUpBagId}&rdquo;.
            </div>
          )}

          {lookedUpBag && (
            <div style={{ marginTop: 16, border: '1px solid #cbd5e1', borderRadius: 14, padding: 16, background: '#f8fafc' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 20, fontFamily: 'monospace', fontWeight: 900 }}>{bagDisplayCode(lookedUpBag)}</span>
                    <span style={{ fontSize: 11, fontWeight: 800, background: laneMeta(lookedUpBag.service_lane).color, color: '#fff', padding: '3px 8px', borderRadius: 6 }}>
                      {laneMeta(lookedUpBag.service_lane).label}
                    </span>
                    {lookedUpBag.slot_id && (
                      <span style={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 900, background: '#1e3a8a', color: '#dbeafe', padding: '3px 8px', borderRadius: 6 }}>
                        Slot {lookedUpBag.slot_id}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, marginTop: 6, color: '#0f172a' }}>
                    <strong>{lookedUpBag.current_customer_name || 'Unassigned / Free Bag'}</strong>
                    {lookedUpBag.current_order_id ? ` · Order #${lookedUpBag.current_order_id}` : ''}
                  </div>
                  {lookedUpOrder && (
                    <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>
                      Order Status: <strong>{lookedUpOrder.status}</strong> · {lookedUpOrder.address || 'Pune'}
                    </div>
                  )}
                </div>

                <div className="jb-actions">
                  <button
                    type="button"
                    className="jb-btn"
                    style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }}
                    onClick={() => setOverrideTarget({ bag: lookedUpBag, order: lookedUpOrder })}
                  >
                    <Edit3 size={13} /> {canEditOrdersBags ? 'Full Override' : 'Inspect'}
                  </button>
                  {canEditOrdersBags && (
                    <>
                      <select
                        value={lookedUpBag.bag_stage || 'at_store_intake'}
                        onChange={(e) => overrideBagStage(lookedUpBag, e.target.value)}
                        className="form-input"
                        style={{ margin: 0, width: 'auto', fontWeight: 700 }}
                      >
                        {BAG_STAGES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                      </select>
                      <select
                        value={lookedUpBag.service_lane || 'wash_fold'}
                        onChange={(e) => overrideBagLane(lookedUpBag, e.target.value)}
                        className="form-input"
                        style={{ margin: 0, width: 'auto', fontWeight: 700 }}
                      >
                        {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                      </select>
                      <button
                        type="button"
                        className="jb-btn"
                        onClick={() => {
                          const next = window.prompt('Move bag to slot (e.g. A12, D22, F11):', lookedUpBag.slot_id || '');
                          if (next) moveBagToSlot(lookedUpBag, next);
                        }}
                      >
                        <MoveRight size={13} /> Move Slot
                      </button>
                      <button type="button" className="jb-btn" onClick={() => togglePinBag(lookedUpBag, !lookedUpBag.priority_pinned)}>
                        <Star size={13} /> {lookedUpBag.priority_pinned ? 'Unpin' : 'Pin Priority'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. JUTE BAGS & EDITABLE QR STICKERS */}
      {section === 'bags' && (
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {[
                ['all', `All (${bags.length})`],
                ['circulation', `In Circulation (${bags.filter(bagIsInCirculation).length})`],
                ['free', `Free (${bags.filter((b) => !bagIsInCirculation(b)).length})`],
                ['legacy', 'Legacy Only'],
                ['pending', 'Pending Paste'],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setBagFilter(id)}
                  style={{
                    padding: '6px 11px', borderRadius: 9, border: '1px solid #cbd5e1', cursor: 'pointer', fontSize: 11, fontWeight: 800,
                    background: bagFilter === id ? '#2563eb' : '#fff', color: bagFilter === id ? '#fff' : '#334155',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="form-input"
                style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={bagSortBy}
                onChange={(e) => setBagSortBy(e.target.value)}
              >
                <option value="code">Sort: Bag Code</option>
                <option value="slot">Sort: Slot</option>
                <option value="age">Sort: Age (hrs)</option>
                <option value="customer">Sort: Customer</option>
              </select>
              <button
                type="button"
                onClick={() => setBagSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px',
                  borderRadius: 9, border: '1px solid #cbd5e1', background: '#eff6ff',
                  color: '#1d4ed8', fontSize: 11, fontWeight: 800, cursor: 'pointer',
                }}
              >
                {bagSortDir === 'desc' ? <ArrowDown size={11} /> : <ArrowUp size={11} />}
                {bagSortDir === 'desc' ? 'Desc' : 'Asc'}
              </button>
              <select
                className="form-input"
                style={{ margin: 0, width: 'auto', fontSize: 12, fontWeight: 700 }}
                value={maxStaleHours}
                onChange={(e) => { setMaxStaleHours(Number(e.target.value)); setShowStaleOnly(false); }}
              >
                <option value={100}>Hide stale &gt; 100h</option>
                <option value={168}>Hide stale &gt; 7d (168h)</option>
                <option value={200}>Hide stale &gt; 200h (Default)</option>
                <option value={720}>Hide stale &gt; 30d (720h)</option>
                <option value={0}>Show all ages</option>
              </select>
              {(staleBagsCount > 0 || showStaleOnly) && (
                <button
                  type="button"
                  onClick={() => setShowStaleOnly((v) => !v)}
                  style={{ padding: '6px 10px', borderRadius: 9, border: '1px solid #fde68a', cursor: 'pointer', fontSize: 11, fontWeight: 800, background: showStaleOnly ? '#0f172a' : '#fffbeb', color: showStaleOnly ? '#fff' : '#92400e' }}
                >
                  {showStaleOnly ? 'Back to Active' : `${staleBagsCount} Stale Hidden`}
                </button>
              )}
              <input className="form-input" style={{ margin: 0, width: 200 }} placeholder="Search bag / order..." value={bagSearch} onChange={(e) => setBagSearch(e.target.value)} />
              {selectedBagIds.size > 0 && (
                <button
                  type="button"
                  className="btn-action-primary"
                  style={{ background: '#4f46e5' }}
                  onClick={() => {
                    const list = bags.filter((b) => selectedBagIds.has(b.id) && (b.pending_short_code || b.short_code || isShortCode(b.id)));
                    if (!list.length) { window.alert('Generate a 4-char QR on at least one selected bag first.'); return; }
                    setStickerModal(list);
                  }}
                >
                  <Printer size={14} /> Print Selected ({selectedBagIds.size})
                </button>
              )}
              {canEditStoreConfig && (
                <button type="button" className="btn-action-primary" onClick={addNewBag}>
                  <Plus size={14} /> Add New Bag(s)
                </button>
              )}
            </div>
          </div>

          <div className="jb-list" style={{ maxHeight: 520 }}>
            {filteredBags.map((b) => {
              const inCirc = bagIsInCirculation(b);
              const activeShort = isShortCode(b.id) ? b.id : (b.pasted_confirmed_at ? b.short_code : null);
              const pendingShort = !b.pasted_confirmed_at ? b.pending_short_code : null;
              const printable = pendingShort || activeShort;
              return (
                <div key={b.id} className="jb-row" style={{ alignItems: 'center', cursor: 'pointer' }} onClick={() => setOverrideTarget({ bag: b })}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={selectedBagIds.has(b.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => setSelectedBagIds((prev) => {
                        const n = new Set(prev);
                        if (n.has(b.id)) n.delete(b.id); else n.add(b.id);
                        return n;
                      })}
                    />
                    <strong style={{ fontFamily: 'monospace' }}>{activeShort || b.id}</strong>
                    {inCirc ? <span className="badge badge-amber">In Circulation</span> : <span className="badge badge-green">Free</span>}
                    {pendingShort && <span className="badge" style={{ background: '#fef3c7', color: '#92400e', fontFamily: 'monospace' }}>New QR: {pendingShort}</span>}
                    {b.slot_id && <span className="badge" style={{ background: '#1e3a8a', color: '#dbeafe', fontFamily: 'monospace' }}>{b.slot_id}</span>}
                  </div>
                  <em>{inCirc ? `${b.current_customer_name || 'Customer'} · #${b.current_order_id}` : 'Ready for pickup'}</em>
                  <span className="jb-actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="jb-btn" style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }} onClick={() => setOverrideTarget({ bag: b })}>
                      <Edit3 size={11} /> {canEditOrdersBags ? 'Edit' : 'Inspect'}
                    </button>
                    {canEditStoreConfig && !activeShort && !pendingShort && (
                      <button type="button" className="jb-btn" onClick={() => generateBagQr(b)}>
                        <RefreshCw size={11} /> Gen 4-Char QR
                      </button>
                    )}
                    {printable && (
                      <button type="button" className="jb-btn" onClick={() => setStickerModal([b])}>
                        <Printer size={11} /> Print QR
                      </button>
                    )}
                    {canEditStoreConfig && pendingShort && (
                      <button type="button" className="jb-btn" style={{ background: '#2563eb', color: '#fff', borderColor: '#2563eb' }} onClick={() => confirmPasted(b)}>
                        <CheckCircle2 size={11} /> Pasted?
                      </button>
                    )}
                    {canDeleteBags && (
                      <button type="button" className="jb-btn danger" disabled={inCirc} onClick={() => deleteBag(b)}>
                        <Trash2 size={11} />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. FOOTWEAR & BAGS (2-DAY SUN-DRY SLA) */}
      {section === 'footwear' && (
        <div className="panel" style={{ padding: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>Footwear &amp; Bags Tracking (2-Day Sun-Dry SLA)</div>
          <div style={{ fontSize: 12, color: '#64748b', marginBottom: 12 }}>
            Shoes, sneakers, backpacks, handbags and trolleys dry in the sun for 2 days. Clothes from mixed orders deliver on Day 1 while footwear stays tracked here.
          </div>
          {footwearOrders.length === 0 ? (
            <div style={{ color: '#94a3b8', fontSize: 12, padding: 14 }}>No active footwear/bag orders right now.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {footwearOrders.map((o) => {
                const createdMs = typeof o.createdAt?.toMillis === 'function' ? o.createdAt.toMillis() : Date.now();
                const ageHrs = Math.round((Date.now() - createdMs) / 3600e3);
                const overdue = ageHrs > 48;
                const linkedBag = bags.find((b) => b.current_order_id === o.id) || null;
                return (
                  <div
                    key={o.id}
                    onClick={() => setOverrideTarget({ order: o, bag: linkedBag })}
                    style={{ border: overdue ? '1px solid #fca5a5' : '1px solid #e2e8f0', background: overdue ? '#fef2f2' : '#fff', borderRadius: 12, padding: 12, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, cursor: 'pointer', alignItems: 'center' }}
                  >
                    <div>
                      <strong>#{o.globalOrderNumber || o.id.slice(0, 8)} · {o.userName || 'Customer'}</strong>
                      <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                        Stage: <strong>{o.shoeStage || o.status}</strong> · Age: {ageHrs}h {overdue ? '(OVERDUE > 48h)' : '(2-day SLA)'}
                      </div>
                    </div>
                    <div className="jb-actions" onClick={(e) => e.stopPropagation()}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: overdue ? '#dc2626' : '#ea580c' }}>
                        {o.shoePairs ? `${o.shoePairs} pair(s)` : 'Shoes / Bag'}
                      </span>
                      <button type="button" className="jb-btn" style={{ borderColor: '#bfdbfe', background: '#eff6ff', color: '#1d4ed8' }} onClick={() => setOverrideTarget({ order: o, bag: linkedBag })}>
                        <Edit3 size={11} /> {canEditOrdersBags ? 'Edit' : 'Inspect'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 6. COMPLAINTS, MACHINES & WORKER SHIFTS */}
      {section === 'ops' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
          {/* Worker Shifts & PIN Reset */}
          <div className="panel" style={{ padding: 16 }}>
            <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
              <UserCheck size={16} /> Store Workers &amp; Today&apos;s Shifts
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {workers.map((w) => {
                const sh = shiftByWorker.get(w.id);
                const checkedOut = sh?.status === 'checked_out' || Boolean(sh?.check_out_at && sh?.status !== 'between_blocks' && sh?.status !== 'reopened');
                const betweenBlocks = sh?.status === 'between_blocks';
                const reopened = sh?.status === 'reopened' && !checkedOut;
                const onBreak = Boolean(sh?.break_start_at && !sh?.break_end_at && !checkedOut && !reopened);
                const working = Boolean(sh?.check_in_at && !checkedOut && !reopened && !betweenBlocks);
                const signOutWarn = Boolean(sh?.signed_out_warning);
                const blocks = Array.isArray(w.shift_blocks) ? w.shift_blocks : [];
                const shown = revealedPins.has(w.id);
                const inLoc = sh?.check_in_location;
                const outLoc = sh?.check_out_location || sh?.last_location;
                const mapsLink = (loc) =>
                  loc && loc.lat != null && loc.lng != null
                    ? (loc.mapsUrl || `https://www.google.com/maps?q=${loc.lat},${loc.lng}`)
                    : null;
                const inMapUrl = mapsLink(inLoc);
                const outMapUrl = mapsLink(outLoc);
                const badgeBg = reopened ? '#dbeafe' : betweenBlocks ? '#e0e7ff' : checkedOut ? '#fee2e2' : onBreak ? '#fef3c7' : working ? '#dbeafe' : '#f1f5f9';
                const badgeColor = reopened ? '#1d4ed8' : betweenBlocks ? '#3730a3' : checkedOut ? '#b91c1c' : onBreak ? '#92400e' : working ? '#1e40af' : '#64748b';
                const badgeText = reopened ? 'Re-Check-In Allowed' : betweenBlocks ? 'Between Shifts' : checkedOut ? 'Checked Out' : onBreak ? 'On Break' : working ? 'Working' : 'Off Floor';
                return (
                  <div key={w.id} style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <strong style={{ fontSize: 13 }}>{w.name}</strong>{' '}
                        <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b' }}>({w.store_role || w.role})</span>
                        {String(w.status || 'active').toLowerCase() === 'inactive' && (
                          <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#b91c1c', background: '#fee2e2', borderRadius: 4, padding: '1px 5px' }}>Inactive</span>
                        )}
                        <div style={{ fontSize: 11, color: '#475569', marginTop: 2, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                          <span>In: {fmtTime(sh?.check_in_at)}</span>
                          {inMapUrl && (
                            <a href={inMapUrl} target="_blank" rel="noreferrer" style={{ color: '#2563eb', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 2, textDecoration: 'none' }}>
                              <MapPin size={10} /> Map
                            </a>
                          )}
                          <span>· Out: {fmtTime(sh?.check_out_at)}</span>
                          {outMapUrl && (
                            <a href={outMapUrl} target="_blank" rel="noreferrer" style={{ color: '#2563eb', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 2, textDecoration: 'none' }}>
                              <MapPin size={10} /> Map
                            </a>
                          )}
                          <span>· Bags: {sh?.bags_processed || 0}</span>
                        </div>
                        {blocks.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                            {blocks.map((blk, bi) => (
                              <span key={blk.id || bi} style={{ fontSize: 10, fontWeight: 700, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', borderRadius: 6, padding: '1px 6px' }}>
                                {bi + 1}. {blk.label || blk.role} ({blk.start}–{blk.end})
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <span style={{ fontSize: 10, fontWeight: 800, padding: '3px 8px', borderRadius: 99, background: badgeBg, color: badgeColor }}>
                        {badgeText}
                      </span>
                    </div>
                    {signOutWarn && (
                      <div style={{ marginTop: 6, padding: '6px 8px', borderRadius: 8, background: '#fff1f2', border: '1px solid #fecdd3', color: '#9f1239', fontSize: 11, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span><strong>Alert:</strong> Signed out while still checked in ({fmtTime(sh?.signed_out_warning_at)}). Worker stays active.</span>
                        {canEditStoreConfig && (
                          <button type="button" onClick={() => dismissSignOutWarning(w)} style={{ border: '1px solid #fda4af', background: '#fff', color: '#9f1239', borderRadius: 6, padding: '2px 7px', fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>
                            Dismiss
                          </button>
                        )}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, paddingTop: 6, borderTop: '1px solid #f1f5f9', fontSize: 11, gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <KeyRound size={12} /> PIN: <strong style={{ fontFamily: 'monospace' }}>{w.pin_code ? (shown ? w.pin_code : '••••') : 'Not set'}</strong>
                        {w.pin_code && (
                          <button type="button" style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748b' }} onClick={() => setRevealedPins((p) => { const n = new Set(p); n.has(w.id) ? n.delete(w.id) : n.add(w.id); return n; })}>
                            {shown ? <EyeOff size={12} /> : <Eye size={12} />}
                          </button>
                        )}
                      </span>
                      {canEditStoreConfig && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {checkedOut && (
                            <button
                              type="button"
                              className="jb-btn"
                              style={{ background: '#2563eb', color: '#fff', borderColor: '#2563eb', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              onClick={() => reopenWorkerShift(w)}
                            >
                              <RotateCcw size={11} /> Allow Re-Check-In
                            </button>
                          )}
                          <button type="button" className="jb-btn" onClick={() => resetWorkerPin(w)}>Reset PIN</button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Complaints + Machines */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="panel" style={{ padding: 16 }}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                <MessageSquareWarning size={16} /> Normal Complaints ({complaints.length})
              </div>
              <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {complaints.length === 0 && <div style={{ fontSize: 12, color: '#94a3b8' }}>No recent complaints.</div>}
                {complaints.slice(0, 15).map((c) => (
                  <div key={c.id} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 8, fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <strong>{c.userName || c.customerName || 'Customer'}</strong>
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#dc2626' }}>{c.status || 'open'}</span>
                    </div>
                    <div style={{ color: '#475569', marginTop: 2 }}>{c.complaint || c.description || c.issue || '—'}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel" style={{ padding: 16 }}>
              <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                <WashingMachine size={16} /> Recent Machine Logs ({machineLogs.length})
              </div>
              <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {machineLogs.length === 0 && <div style={{ fontSize: 12, color: '#94a3b8' }}>No machine logs yet.</div>}
                {machineLogs.slice(0, 15).map((m) => (
                  <div key={m.id} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 8, fontSize: 12, display: 'flex', justifyContent: 'space-between' }}>
                    <span><strong>{m.machineName || m.stage || 'Machine'}</strong> · {m.notes || m.hostelName || m.bagId || 'Load'}</span>
                    <span style={{ fontSize: 11, color: '#64748b' }}>{fmtTime(m.startedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Live Worker Activity & GPS Feed */}
          <div className="panel" style={{ padding: 16, gridColumn: '1 / -1' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Activity size={16} color="#2563eb" /> Live Worker Activity &amp; GPS Feed ({workerActivityLogs.length})
              </div>
              <select
                className="form-input"
                style={{ width: 'auto', minWidth: 180, fontSize: 12 }}
                value={activityWorkerFilter}
                onChange={(e) => setActivityWorkerFilter(e.target.value)}
              >
                <option value="all">All Workers</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </div>
            {workerActivityLogs.filter((l) => activityWorkerFilter === 'all' || l.workerId === activityWorkerFilter).length === 0 ? (
              <div style={{ fontSize: 12, color: '#94a3b8', padding: '12px 0' }}>
                No check-in, break, or check-out activity recorded yet today.
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 10, maxHeight: 340, overflowY: 'auto' }}>
                {workerActivityLogs
                  .filter((l) => activityWorkerFilter === 'all' || l.workerId === activityWorkerFilter)
                  .slice(0, 60)
                  .map((item) => {
                    const loc = item.location;
                    const mapUrl = loc && loc.lat != null && loc.lng != null
                      ? (loc.mapsUrl || `https://www.google.com/maps?q=${loc.lat},${loc.lng}`)
                      : null;
                    const actMeta = {
                      check_in: { label: 'Checked In', bg: '#dbeafe', fg: '#1e40af' },
                      break_start: { label: 'Break Started', bg: '#fef3c7', fg: '#92400e' },
                      break_end: { label: 'Returned from Break', bg: '#e0f2fe', fg: '#0369a1' },
                      check_out: { label: 'Checked Out', bg: '#fee2e2', fg: '#b91c1c' },
                      block_check_out: { label: 'Shift Block Done', bg: '#e0e7ff', fg: '#3730a3' },
                      shift_reopened: { label: 'Shift Reopened', bg: '#ede9fe', fg: '#5b21b6' },
                      signed_out_while_checked_in: { label: 'Signed Out While Checked In', bg: '#ffe4e6', fg: '#9f1239' },
                    }[item.action] || { label: item.action || 'Event', bg: '#f1f5f9', fg: '#334155' };

                    return (
                      <div key={item.id} style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 10, background: '#fff' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 8px', borderRadius: 99, background: actMeta.bg, color: actMeta.fg }}>
                            {actMeta.label}
                          </span>
                          <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>
                            {fmtTime(item.timestamp || item.timestampMs)}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#0f172a', marginTop: 6 }}>
                          {item.workerName || item.workerId}
                        </div>
                        {item.note && (
                          <div style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>{item.note}</div>
                        )}
                        {mapUrl ? (
                          <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <span style={{ fontSize: 11, color: '#475569', fontFamily: 'monospace' }}>
                              {Number(loc.lat).toFixed(5)}, {Number(loc.lng).toFixed(5)}
                              {loc.accuracy != null ? ` (~${Math.round(loc.accuracy)}m)` : ''}
                            </span>
                            <a
                              href={mapUrl}
                              target="_blank"
                              rel="noreferrer"
                              style={{ fontSize: 11, fontWeight: 700, color: '#2563eb', display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
                            >
                              <ExternalLink size={11} /> Google Maps
                            </a>
                          </div>
                        ) : (
                          item.action !== 'shift_reopened' && (
                            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 6 }}>
                              GPS unavailable on device
                            </div>
                          )
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Editable Sticker Print Modal */}
      {stickerModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9700, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 480, background: '#fff', borderRadius: 18, padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: 15 }}>Editable QR Sticker Studio ({stickerModal.length})</strong>
              <button type="button" style={{ border: 'none', background: 'none', cursor: 'pointer' }} onClick={() => setStickerModal(null)}><X size={18} /></button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 11, fontWeight: 700 }}>Top Label
                  <input className="form-input" value={stickerHeader} onChange={(e) => setStickerHeader(e.target.value)} />
                </label>
                <label style={{ fontSize: 11, fontWeight: 700 }}>Footer Note
                  <input className="form-input" value={stickerFooter} onChange={(e) => setStickerFooter(e.target.value)} placeholder="Optional note" />
                </label>
                <label style={{ fontSize: 11, fontWeight: 700 }}>Columns per Row
                  <select className="form-input" value={stickerCols} onChange={(e) => setStickerCols(Number(e.target.value))}>
                    <option value={2}>2 (Large)</option>
                    <option value={3}>3 (Standard)</option>
                    <option value={4}>4 (Compact)</option>
                  </select>
                </label>
                <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={showLegacy} onChange={(e) => setShowLegacy(e.target.checked)} />
                  Show old ID below QR
                </label>
              </div>
              <div style={{ border: '2px solid #0f172a', borderRadius: 12, padding: 12, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                {stickerHeader && <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: 1.2 }}>{stickerHeader}</div>}
                {previewQr && <img src={previewQr} alt="QR" style={{ width: 120, height: 120, margin: '6px 0' }} />}
                <div style={{ fontFamily: 'monospace', fontSize: 22, fontWeight: 900, letterSpacing: 3 }}>
                  {stickerModal[0].pending_short_code || stickerModal[0].short_code || stickerModal[0].id}
                </div>
                {showLegacy && stickerModal[0].id !== (stickerModal[0].pending_short_code || stickerModal[0].short_code || stickerModal[0].id) && (
                  <div style={{ fontSize: 10, color: '#475569' }}>Old: {stickerModal[0].id}</div>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="jb-btn" onClick={() => setStickerModal(null)}>Close</button>
              <button
                type="button"
                className="btn-action-primary"
                onClick={async () => {
                  try {
                    await printBagStickers(
                      stickerModal.map((b) => ({
                        code: b.pending_short_code || b.short_code || b.id,
                        legacyId: b.id,
                        headerText: stickerHeader,
                        customNote: stickerFooter,
                      })),
                      { columns: stickerCols, showLegacy, headerText: stickerHeader, footerNote: stickerFooter },
                    );
                  } catch (err) {
                    notify(err?.message || 'Unable to open print sheet (check pop-up blocker)');
                  }
                }}
              >
                <Printer size={14} /> Open Print Sheet
              </button>
            </div>
          </div>
        </div>
      )}

      {overrideTarget && (
        <ManagerManualBagOrderModal
          bag={overrideTarget.bag || null}
          order={overrideTarget.order || null}
          bags={bags}
          slots={slots}
          canEdit={canEditOrdersBags}
          onClose={() => setOverrideTarget(null)}
          onSaved={(msg) => notify(msg)}
        />
      )}

      {confirmStoreAction && (
        <ConfirmDeleteSheet
          title={
            confirmStoreAction.kind === 'delete_bag'
              ? `Delete Jute Bag ${confirmStoreAction.target.id}`
              : `Allow ${confirmStoreAction.target.name} to Re-Check In?`
          }
          consequences={
            confirmStoreAction.kind === 'delete_bag'
              ? [
                  `Permanently removes jute bag ${confirmStoreAction.target.id} from Firestore and clears its slot.`,
                  'Logged in Deletion Reports with your audit reason.',
                ]
              : [
                  `Unlocks today's checked-out state for ${confirmStoreAction.target.name} so they can re-check in with their PIN.`,
                  'Previously completed work minutes and bags today remain preserved.',
                ]
          }
          requireReason={confirmStoreAction.kind === 'delete_bag'}
          defaultReason={confirmStoreAction.kind === 'delete_bag' ? 'Damaged / junk bag' : ''}
          requireKeyword={confirmStoreAction.kind === 'delete_bag' ? 'DELETE' : ''}
          confirmLabel={confirmStoreAction.kind === 'delete_bag' ? 'Delete bag' : 'Allow re-check-in'}
          onConfirm={(reason) =>
            confirmStoreAction.kind === 'delete_bag'
              ? executeDeleteBag(confirmStoreAction.target, reason)
              : executeReopenWorkerShift(confirmStoreAction.target)
          }
          onClose={() => setConfirmStoreAction(null)}
        />
      )}
    </div>
  );
}
