import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDoc, arrayRemove, arrayUnion, collection, doc, getDoc, getDocFromServer, getDocs, limit, orderBy, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { AlertTriangle, ArrowRightLeft, CheckCircle2, ChevronDown, ChevronUp, Edit3, Layers, Lock, MapPin, MessageSquare, Package, Phone, Plus, RefreshCw, Save, Search, Send, Trash2, Truck, User, X } from 'lucide-react';
import { auth, db, maskPhone, searchOrdersInDatabase } from '../../firebase';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { logManagerActivity } from '../../lib/staffActivityLog';
import { BAG_STAGES, bagDisplayCode, bagIsInCirculation, canonicalServiceDisplay, effectiveOrderStatus, isBagReadyForDelivery, isShortCode, isTerminalOrderStatus, parseBagCode, recommendBagPlacement, stripBagAliasesFromOrderDoc, WORKFLOW_LANES } from '../../lib/darkStore';
import { canCancelOrDeleteOrder, getOrderPartialMeta } from '../../lib/partialDelivery';
import BagTimelinePanel from './BagTimelinePanel';
import CustomerAvatar from '../Ops/CustomerAvatar';
import {
  buildBagSyncFieldsFromOrder,
  buildOrderLookupFormPatch,
  deriveBagStageAndStatusFromOrder,
  parseOrderContents,
  resolveOrderLinkedBags,
  SERVICE_BUCKETS,
} from '../../lib/orderBagDetails';

const BAG_STATUSES = [
  { id: 'unassigned', label: 'Unassigned (Free)' },
  { id: 'assigned', label: 'Assigned (Pickup / Active)' },
  { id: 'at_store', label: 'At Store' },
  { id: 'out_for_delivery', label: 'Out for Delivery' },
];

const ORDER_STATUSES = [
  'order placed',
  'picked up',
  'reached laundry facility',
  'washing',
  'drying',
  'ironing',
  'ready for delivery',
  'out for delivery',
  'delivered',
  'cancelled',
];

const ZONE_STATUSES = [
  { id: '', label: 'No Zone Override' },
  { id: 'pickup', label: 'Pickup' },
  { id: 'intake', label: 'At Store Intake' },
  { id: 'washing', label: 'Washing' },
  { id: 'drying', label: 'Drying' },
  { id: 'ironing_folding', label: 'Ironing & Folding' },
  { id: 'ready_for_delivery', label: 'Ready for Delivery' },
  { id: 'out_for_delivery', label: 'Out for Delivery' },
  { id: 'delivered', label: 'Delivered' },
];

const SPLIT_SERVICE_PRESETS = [
  'Wash & Fold',
  'Wash & Iron',
  'Dry Clean',
  'Iron Only',
  'Shoes & Bags',
];

function bagMatchesCode(bagObj, compactUpperCode) {
  if (!bagObj || !compactUpperCode) return false;
  return [
    bagObj.id,
    bagObj.short_code,
    bagObj.pending_short_code,
    ...(Array.isArray(bagObj.legacy_ids) ? bagObj.legacy_ids : []),
  ]
    .filter(Boolean)
    .some((x) => String(x).replace(/\s+/g, '').toUpperCase() === compactUpperCode);
}

function upsertOrderBagEntry(existingBags, entryToUpsert) {
  const list = Array.isArray(existingBags) ? existingBags : [];
  const targetId = String(entryToUpsert?.bagId || '').trim().toUpperCase();
  let replaced = false;
  const next = list.map((item) => {
    const itemId = String(item?.bagId || item?.bag_id || '').trim().toUpperCase();
    if (itemId && itemId === targetId) {
      replaced = true;
      return { ...item, ...entryToUpsert };
    }
    return item;
  });
  if (!replaced) next.push(entryToUpsert);
  return next;
}

export default function ManagerManualBagOrderModal({
  bag = null,
  order = null,
  bags = [],
  slots = [],
  racks = [],
  orders = [],
  workers = [],
  todayShifts = [],
  user = null,
  canEdit = false,
  canDeleteBag = false,
  initialBagOpMode = '',
  onBagsPatched,
  onClose,
  onSaved,
  onSelectBag,
  onCreateOrderForBag,
  onOpenOrderEditor = null,
  onRequestDeleteBag = null,
  onMarkOrderDelivered = null,
  onMarkBagConflict = null,
  onClearBagConflict = null,
  showRawPhone = false,
}) {
  const { openCustomer: navOpenCustomer, openOrderEditor: navOpenOrderEditor } = useOpsNavigation();
  const [selectedBagId, setSelectedBagId] = useState(() => bag?.id || '');
  useEffect(() => {
    setSelectedBagId(bag?.id || '');
  }, [bag?.id]);

  const activeBag = useMemo(
    () => (selectedBagId ? bags.find((b) => b.id === selectedBagId) || bag : bag),
    [selectedBagId, bags, bag],
  );
  const savedOrderId = String(order?.id || activeBag?.current_order_id || '').trim();

  const buildBagFieldsFromBag = (b) => {
    const rawCount = b?.cloth_count ?? b?.cloth_count_verified ?? b?.verified_cloth_count;
    const rawWeight = b?.weight_kg ?? b?.weightKg ?? b?.bag_weight_kg;
    return {
      status: b?.status || 'unassigned',
      bag_stage: b?.bag_stage || '',
      service_lane: b?.service_lane || WORKFLOW_LANES[0].id,
      slot_id: b?.slot_id || '',
      cloth_count: rawCount !== undefined && rawCount !== null && rawCount !== '' ? String(rawCount) : '',
      weight_kg: rawWeight !== undefined && rawWeight !== null && rawWeight !== '' ? String(rawWeight) : '',
      current_order_id: b?.current_order_id || order?.id || '',
      current_customer_name: b?.current_customer_name || order?.userName || order?.customerName || '',
      current_service: b?.current_service || '',
      assigned_worker_id: b?.assigned_worker_id || '',
      assigned_worker_name: b?.assigned_worker_name || '',
      assigned_worker_role: b?.assigned_worker_role || '',
      priority_pinned: Boolean(b?.priority_pinned),
      priority_pin_note: b?.priority_pin_note || '',
    };
  };

  const [orderDoc, setOrderDoc] = useState(order || null);
  const [verDoc, setVerDoc] = useState(null);
  const displayOrderId = String(orderDoc?.id || savedOrderId || '').trim();
  const [orderCollection, setOrderCollection] = useState('cartdetails');
  const [orderDetailsOpen, setOrderDetailsOpen] = useState(true);
  const [orderLoading, setOrderLoading] = useState(Boolean(!order && savedOrderId));
  const rawInitialCount = activeBag?.cloth_count ?? activeBag?.cloth_count_verified ?? activeBag?.verified_cloth_count;
  const rawInitialWeight = activeBag?.weight_kg ?? activeBag?.weightKg ?? activeBag?.bag_weight_kg;
  const [form, setForm] = useState(() => ({
    status: activeBag?.status || 'unassigned',
    bag_stage: activeBag?.bag_stage || '',
    service_lane: activeBag?.service_lane || WORKFLOW_LANES[0].id,
    slot_id: activeBag?.slot_id || '',
    cloth_count: rawInitialCount !== undefined && rawInitialCount !== null && rawInitialCount !== '' ? String(rawInitialCount) : '',
    weight_kg: rawInitialWeight !== undefined && rawInitialWeight !== null && rawInitialWeight !== '' ? String(rawInitialWeight) : '',
    current_order_id: activeBag?.current_order_id || order?.id || '',
    current_customer_name: activeBag?.current_customer_name || order?.userName || order?.customerName || '',
    current_service: activeBag?.current_service || '',
    assigned_worker_id: activeBag?.assigned_worker_id || '',
    assigned_worker_name: activeBag?.assigned_worker_name || '',
    assigned_worker_role: activeBag?.assigned_worker_role || '',
    priority_pinned: Boolean(activeBag?.priority_pinned),
    priority_pin_note: activeBag?.priority_pin_note || '',
    orderStatus: order?.status || '',
    orderZoneStatus: order?.zoneStatus || '',
    orderNote: order?.dark_store_note || '',
    reason: '',
  }));
  const formDirtyRef = useRef(false);
  const laneTouchedRef = useRef(false);
  const stageTouchedRef = useRef(false);
  const startedOnBackdropRef = useRef(false);
  const targetBagInputRef = useRef(null);
  const targetOrderReqIdRef = useRef(0);
  const linkedOrderReqIdRef = useRef(0);
  const [bagNotes, setBagNotes] = useState(() => (Array.isArray(activeBag?.bag_notes) ? activeBag.bag_notes : []));
  const [noteInput, setNoteInput] = useState('');
  const [sendingNote, setSendingNote] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Swap / Add Split Bag / Move Order & lookup state
  const [bagOpMode, setBagOpMode] = useState(() => initialBagOpMode || ''); // '' | 'swap' | 'split' | 'move_order'
  const [targetBagSearch, setTargetBagSearch] = useState('');
  const [selectedFreeBagId, setSelectedFreeBagId] = useState('');
  const [freeBagTypeFilter, setFreeBagTypeFilter] = useState('all'); // 'all' | 'short' | 'legacy'
  const [scanOpFeedback, setScanOpFeedback] = useState(null);
  const [splitSuccessInfo, setSplitSuccessInfo] = useState(null);
  const [splitService, setSplitService] = useState('Wash & Fold');
  const [splitLane, setSplitLane] = useState('wash_fold');
  const [splitSlotId, setSplitSlotId] = useState('');
  const [splitClothCount, setSplitClothCount] = useState('');
  const [splitWeightKg, setSplitWeightKg] = useState('');
  const [splitNote, setSplitNote] = useState('Split load · Bag 2');
  const [targetOrderInput, setTargetOrderInput] = useState('');
  const [targetOrderHits, setTargetOrderHits] = useState([]);
  const [targetOrderOpen, setTargetOrderOpen] = useState(false);
  const [foundTargetOrder, setFoundTargetOrder] = useState(null);
  const [lookupOrderBusy, setLookupOrderBusy] = useState(false);
  const [linkedOrderLookup, setLinkedOrderLookup] = useState(null);
  const [linkedOrderHits, setLinkedOrderHits] = useState([]);
  const [linkedOrderOpen, setLinkedOrderOpen] = useState(false);
  const [linkedLookupBusy, setLinkedLookupBusy] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);

  useOverlayEscape(Boolean(confirmDialog), () => setConfirmDialog(null));
  useOverlayEscape(Boolean(bag || order) && !confirmDialog && !saving, () => onClose?.());

  useEffect(() => {
    let live = true;
    if (!savedOrderId) {
      setOrderDoc(null);
      setVerDoc(null);
      setOrderLoading(false);
      return undefined;
    }
    getDoc(doc(db, 'managerVerifications', savedOrderId))
      .then((vs) => {
        if (live) setVerDoc(vs?.exists() ? { id: vs.id, ...vs.data() } : null);
      })
      .catch(() => {
        if (live) setVerDoc(null);
      });
    if (order && order.id === savedOrderId) {
      setOrderDoc(order);
      setOrderCollection(order.collection || activeBag?.current_collection || 'cartdetails');
      setOrderLoading(false);
      return undefined;
    }
    setOrderLoading(true);
    const cols = Array.from(new Set([activeBag?.current_collection || 'cartdetails', 'cartdetails', 'hostels_orders'].filter(Boolean)));
    (async () => {
      try {
        let foundSnap = null;
        let foundCol = 'cartdetails';
        for (const colName of cols) {
          let snap = null;
          try {
            snap = await getDocFromServer(doc(db, colName, savedOrderId));
          } catch {
            snap = await getDoc(doc(db, colName, savedOrderId)).catch(() => null);
          }
          if (snap?.exists()) {
            foundSnap = snap;
            foundCol = colName;
            break;
          }
        }
        if (!live) return;
        if (foundSnap) {
          const data = { id: foundSnap.id, _collection: foundCol, ...foundSnap.data() };
          setOrderCollection(foundCol);
          setOrderDoc(data);
          setForm((prev) => ({
            ...prev,
            orderStatus: data.status || prev.orderStatus,
            orderZoneStatus: data.zoneStatus || '',
            orderNote: data.dark_store_note || '',
          }));
        } else {
          setOrderDoc(null);
        }
      } catch {
        if (live) setOrderDoc(null);
      } finally {
        if (live) setOrderLoading(false);
      }
    })();
    return () => { live = false; };
  }, [savedOrderId, order?.id, activeBag?.current_collection]);

  // Verify live server truth for activeBag on open
  useEffect(() => {
    if (!activeBag?.id) return undefined;
    let alive = true;
    (async () => {
      let snap = null;
      try {
        snap = await getDocFromServer(doc(db, 'jute_bags', activeBag.id));
      } catch {
        snap = await getDoc(doc(db, 'jute_bags', activeBag.id)).catch(() => null);
      }
      if (!alive || !snap?.exists()) return;
      const srv = { id: snap.id, ...snap.data() };
      const differs =
        (srv.status || 'unassigned') !== (activeBag.status || 'unassigned') ||
        String(srv.current_order_id || '') !== String(activeBag.current_order_id || '') ||
        String(srv.bag_stage || '') !== String(activeBag.bag_stage || '') ||
        String(srv.slot_id || '') !== String(activeBag.slot_id || '') ||
        String(srv.service_lane || '') !== String(activeBag.service_lane || '') ||
        Boolean(srv.conflict_flag) !== Boolean(activeBag.conflict_flag) ||
        Boolean(srv.awaiting_crate_return) !== Boolean(activeBag.awaiting_crate_return);
      if (differs) {
        onBagsPatched?.([{ id: snap.id, patch: srv }]);
        if (!formDirtyRef.current) {
          setForm((prev) => ({ ...prev, ...buildBagFieldsFromBag(srv) }));
        }
      }
    })();
    return () => { alive = false; };
  }, [activeBag?.id]);

  useEffect(() => {
    if (
      activeBag
      && activeBag.status === 'unassigned'
      && Boolean(activeBag.awaiting_crate_return)
      && !String(activeBag.current_order_id || '').trim()
    ) {
      formDirtyRef.current = false;
      setForm((prev) => ({
        ...prev,
        ...buildBagFieldsFromBag(activeBag),
        orderStatus: '',
        orderZoneStatus: '',
        orderNote: '',
      }));
      setOrderDoc(null);
      setVerDoc(null);
      setBagOpMode('');
    }
  }, [activeBag?.id, activeBag?.status, activeBag?.awaiting_crate_return, activeBag?.current_order_id]);

  const parsedContents = useMemo(() => parseOrderContents(orderDoc, verDoc), [orderDoc, verDoc]);
  const linkedBags = useMemo(
    () => resolveOrderLinkedBags(displayOrderId, orderDoc, bags),
    [displayOrderId, orderDoc, bags],
  );
  const slotCoOccupants = useMemo(() => {
    const sid = String(activeBag?.slot_id || '').trim();
    if (!sid || !activeBag?.id) return [];
    return (bags || []).filter(
      (b) => !b?.retired_legacy_bag && b.id !== activeBag.id && String(b.slot_id || '').trim() === sid,
    );
  }, [bags, activeBag?.id, activeBag?.slot_id]);
  const fullDeliveryStatus = useMemo(() => {
    if (!displayOrderId) return null;
    const active = (linkedBags || []).filter((lb) => lb?.bagObj ? !lb.bagObj.retired_legacy_bag && bagIsInCirculation(lb.bagObj) : true);
    if (active.length === 0) return null;
    const previewReady = form.bag_stage === 'ready_for_dispatch' || form.bag_stage === 'rescheduled_return' || form.bag_stage === 'out_for_delivery';
    let readyCount = 0;
    for (const lb of active) {
      if (activeBag?.id && lb.id === activeBag.id) {
        if (previewReady) readyCount += 1;
      } else if (lb.bagObj && isBagReadyForDelivery(lb.bagObj)) {
        readyCount += 1;
      } else if (!lb.bagObj && Array.isArray(orderDoc?.readyBagIds) && orderDoc.readyBagIds.includes(lb.id)) {
        readyCount += 1;
      }
    }
    return { readyCount, totalCount: active.length, allReady: readyCount >= active.length };
  }, [displayOrderId, linkedBags, activeBag?.id, form.bag_stage, orderDoc?.readyBagIds]);

  const groupedWorkers = useMemo(() => {
    const onFloorIds = new Set(
      (todayShifts || [])
        .filter((s) => s?.workerId && s.check_in_at && !s.check_out_at && s.status !== 'reopened' && s.status !== 'between_blocks')
        .map((s) => String(s.workerId)),
    );
    const active = (workers || []).filter((w) => w?.id && String(w.status || 'active').toLowerCase() !== 'inactive');
    const byName = (a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id));
    const onFloor = active.filter((w) => onFloorIds.has(String(w.id))).sort(byName);
    const offShift = active.filter((w) => !onFloorIds.has(String(w.id))).sort(byName);
    return { onFloor, offShift, all: [...onFloor, ...offShift] };
  }, [workers, todayShifts]);

  useEffect(() => {
    if (!activeBag) return;
    formDirtyRef.current = false;
    laneTouchedRef.current = false;
    stageTouchedRef.current = false;
    setError('');
    setBagOpMode(initialBagOpMode || '');
    setTargetBagSearch('');
    setSelectedFreeBagId('');
    setFreeBagTypeFilter('all');
    setScanOpFeedback(null);
    setSplitSuccessInfo(null);
    setSplitClothCount('');
    setSplitSlotId('');
    setTargetOrderInput('');
    setFoundTargetOrder(null);
    setLinkedOrderLookup(null);
    setNoteInput('');
    setBagNotes(Array.isArray(activeBag.bag_notes) ? activeBag.bag_notes : []);
    setSplitService(activeBag.current_service || 'Wash & Fold');
    setSplitLane(activeBag.service_lane || 'wash_fold');
    setForm((prev) => ({
      ...prev,
      ...buildBagFieldsFromBag(activeBag),
    }));
  }, [activeBag?.id, order?.id, initialBagOpMode]);

  useEffect(() => {
    if (Array.isArray(activeBag?.bag_notes)) {
      setBagNotes(activeBag.bag_notes);
    }
  }, [activeBag?.bag_notes]);

  useEffect(() => {
    if (bagOpMode !== 'swap' && bagOpMode !== 'split') return undefined;
    const t = window.setTimeout(() => targetBagInputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [bagOpMode]);

  const sortedSlots = useMemo(
    () =>
      [...slots]
        .filter((s) => !s?.archivedLegacy)
        .sort((a, b) => String(a.slotId || '').localeCompare(String(b.slotId || ''), undefined, { numeric: true })),
    [slots],
  );

  const previewBagForPlacement = useMemo(() => {
    if (!activeBag) return null;
    const targetOrderId = displayOrderId || form.current_order_id.trim();
    const derivedArea = orderDoc
      ? parsedContents.areaText || parsedContents.addressText || activeBag.area_zone || ''
      : activeBag.area_zone || '';
    return {
      ...activeBag,
      current_order_id: targetOrderId,
      area_zone: derivedArea,
    };
  }, [activeBag, displayOrderId, form.current_order_id, orderDoc, parsedContents.areaText, parsedContents.addressText]);

  const placementRec = useMemo(
    () =>
      recommendBagPlacement({
        bag: previewBagForPlacement,
        order: orderDoc,
        slots: sortedSlots,
        racks,
        stageOverride: form.bag_stage,
        laneOverride: form.service_lane,
        statusOverride: form.status,
      }),
    [previewBagForPlacement, orderDoc, sortedSlots, racks, form.bag_stage, form.service_lane, form.status],
  );

  const liveSlotCounts = useMemo(() => {
    const counts = new Map();
    for (const b of bags || []) {
      if (b?.retired_legacy_bag) continue;
      const slot = String(b?.slot_id || '').trim();
      if (!slot) continue;
      const isCrate = slot === 'CR1' || slot === 'CR2';
      if (!isCrate && !bagIsInCirculation(b) && !b?.conflict_flag) continue;
      counts.set(slot, (counts.get(slot) || 0) + 1);
    }
    return counts;
  }, [bags]);

  const allFreeBags = useMemo(() => {
    const list = (bags || []).filter(
      (b) => !b.retired_legacy_bag && b.id !== activeBag?.id && !bagIsInCirculation(b),
    );
    const tierRank = (b) => {
      if (isShortCode(b.id) || (b.short_code && b.pasted_confirmed_at)) return 0;
      if (b.pending_short_code) return 1;
      return 2;
    };
    return [...list].sort((a, b) => {
      const ra = tierRank(a);
      const rb = tierRank(b);
      if (ra !== rb) return ra - rb;
      return String(bagDisplayCode(a)).localeCompare(String(bagDisplayCode(b)), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
  }, [bags, activeBag?.id]);

  const filteredFreeBags = useMemo(() => {
    const q = targetBagSearch.trim().toLowerCase();
    const qCompact = parseBagCode(targetBagSearch).replace(/\s+/g, '').toLowerCase();
    return allFreeBags.filter((b) => {
      const isShort = isShortCode(b.id) || Boolean(b.short_code && b.pasted_confirmed_at) || Boolean(b.pending_short_code);
      if (freeBagTypeFilter === 'short' && !isShort) return false;
      if (freeBagTypeFilter === 'legacy' && isShort) return false;
      if (!q && !qCompact) return true;
      return [
        b.id,
        b.short_code,
        b.pending_short_code,
        bagDisplayCode(b),
        b.slot_id,
        ...(Array.isArray(b.legacy_ids) ? b.legacy_ids : []),
      ]
        .filter(Boolean)
        .some((v) => {
          const s = String(v).toLowerCase();
          if (q && s.includes(q)) return true;
          if (qCompact && s.replace(/\s+/g, '').includes(qCompact)) return true;
          return false;
        });
    });
  }, [allFreeBags, freeBagTypeFilter, targetBagSearch]);

  const conflictingBagMatch = useMemo(() => {
    const raw = parseBagCode(targetBagSearch).replace(/\s+/g, '').toUpperCase();
    if (!raw) return null;
    const found = (bags || []).find((b) => bagMatchesCode(b, raw));
    if (found && found.id !== activeBag?.id && (bagIsInCirculation(found) || found.retired_legacy_bag)) {
      return found;
    }
    return null;
  }, [bags, activeBag?.id, targetBagSearch]);

  const inferLaneFromSvc = (svc) => {
    const s = String(svc || '').toLowerCase();
    if (s.includes('shoe') || s.includes('footwear') || s.includes('bag') || s.includes('trolley')) return 'shoes';
    if (s.includes('dry')) return 'dry_clean';
    if (s.includes('iron') && !s.includes('wash')) return 'iron_only';
    if (s.includes('wash') && s.includes('iron')) return 'wash_iron';
    return 'wash_fold';
  };

  const activeOrderWashBucket = useMemo(() => {
    const bd = parsedContents?.serviceBreakdown;
    if (!bd) return null;
    if ((bd.wash_and_iron?.qty || 0) > 0 || (bd.wash_and_iron?.kg || 0) > 0) return 'wash_and_iron';
    if ((bd.wash_and_fold?.qty || 0) > 0 || (bd.wash_and_fold?.kg || 0) > 0) return 'wash_and_fold';
    return null;
  }, [parsedContents?.serviceBreakdown]);

  const linkableBags = useMemo(
    () => bags.filter((b) => !b.retired_legacy_bag && (!bagIsInCirculation(b) || b.current_order_id === displayOrderId || b.id === activeBag?.id)),
    [bags, displayOrderId, activeBag],
  );

  const statusChoices = useMemo(() => {
    const s = new Set(ORDER_STATUSES);
    if (orderDoc?.status) s.add(orderDoc.status);
    if (form.orderStatus) s.add(form.orderStatus);
    return Array.from(s);
  }, [orderDoc, form.orderStatus]);

  const zoneStatusChoices = useMemo(() => {
    const list = [...ZONE_STATUSES];
    const raw = String(orderDoc?.zoneStatus || form.orderZoneStatus || '').trim();
    if (raw && !list.some((z) => z.id === raw)) {
      list.push({ id: raw, label: raw });
    }
    return list;
  }, [orderDoc?.zoneStatus, form.orderZoneStatus]);

  const set = (patch) => {
    formDirtyRef.current = true;
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const fetchFreshOrderDoc = async (oidOrNumber, hintCol) => {
    const clean = String(oidOrNumber || '').trim().replace(/^#/, '');
    if (!clean) return null;
    const cols = Array.from(new Set([hintCol, orderCollection, 'cartdetails', 'hostels_orders'].filter(Boolean)));
    const loadVer = async (docId) => {
      try {
        const vs = await getDocFromServer(doc(db, 'managerVerifications', docId));
        return vs?.exists() ? { id: vs.id, ...vs.data() } : null;
      } catch {
        const vs = await getDoc(doc(db, 'managerVerifications', docId)).catch(() => null);
        return vs?.exists() ? { id: vs.id, ...vs.data() } : null;
      }
    };
    for (const colName of cols) {
      let snap = null;
      try {
        snap = await getDocFromServer(doc(db, colName, clean));
      } catch {
        snap = await getDoc(doc(db, colName, clean)).catch(() => null);
      }
      if (snap?.exists()) {
        const vd = await loadVer(snap.id);
        return { col: colName, data: { id: snap.id, _collection: colName, ...snap.data() }, verDoc: vd };
      }
    }
    const numMatch = clean.match(/^(?:(?:andes|ord)[\s_-]*)?(\d+)$/i);
    if (numMatch) {
      const digits = numMatch[1];
      const num = Number(digits);
      for (const colName of cols) {
        for (const val of [num, digits]) {
          try {
            const qSnap = await getDocs(query(collection(db, colName), where('globalOrderNumber', '==', val), limit(1)));
            if (!qSnap.empty) {
              const d = qSnap.docs[0];
              const vd = await loadVer(d.id);
              return { col: colName, data: { id: d.id, _collection: colName, ...d.data() }, verDoc: vd };
            }
          } catch { /* ignore */ }
        }
      }
    }
    return null;
  };

  const orderSearchHaystack = (o) => {
    const parts = [
      o?.globalOrderNumber,
      o?.id,
      o?.userName,
      o?.customerName,
      o?.name,
      o?.userMobile,
      o?.phoneNumber,
      o?.customerNumber,
      o?.address,
      o?.location?.address,
      o?.location?.userEnteredAddress,
      o?.area,
      o?.areaKey,
      o?.hostel,
      o?.status,
      o?.service,
      ...(Array.isArray(o?.juteBagIds) ? o.juteBagIds : []),
    ];
    if (o?.services && typeof o.services === 'object' && !Array.isArray(o.services)) {
      parts.push(...Object.keys(o.services));
    } else if (Array.isArray(o?.services)) {
      o.services.forEach((s) => parts.push(typeof s === 'string' ? s : (s?.serviceName || s?.name || s?.service || '')));
    }
    return parts.filter(Boolean).join(' ').toLowerCase();
  };

  const searchMultiFieldOrders = async (rawQ) => {
    const cleaned = String(rawQ || '').trim().replace(/^#/, '');
    const tokens = cleaned.toLowerCase().split(/\s+/).map((t) => t.replace(/^#/, '')).filter(Boolean);
    const byId = new Map();
    const isClosed = (o) => {
      const st = String(o?.status || '').toLowerCase().trim();
      return st.includes('cancel') || st === 'delivered' || st === 'completed' || st === 'archived';
    };
    const addHit = (o, colFallback = 'cartdetails') => {
      if (!o?.id) return;
      if (!byId.has(o.id)) {
        byId.set(o.id, { ...o, _collection: o._collection || o.collection || colFallback });
      }
    };
    // 1. Local loaded orders (instant)
    (orders || []).forEach((o) => {
      if (!tokens.length || tokens.every((t) => orderSearchHaystack(o).includes(t))) {
        addHit(o, o.collection || o._collection || 'cartdetails');
      }
    });
    if (tokens.length > 0) {
      // 2. Bag code match from loaded bags prop
      const compact = cleaned.toUpperCase().replace(/\s+/g, '');
      const matchingBagOrderIds = (bags || [])
        .filter((b) => bagMatchesCode(b, compact) && (b.current_order_id || b.currentOrderId))
        .map((b) => ({ id: String(b.current_order_id || b.currentOrderId).trim(), col: b.current_collection || 'cartdetails' }));
      for (const hit of matchingBagOrderIds.slice(0, 5)) {
        const fresh = await fetchFreshOrderDoc(hit.id, hit.col);
        if (fresh?.data) addHit(fresh.data, fresh.col);
      }
      // 3. Full Firestore searchOrdersInDatabase (name, phone, area, order#, docId, bag code)
      try {
        const res = await searchOrdersInDatabase(rawQ);
        (res?.orders || []).forEach((o) => addHit(o, 'cartdetails'));
      } catch { /* ignore */ }
      // 4. Direct hostel order lookup for numeric/# or doc id
      if (/^\d{1,7}$/.test(cleaned) || cleaned.length >= 12) {
        const fresh = await fetchFreshOrderDoc(cleaned, 'hostels_orders');
        if (fresh?.data) addHit(fresh.data, fresh.col);
      }
    }
    return [...byId.values()]
      .filter((o) => o.id !== activeBag?.current_order_id || !tokens.length)
      .sort((a, b) => {
        const ac = isClosed(a) ? 1 : 0;
        const bc = isClosed(b) ? 1 : 0;
        if (ac !== bc) return ac - bc;
        return Number(b.orderTimestamp || 0) - Number(a.orderTimestamp || 0);
      })
      .slice(0, 20);
  };

  const applyLinkedOrderSelection = async (ord) => {
    setLinkedOrderOpen(false);
    setLinkedLookupBusy(true);
    setError('');
    try {
      const fresh = await fetchFreshOrderDoc(ord.id, ord._collection || ord.collection || activeBag?.current_collection);
      const d = fresh?.data || { ...ord, _collection: ord._collection || ord.collection || 'cartdetails' };
      const vd = fresh?.verDoc || null;
      const col = fresh?.col || ord._collection || 'cartdetails';
      setOrderCollection(col);
      setOrderDoc(d);
      setVerDoc(vd);
      setOrderDetailsOpen(true);
      setLinkedOrderLookup(d);
      const { formPatch } = buildOrderLookupFormPatch(d, vd, {
        activeBag,
        collectionName: col,
        currentSlotId: form.slot_id,
      });
      laneTouchedRef.current = false;
      stageTouchedRef.current = false;
      set(formPatch);
    } catch (e) {
      setError(e?.message || 'Could not load selected order.');
    } finally {
      setLinkedLookupBusy(false);
    }
  };

  const handleLookupLinkedOrder = async () => {
    const clean = form.current_order_id.trim();
    setLinkedLookupBusy(true);
    setLinkedOrderOpen(true);
    setError('');
    try {
      const hits = await searchMultiFieldOrders(clean);
      setLinkedOrderHits(hits);
      if (hits.length === 1 && clean) {
        await applyLinkedOrderSelection(hits[0]);
        return;
      }
      if (hits.length === 0 && clean) {
        const loaded = await fetchFreshOrderDoc(clean, activeBag?.current_collection);
        if (loaded?.data) {
          await applyLinkedOrderSelection(loaded.data);
          return;
        }
        setLinkedOrderLookup(null);
        setError(`No order matched "${clean}". Try name, phone, area, bag code, or #order.`);
      }
    } catch (e) {
      setError(e?.message || 'Order lookup failed.');
    } finally {
      setLinkedLookupBusy(false);
    }
  };

  const handleLookupTargetOrder = async () => {
    const clean = targetOrderInput.trim();
    setLookupOrderBusy(true);
    setTargetOrderOpen(true);
    setError('');
    setFoundTargetOrder(null);
    try {
      const hits = await searchMultiFieldOrders(clean);
      setTargetOrderHits(hits);
      if (hits.length === 1 && clean) {
        setFoundTargetOrder(hits[0]);
        setTargetOrderOpen(false);
        return;
      }
      if (hits.length === 0 && clean) {
        const loaded = await fetchFreshOrderDoc(clean, activeBag?.current_collection);
        if (loaded?.data) {
          setFoundTargetOrder(loaded.data);
          setTargetOrderOpen(false);
          return;
        }
        setError(`No order matched "${clean}". Try name, phone, area, bag code, or #order.`);
      }
    } catch (e) {
      setError(e?.message || 'Order lookup failed.');
    } finally {
      setLookupOrderBusy(false);
    }
  };

  useEffect(() => {
    if (!targetOrderOpen) return undefined;
    const reqId = ++targetOrderReqIdRef.current;
    const t = window.setTimeout(async () => {
      const hits = await searchMultiFieldOrders(targetOrderInput);
      if (targetOrderReqIdRef.current === reqId) setTargetOrderHits(hits);
    }, 220);
    return () => window.clearTimeout(t);
  }, [targetOrderInput, targetOrderOpen]);

  useEffect(() => {
    if (!linkedOrderOpen) return undefined;
    const reqId = ++linkedOrderReqIdRef.current;
    const t = window.setTimeout(async () => {
      const hits = await searchMultiFieldOrders(form.current_order_id);
      if (linkedOrderReqIdRef.current === reqId) setLinkedOrderHits(hits);
    }, 220);
    return () => {
      linkedOrderReqIdRef.current += 1;
      window.clearTimeout(t);
    };
  }, [form.current_order_id, linkedOrderOpen]);

  const resolveFreeBagObject = () => {
    if (selectedFreeBagId) {
      const b = (bags || []).find((x) => x.id === selectedFreeBagId);
      if (b && !b.retired_legacy_bag && b.id !== activeBag?.id && !bagIsInCirculation(b)) return b;
    }
    const raw = parseBagCode(targetBagSearch).replace(/\s+/g, '').toUpperCase();
    if (raw && activeBag) {
      const b = (bags || []).find((x) => x.id !== activeBag.id && bagMatchesCode(x, raw));
      if (b && !b.retired_legacy_bag && !bagIsInCirculation(b)) return b;
    }
    return null;
  };

  const resolvedCandidateBag = resolveFreeBagObject();

  const handleTargetBagScanEnter = (inputEl) => {
    const raw = targetBagSearch.trim();
    if (!raw) return;
    const code = parseBagCode(raw).replace(/\s+/g, '').toUpperCase();
    const exact = (bags || []).find((b) => bagMatchesCode(b, code));
    if (exact) {
      if (exact.id === activeBag?.id) {
        setSelectedFreeBagId('');
        setScanOpFeedback({ type: 'info', text: `${bagDisplayCode(exact)} is already open right now.` });
        return;
      }
      if (exact.retired_legacy_bag) {
        setSelectedFreeBagId('');
        setScanOpFeedback({
          type: 'warn',
          text: `${bagDisplayCode(exact)} is a retired legacy sticker${exact.replaced_by_bag_id ? ` (replaced by ${exact.replaced_by_bag_id})` : ''}.`,
        });
        inputEl?.select?.();
        return;
      }
      if (bagIsInCirculation(exact)) {
        setSelectedFreeBagId('');
        setScanOpFeedback({
          type: 'warn',
          text: `${bagDisplayCode(exact)} is already active on Order #${exact.current_order_id}.`,
        });
        inputEl?.select?.();
        return;
      }
      setSelectedFreeBagId(exact.id);
      setError('');
      setScanOpFeedback({ type: 'ok', text: `Ready: ${bagDisplayCode(exact)} (Free) selected.` });
      return;
    }
    if (filteredFreeBags.length === 1) {
      const only = filteredFreeBags[0];
      setSelectedFreeBagId(only.id);
      setError('');
      setScanOpFeedback({ type: 'ok', text: `Ready: ${bagDisplayCode(only)} (Free) selected.` });
      return;
    }
    setSelectedFreeBagId('');
    setScanOpFeedback({
      type: 'warn',
      text: `No Free bag matched "${raw}". Scan again or pick from the grid below.`,
    });
    inputEl?.select?.();
  };

  const handleExecuteSwapBag = async () => {
    if (!canEdit || !activeBag || !savedOrderId) return;
    const newBag = resolveFreeBagObject();
    if (!newBag) {
      setError(
        conflictingBagMatch
          ? `Bag ${bagDisplayCode(conflictingBagMatch)} is currently active on Order #${conflictingBagMatch.current_order_id}. Choose a Free bag or free it first.`
          : 'Scan or pick a Free bag to swap in.',
      );
      return;
    }
    setSaving(true);
    setError('');
    try {
      const freshNewBagSnap = await getDoc(doc(db, 'jute_bags', newBag.id)).catch(() => null);
      if (freshNewBagSnap?.exists()) {
        const freshNewData = { id: freshNewBagSnap.id, ...freshNewBagSnap.data() };
        if (bagIsInCirculation(freshNewData) && freshNewData.current_order_id !== savedOrderId) {
          setError(`Bag ${bagDisplayCode(freshNewData)} is already active on Order #${freshNewData.order_global_number || freshNewData.current_order_id}. Choose a Free bag.`);
          setSaving(false);
          return;
        }
      }
      const actorEmail = user?.email || auth.currentUser?.email || 'manager';
      const actorName = String(user?.displayName || auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const freshLoaded = await fetchFreshOrderDoc(savedOrderId, activeBag.current_collection);
      const freshOrder = freshLoaded?.data || orderDoc;
      const freshVer = freshLoaded?.verDoc || verDoc || null;
      const targetCol = freshLoaded?.col || orderCollection || activeBag.current_collection || 'cartdetails';
      const batch = writeBatch(db);
      const curSlot = String(form.slot_id || activeBag.slot_id || '').trim().toUpperCase();
      const prevNewSlot = String(freshNewBagSnap?.exists() ? (freshNewBagSnap.data()?.slot_id || '') : (newBag.slot_id || '')).trim().toUpperCase();
      const prevActiveSlot = String(activeBag.slot_id || '').trim().toUpperCase();
      const isFreeTarget = form.status === 'unassigned';
      const rawSwapCnt = String(form.cloth_count ?? '').trim();
      const explicitSwapCnt = rawSwapCnt !== '' && Number.isFinite(Number(rawSwapCnt)) && Number(rawSwapCnt) >= 0 ? Math.round(Number(rawSwapCnt)) : null;
      const syncedFields = freshOrder
        ? buildBagSyncFieldsFromOrder(freshOrder, freshVer, {
            bag: activeBag,
            bagId: newBag.id,
            collectionName: targetCol,
            preferredService: activeBag.current_service || splitService || '',
            preferredLane: form.service_lane || activeBag.service_lane || '',
            explicitClothCount: explicitSwapCnt ?? activeBag.cloth_count,
          })
        : {};
      const newBagBase = {
        ...syncedFields,
        status: activeBag.status && activeBag.status !== 'unassigned' ? activeBag.status : 'at_store',
        bag_stage: form.bag_stage || activeBag.bag_stage || 'at_store_intake',
        service_lane: form.service_lane || activeBag.service_lane || syncedFields.service_lane || 'wash_fold',
        slot_id: curSlot || null,
        current_order_id: freshOrder?.id || savedOrderId,
        current_collection: targetCol,
        current_customer_name: form.current_customer_name || activeBag.current_customer_name || syncedFields.current_customer_name || freshOrder?.userName || freshOrder?.customerName || '',
        current_customer_phone: activeBag.current_customer_phone || syncedFields.current_customer_phone || null,
        current_service: activeBag.current_service || syncedFields.current_service || splitService || 'Wash & Fold',
        area_zone: activeBag.area_zone || syncedFields.area_zone || freshOrder?.area || '',
        ...(activeBag.split_note ? { split_note: activeBag.split_note } : {}),
        ...(Array.isArray(activeBag.bag_notes) && activeBag.bag_notes.length > 0
          ? { bag_notes: activeBag.bag_notes, latest_bag_note: activeBag.latest_bag_note || activeBag.bag_notes[activeBag.bag_notes.length - 1]?.text || '' }
          : {}),
        priority_pinned: Boolean(form.priority_pinned),
        priority_pin_note: form.priority_pinned ? form.priority_pin_note || '' : '',
        assigned_worker_id: isFreeTarget ? null : (form.assigned_worker_id || activeBag.assigned_worker_id || null),
        assigned_worker_name: isFreeTarget ? null : (form.assigned_worker_name || activeBag.assigned_worker_name || null),
        assigned_worker_role: isFreeTarget ? null : (form.assigned_worker_role || activeBag.assigned_worker_role || null),
        awaiting_crate_return: false,
        conflict_flag: false,
        conflict_status: null,
        conflict_reason: null,
        conflict_slot_id: null,
        conflict_order_id: null,
        conflict_order_number: null,
        conflict_customer_name: null,
        conflict_previous_order_id: null,
        conflict_detected_at: null,
      };
      const newBagPayload = {
        ...newBagBase,
        assigned_worker_at: isFreeTarget ? null : (activeBag.assigned_worker_at || (form.assigned_worker_id ? serverTimestamp() : null)),
        ...(!newBag.assigned_at ? { assigned_at: activeBag.assigned_at || serverTimestamp() } : {}),
        previous_codes: arrayUnion(activeBag.id),
        updated_at: serverTimestamp(),
      };
      batch.set(doc(db, 'jute_bags', newBag.id), newBagPayload, { merge: true });
      const oldClearPatch = {
        status: 'unassigned',
        bag_stage: null,
        slot_id: null,
        current_order_id: null,
        current_collection: null,
        order_global_number: null,
        order_number: null,
        globalOrderNumber: null,
        current_customer_name: null,
        current_customer_phone: null,
        area_zone: null,
        current_service: null,
        cloth_count: null,
        cloth_count_verified: null,
        verified_cloth_count: null,
        order_total_pieces: null,
        weight_kg: null,
        order_total_kg: null,
        service_breakdown: null,
        order_items_summary: '',
        split_note: '',
        bag_notes: [],
        latest_bag_note: null,
        latest_bag_note_at: null,
        latest_bag_note_by: null,
        priority_pinned: false,
        priority_pin_note: null,
        delivery_rack_override: false,
        delivery_rack_override_rack: null,
        delivery_rack_override_reason: null,
        conflict_flag: false,
        conflict_status: null,
        conflict_reason: null,
        conflict_slot_id: null,
        conflict_order_id: null,
        conflict_order_number: null,
        conflict_customer_name: null,
        conflict_previous_order_id: null,
        conflict_detected_at: null,
        assigned_worker_id: null,
        assigned_worker_name: null,
        assigned_worker_role: null,
        assigned_worker_at: null,
        awaiting_crate_return: true,
      };
      batch.set(
        doc(db, 'jute_bags', activeBag.id),
        { ...oldClearPatch, updated_at: serverTimestamp() },
        { merge: true },
      );

      // Detach newBag from its previous slot (including CR1/CR2) and activeBag from activeBag.slot_id if different from curSlot
      if (prevNewSlot && prevNewSlot !== curSlot) {
        const oldNewSnap = await getDoc(doc(db, 'dark_store_slots', prevNewSlot)).catch(() => null);
        if (oldNewSnap?.exists()) {
          const remNewIds = (Array.isArray(oldNewSnap.data()?.bagIds) ? oldNewSnap.data().bagIds : []).filter((id) => id !== newBag.id);
          batch.set(doc(db, 'dark_store_slots', prevNewSlot), { slotId: prevNewSlot, bagIds: remNewIds, usedUnits: remNewIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      if (prevActiveSlot && prevActiveSlot !== curSlot) {
        const oldActSnap = await getDoc(doc(db, 'dark_store_slots', prevActiveSlot)).catch(() => null);
        if (oldActSnap?.exists()) {
          const remActIds = (Array.isArray(oldActSnap.data()?.bagIds) ? oldActSnap.data().bagIds : []).filter((id) => id !== activeBag.id);
          batch.set(doc(db, 'dark_store_slots', prevActiveSlot), { slotId: prevActiveSlot, bagIds: remActIds, usedUnits: remActIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      if (curSlot) {
        const isCrate = curSlot === 'CR1' || curSlot === 'CR2';
        const freshSlotSnap = await getDoc(doc(db, 'dark_store_slots', curSlot)).catch(() => null);
        const curIds = freshSlotSnap?.exists() && Array.isArray(freshSlotSnap.data()?.bagIds)
          ? freshSlotSnap.data().bagIds
          : [];
        const nextIds = Array.from(new Set([...curIds.filter((id) => id !== activeBag.id), newBag.id]));
        batch.set(
          doc(db, 'dark_store_slots', curSlot),
          {
            slotId: curSlot,
            ...(isCrate ? { rackCode: curSlot, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
            bagIds: nextIds,
            usedUnits: nextIds.length,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }

      let nextOrderState = null;
      if (freshOrder?.id) {
        const replaceId = (arr) =>
          Array.isArray(arr) ? Array.from(new Set(arr.map((x) => (x === activeBag.id ? newBag.id : x)))) : undefined;
        const prevBags = Array.isArray(freshOrder.bags) ? freshOrder.bags : [];
        let replacedEntry = false;
        const nextBags = prevBags.map((entry) => {
          if (entry && (entry.bagId === activeBag.id || entry.bag_id === activeBag.id)) {
            replacedEntry = true;
            return { ...entry, bagId: newBag.id };
          }
          return entry;
        });
        if (!replacedEntry) {
          nextBags.push({ bagId: newBag.id, service: newBagPayload.current_service || 'Laundry' });
        }
        const nextJuteIds = replaceId(freshOrder.juteBagIds) || nextBags.map((x) => x.bagId);
        const orderPatch = {
          bags: nextBags,
          bagFlow: 'per-order-v2',
          juteBagIds: nextJuteIds,
          updatedAt: serverTimestamp(),
        };
        if (Array.isArray(freshOrder.readyBagIds)) orderPatch.readyBagIds = replaceId(freshOrder.readyBagIds);
        if (Array.isArray(freshOrder.deliveryJuteBagIds)) orderPatch.deliveryJuteBagIds = replaceId(freshOrder.deliveryJuteBagIds);
        batch.set(doc(db, targetCol, freshOrder.id), orderPatch, { merge: true });
        nextOrderState = {
          ...freshOrder,
          bags: nextBags,
          juteBagIds: nextJuteIds,
          bagFlow: 'per-order-v2',
          ...(orderPatch.readyBagIds ? { readyBagIds: orderPatch.readyBagIds } : {}),
          ...(orderPatch.deliveryJuteBagIds ? { deliveryJuteBagIds: orderPatch.deliveryJuteBagIds } : {}),
        };
      }

      await batch.commit();

      const clientNewPatch = {
        ...newBagBase,
        ...(!newBag.assigned_at ? { assigned_at: activeBag.assigned_at || new Date().toISOString() } : {}),
        updated_at: new Date().toISOString(),
      };
      onBagsPatched?.([
        { id: newBag.id, patch: clientNewPatch },
        { id: activeBag.id, patch: { ...oldClearPatch, updated_at: new Date().toISOString() } },
      ]);
      if (nextOrderState) setOrderDoc(nextOrderState);

      const oldCode = bagDisplayCode(activeBag);
      const newCode = bagDisplayCode(newBag);
      await addDoc(collection(db, 'bag_assignment_history'), {
        event: 'bag_swapped',
        action: 'bag_swapped',
        bag_id: newBag.id,
        replaced_bag_id: activeBag.id,
        bag_code: newCode,
        order_id: freshOrder?.id || savedOrderId,
        ...(freshOrder?.globalOrderNumber || activeBag.order_global_number ? { order_number: String(freshOrder?.globalOrderNumber || activeBag.order_global_number) } : {}),
        ...(freshOrder?.userName || freshOrder?.customerName || activeBag.current_customer_name ? { customer_name: String(freshOrder?.userName || freshOrder?.customerName || activeBag.current_customer_name) } : {}),
        from_stage: activeBag.bag_stage || null,
        to_stage: newBagPayload.bag_stage || null,
        previous_slot_id: activeBag.slot_id || null,
        slot_id: curSlot || null,
        by: actorEmail,
        actor_id: actorEmail,
        actor_name: actorName,
        portal: 'manager',
        at: serverTimestamp(),
        timestamp: serverTimestamp(),
      }).catch(() => {});

      logManagerActivity(db, auth, {
        action: 'dark_store_bag_swapped',
        details: `Swapped bag ${oldCode} -> ${newCode} on Order #${freshOrder?.globalOrderNumber || savedOrderId}`,
        metadata: { oldCode, newCode, orderId: savedOrderId },
      });

      onSaved?.(`Swapped ${oldCode} -> ${newCode} on order #${freshOrder?.globalOrderNumber || savedOrderId}`);
      setSelectedBagId(newBag.id);
      onSelectBag?.({ ...newBag, ...clientNewPatch });
      setBagOpMode('');
    } catch (e) {
      setError(e?.message || 'Could not swap bag.');
    } finally {
      setSaving(false);
    }
  };

  const handleExecuteAddSplitBag = async () => {
    if (!canEdit || !activeBag || !savedOrderId) return;
    const newBag = resolveFreeBagObject();
    if (!newBag) {
      setError(
        conflictingBagMatch
          ? `Bag ${bagDisplayCode(conflictingBagMatch)} is already active on Order #${conflictingBagMatch.current_order_id}.`
          : 'Scan or pick a Free bag to add to this order.',
      );
      return;
    }
    setSaving(true);
    setError('');
    setScanOpFeedback(null);
    try {
      const freshSplitBagSnap = await getDoc(doc(db, 'jute_bags', newBag.id)).catch(() => null);
      if (freshSplitBagSnap?.exists()) {
        const fsb = { id: freshSplitBagSnap.id, ...freshSplitBagSnap.data() };
        if (bagIsInCirculation(fsb) && fsb.current_order_id !== savedOrderId) {
          setError(`Bag ${bagDisplayCode(fsb)} is already active on Order #${fsb.order_global_number || fsb.current_order_id}.`);
          setSaving(false);
          return;
        }
      }
      const cleanSlotCheck = String(splitSlotId || '').trim().toUpperCase();
      let freshSplitSlotSnap = null;
      if (cleanSlotCheck) {
        freshSplitSlotSnap = await getDoc(doc(db, 'dark_store_slots', cleanSlotCheck)).catch(() => null);
        if (cleanSlotCheck !== 'CR1' && cleanSlotCheck !== 'CR2' && freshSplitSlotSnap?.exists()) {
          const curSlotIds = Array.isArray(freshSplitSlotSnap.data()?.bagIds) ? freshSplitSlotSnap.data().bagIds : [];
          if (!curSlotIds.includes(newBag.id) && curSlotIds.length >= 3) {
            setError(`Rack slot ${cleanSlotCheck} is full (3/3 bags). Choose another slot.`);
            setSaving(false);
            return;
          }
        }
      }
      const actorEmail = auth.currentUser?.email || 'manager';
      const actorName = String(user?.displayName || auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const freshLoaded = await fetchFreshOrderDoc(savedOrderId, activeBag.current_collection);
      const freshOrder = freshLoaded?.data || orderDoc;
      const freshVer = freshLoaded?.verDoc || verDoc || null;
      const targetCol = freshLoaded?.col || orderCollection || activeBag.current_collection || 'cartdetails';
      const batch = writeBatch(db);
      const cleanSlot = String(splitSlotId || '').trim().toUpperCase();
      const chosenLane = splitLane || inferLaneFromSvc(splitService);
      const rawSplitCnt = String(splitClothCount ?? '').trim();
      const parsedSplitCnt =
        rawSplitCnt !== '' && Number.isFinite(Number(rawSplitCnt)) && Number(rawSplitCnt) >= 0
          ? Math.round(Number(rawSplitCnt))
          : null;
      const rawSplitWt = String(splitWeightKg ?? '').trim();
      const parsedSplitWt =
        rawSplitWt !== '' && Number.isFinite(Number(rawSplitWt)) && Number(rawSplitWt) >= 0
          ? Math.round(Number(rawSplitWt) * 10) / 10
          : null;
      const syncedSplit = freshOrder
        ? buildBagSyncFieldsFromOrder(freshOrder, freshVer, {
            bag: newBag,
            bagId: newBag.id,
            collectionName: targetCol,
            preferredService: splitService.trim() || 'Wash & Fold',
            preferredLane: chosenLane,
            explicitClothCount: parsedSplitCnt,
          })
        : {};
      const splitBase = {
        ...syncedSplit,
        status: 'at_store',
        bag_stage: 'at_store_intake',
        service_lane: chosenLane,
        slot_id: cleanSlot || null,
        awaiting_crate_return: false,
        conflict_flag: false,
        conflict_status: null,
        conflict_reason: null,
        conflict_slot_id: null,
        conflict_order_id: null,
        conflict_order_number: null,
        conflict_customer_name: null,
        conflict_previous_order_id: null,
        conflict_detected_at: null,
        current_order_id: freshOrder?.id || savedOrderId,
        current_collection: targetCol,
        current_customer_name: activeBag.current_customer_name || syncedSplit.current_customer_name || freshOrder?.userName || freshOrder?.customerName || '',
        current_service: splitService.trim() || syncedSplit.current_service || 'Wash & Fold',
        area_zone: activeBag.area_zone || syncedSplit.area_zone || freshOrder?.area || '',
        split_note: splitNote.trim(),
        ...(parsedSplitCnt !== null
          ? { cloth_count: parsedSplitCnt, cloth_count_verified: parsedSplitCnt, verified_cloth_count: parsedSplitCnt }
          : {}),
        ...(parsedSplitWt !== null ? { weight_kg: parsedSplitWt } : {}),
      };
      const newBagPayload = {
        ...splitBase,
        ...(!newBag.assigned_at ? { assigned_at: serverTimestamp() } : {}),
        updated_at: serverTimestamp(),
      };
      batch.set(doc(db, 'jute_bags', newBag.id), newBagPayload, { merge: true });

      const prevSplitSlot = String(freshSplitBagSnap?.exists() ? (freshSplitBagSnap.data()?.slot_id || '') : (newBag.slot_id || '')).trim().toUpperCase();
      if (prevSplitSlot && prevSplitSlot !== cleanSlot) {
        const oldSplitSnap = await getDoc(doc(db, 'dark_store_slots', prevSplitSlot)).catch(() => null);
        if (oldSplitSnap?.exists()) {
          const remIds = (Array.isArray(oldSplitSnap.data()?.bagIds) ? oldSplitSnap.data().bagIds : []).filter((id) => id !== newBag.id);
          batch.set(doc(db, 'dark_store_slots', prevSplitSlot), { slotId: prevSplitSlot, bagIds: remIds, usedUnits: remIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
      }
      if (cleanSlot) {
        const isCrate = cleanSlot === 'CR1' || cleanSlot === 'CR2';
        const curIds = freshSplitSlotSnap?.exists() && Array.isArray(freshSplitSlotSnap.data()?.bagIds)
          ? freshSplitSlotSnap.data().bagIds
          : [];
        const nextIds = Array.from(new Set([...curIds, newBag.id]));
        batch.set(
          doc(db, 'dark_store_slots', cleanSlot),
          {
            slotId: cleanSlot,
            ...(isCrate ? { rackCode: cleanSlot, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
            bagIds: nextIds,
            usedUnits: nextIds.length,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }

      let nextBagsList = null;
      let nextJuteIds = null;
      if (freshOrder?.id) {
        let existingBags = Array.isArray(freshOrder.bags) ? [...freshOrder.bags] : [];
        if (!existingBags.some((x) => String(x?.bagId || x?.bag_id || '').trim() === activeBag.id)) {
          existingBags = upsertOrderBagEntry(existingBags, {
            bagId: activeBag.id,
            service: activeBag.current_service || 'Laundry',
          });
        }
        existingBags = upsertOrderBagEntry(existingBags, {
          bagId: newBag.id,
          service: newBagPayload.current_service,
          ...(splitNote.trim() ? { splitNote: splitNote.trim() } : {}),
        });
        nextBagsList = existingBags;
        nextJuteIds = Array.from(new Set([...(Array.isArray(freshOrder.juteBagIds) ? freshOrder.juteBagIds : []), activeBag.id, newBag.id]));
        batch.set(
          doc(db, targetCol, freshOrder.id),
          { bags: nextBagsList, juteBagIds: nextJuteIds, bagFlow: 'per-order-v2', updatedAt: serverTimestamp() },
          { merge: true },
        );
      }

      await batch.commit();

      const clientNewPatch = {
        ...splitBase,
        ...(!newBag.assigned_at ? { assigned_at: new Date().toISOString() } : {}),
        updated_at: new Date().toISOString(),
      };
      onBagsPatched?.([{ id: newBag.id, patch: clientNewPatch }]);
      if (freshOrder?.id && nextBagsList) {
        setOrderCollection(targetCol);
        setOrderDoc({ ...freshOrder, bags: nextBagsList, juteBagIds: nextJuteIds, bagFlow: 'per-order-v2' });
      }

      const newCode = bagDisplayCode(newBag);
      await addDoc(collection(db, 'bag_assignment_history'), {
        event: 'bag_added_split',
        action: 'bag_added_split',
        bag_id: newBag.id,
        sibling_bag_id: activeBag.id,
        bag_code: newCode,
        order_id: freshOrder?.id || savedOrderId,
        ...(freshOrder?.globalOrderNumber || activeBag.order_global_number ? { order_number: String(freshOrder?.globalOrderNumber || activeBag.order_global_number) } : {}),
        ...(freshOrder?.userName || freshOrder?.customerName || activeBag.current_customer_name ? { customer_name: String(freshOrder?.userName || freshOrder?.customerName || activeBag.current_customer_name) } : {}),
        service: newBagPayload.current_service,
        from_stage: newBag.bag_stage || null,
        to_stage: newBagPayload.bag_stage || 'at_store_intake',
        previous_slot_id: newBag.slot_id || null,
        slot_id: cleanSlot || null,
        by: actorEmail,
        actor_id: actorEmail,
        actor_name: actorName,
        portal: 'manager',
        at: serverTimestamp(),
        timestamp: serverTimestamp(),
      }).catch(() => {});

      logManagerActivity(db, auth, {
        action: 'dark_store_bag_split_added',
        details: `Added bag ${newCode} (${newBagPayload.current_service}) to Order #${freshOrder?.globalOrderNumber || savedOrderId}`,
        metadata: { newCode, service: newBagPayload.current_service, orderId: savedOrderId },
      });

      const orderLabel = `#${freshOrder?.globalOrderNumber || savedOrderId}`;
      onSaved?.(`Attached bag ${newCode} to Order ${orderLabel}`);
      setSplitSuccessInfo({ id: newBag.id, code: newCode, bagObj: { ...newBag, ...clientNewPatch }, orderLabel });
      setSelectedFreeBagId('');
      setTargetBagSearch('');
      setSplitClothCount('');
      setSplitWeightKg('');
      setSplitSlotId('');
      const nextIdx = Math.max(2, (nextJuteIds?.length || linkedBags.length + 1) + 1);
      setSplitNote(`Split load · Bag ${nextIdx}`);
      window.setTimeout(() => targetBagInputRef.current?.focus(), 40);
    } catch (e) {
      setError(e?.message || 'Could not add bag to order.');
    } finally {
      setSaving(false);
    }
  };

  const handleExecuteMoveToOrder = async (skipConflictConfirm = false) => {
    if (!canEdit || !activeBag || !foundTargetOrder) return;
    const isConflictReassign = Boolean(activeBag?.conflict_flag);
    const effectivePrevOrderId = savedOrderId || String(activeBag?.conflict_order_id || '').trim();
    if (foundTargetOrder.id === savedOrderId) {
      setError('Bag is already on this order.');
      return;
    }
    const targetLabel = foundTargetOrder.globalOrderNumber || foundTargetOrder.id;
    const prevLabel = activeBag?.conflict_order_number || orderDoc?.globalOrderNumber || effectivePrevOrderId;
    if (isConflictReassign && !skipConflictConfirm) {
      setConfirmDialog({
        title: `Reassign Conflicted Bag ${bagDisplayCode(activeBag)}?`,
        description: `Reassign to Order #${targetLabel}? This will clear the conflict${effectivePrevOrderId ? ` and AUTOMATICALLY mark previous Order #${prevLabel} as DELIVERED` : ''}.`,
        confirmLabel: 'Reassign & Clear Conflict',
        tone: 'warn',
        onConfirm: () => handleExecuteMoveToOrder(true),
      });
      return;
    }
    setSaving(true);
    setError('');
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const actorName = String(user?.displayName || auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const actorUid = auth.currentUser?.uid || '';
      const batch = writeBatch(db);
      const targetCol = foundTargetOrder._collection || 'cartdetails';
      const prevLoaded = effectivePrevOrderId ? await fetchFreshOrderDoc(effectivePrevOrderId, activeBag.current_collection) : null;
      const targetLoaded = await fetchFreshOrderDoc(foundTargetOrder.id, targetCol);
      const freshPrev = prevLoaded?.data || (effectivePrevOrderId === orderDoc?.id ? orderDoc : null);
      const freshPrevCol = prevLoaded?.col || orderCollection || 'cartdetails';
      const freshTarget = targetLoaded?.data || foundTargetOrder;
      const freshTargetVer = targetLoaded?.verDoc || null;
      const freshTargetCol = targetLoaded?.col || targetCol;
      const isFreshAssign = !savedOrderId || activeBag.status === 'unassigned' || !activeBag.bag_stage;
      const derivedTargetState = isFreshAssign ? deriveBagStageAndStatusFromOrder(freshTarget) : null;
      const syncedMove = buildBagSyncFieldsFromOrder(freshTarget, freshTargetVer, {
        bag: activeBag,
        bagId: activeBag.id,
        collectionName: freshTargetCol,
      });

      if (freshPrev?.id) {
        const { patch: strippedPatch } = stripBagAliasesFromOrderDoc(freshPrev, [activeBag.id, activeBag.short_code]);
        const oldPatch = {
          ...strippedPatch,
          updatedAt: serverTimestamp(),
        };
        if (isConflictReassign) {
          const remainingJuteIds = Array.isArray(strippedPatch.juteBagIds) ? strippedPatch.juteBagIds : [];
          const hasSiblingActiveBags = remainingJuteIds.length > 0;
          Object.assign(oldPatch, {
            ...(!hasSiblingActiveBags ? {
              status: 'delivered',
              zoneStatus: 'delivered',
              deliveredAt: serverTimestamp(),
              deliveredMarkedAt: serverTimestamp(),
              deliveryCompletedAt: serverTimestamp(),
              deliveredMarkedBy: actorEmail,
              deliveredMarkedByEmail: actorEmail,
              deliveredMarkedByUid: actorUid,
              deliveredReason: 'conflict_bag_reassigned',
              lastEditedBy: actorEmail,
              lastEditedByName: actorEmail,
              lastEditedByRole: 'manager',
              lastEditedVia: 'manager_dashboard',
              lastEditedAt: serverTimestamp(),
              juteBagsDelivered: true,
              juteBagsDeliveredAt: serverTimestamp(),
            } : {}),
            deliveredJuteBagIds: arrayUnion(activeBag.id),
            conflictFlag: false,
            conflictStatus: 'resolved',
            conflictResolved: true,
            conflictResolvedAt: serverTimestamp(),
            conflictResolvedBy: actorEmail,
            conflictResolvedByUid: actorUid,
            conflictResolvedByBagId: activeBag.id,
            conflictResolvedToOrderId: freshTarget.id,
            conflictResolutionNote: `Bag ${bagDisplayCode(activeBag)} reassigned to Order #${targetLabel}`,
            conflictBagIds: arrayRemove(activeBag.id),
          });
        }
        batch.set(doc(db, freshPrevCol, freshPrev.id), oldPatch, { merge: true });
      }
      const nextTargetBags = upsertOrderBagEntry(freshTarget.bags, {
        bagId: activeBag.id,
        service: syncedMove.current_service || activeBag.current_service || 'Wash & Fold',
        lane: syncedMove.service_lane || activeBag.service_lane || 'wash_fold',
      });
      const nextTargetJuteIds = Array.from(new Set([...(Array.isArray(freshTarget.juteBagIds) ? freshTarget.juteBagIds : []), activeBag.id]));
      batch.set(
        doc(db, freshTargetCol, freshTarget.id),
        { bags: nextTargetBags, juteBagIds: nextTargetJuteIds, bagFlow: 'per-order-v2', updatedAt: serverTimestamp() },
        { merge: true },
      );
      const isCrateSlot = activeBag.slot_id === 'CR1' || activeBag.slot_id === 'CR2';
      const slotsToClear = isConflictReassign
        ? Array.from(new Set([activeBag.slot_id, activeBag.conflict_slot_id].filter(Boolean)))
        : (isCrateSlot ? [activeBag.slot_id] : []);
      for (const sid of slotsToClear) {
        const freshSlSnap = await getDoc(doc(db, 'dark_store_slots', sid)).catch(() => null);
        if (freshSlSnap?.exists()) {
          const nextIds = (Array.isArray(freshSlSnap.data()?.bagIds) ? freshSlSnap.data().bagIds : []).filter((x) => x !== activeBag.id);
          batch.set(
            doc(db, 'dark_store_slots', sid),
            { slotId: sid, bagIds: nextIds, usedUnits: nextIds.length, updatedAt: serverTimestamp() },
            { merge: true },
          );
        }
      }
      const customerName = syncedMove.current_customer_name || freshTarget.userName || freshTarget.customerName || '';
      const moveBase = {
        ...syncedMove,
        status: derivedTargetState ? (derivedTargetState.bagStatus || 'at_store') : (activeBag.status && activeBag.status !== 'unassigned' ? activeBag.status : 'at_store'),
        ...(isConflictReassign ? { bag_stage: 'at_store_intake', slot_id: null } : (derivedTargetState ? { bag_stage: derivedTargetState.bagStage || 'at_store_intake' } : {})),
        ...(isCrateSlot && !isConflictReassign ? { slot_id: null } : {}),
        ...(isConflictReassign
          ? {
              conflict_flag: false,
              conflict_status: 'resolved',
              conflict_reason: null,
              conflict_slot_id: null,
              conflict_order_id: null,
              conflict_order_number: null,
              conflict_customer_name: null,
              conflict_resolved_by: actorEmail,
              conflict_resolved_by_uid: actorUid,
            }
          : {}),
        awaiting_crate_return: false,
        current_order_id: freshTarget.id,
        current_collection: freshTargetCol,
        current_customer_name: customerName,
        area_zone: syncedMove.area_zone || freshTarget.area || '',
      };
      batch.set(
        doc(db, 'jute_bags', activeBag.id),
        {
          ...moveBase,
          ...(isConflictReassign ? { conflict_resolved_at: serverTimestamp() } : {}),
          ...(!activeBag.assigned_at ? { assigned_at: serverTimestamp() } : {}),
          updated_at: serverTimestamp(),
        },
        { merge: true },
      );
      await batch.commit();

      onBagsPatched?.([
        {
          id: activeBag.id,
          patch: {
            ...moveBase,
            ...(isConflictReassign ? { conflict_resolved_at: new Date().toISOString() } : {}),
            ...(!activeBag.assigned_at ? { assigned_at: new Date().toISOString() } : {}),
            updated_at: new Date().toISOString(),
          },
        },
      ]);

      await addDoc(collection(db, 'bag_assignment_history'), {
        event: isConflictReassign ? 'conflict_resolved_reassigned' : (isFreshAssign ? 'bag_assigned' : 'bag_moved_order'),
        action: isConflictReassign ? 'conflict_resolved_reassigned' : (isFreshAssign ? 'bag_assigned' : 'bag_moved_order'),
        bag_id: activeBag.id,
        bag_code: bagDisplayCode(activeBag),
        previous_order_id: effectivePrevOrderId || null,
        order_id: freshTarget.id,
        ...(freshTarget?.globalOrderNumber ? { order_number: String(freshTarget.globalOrderNumber) } : {}),
        ...(freshTarget?.userName || freshTarget?.customerName ? { customer_name: String(freshTarget.userName || freshTarget.customerName) } : {}),
        from_stage: activeBag.bag_stage || null,
        to_stage: moveBase.bag_stage || activeBag.bag_stage || null,
        previous_slot_id: activeBag.slot_id || null,
        slot_id: moveBase.slot_id !== undefined ? (moveBase.slot_id || null) : (activeBag.slot_id || null),
        previous_order_marked_delivered: isConflictReassign && Boolean(freshPrev?.id),
        by: actorEmail,
        actor_id: actorEmail,
        actor_name: actorName,
        portal: 'manager',
        at: serverTimestamp(),
        timestamp: serverTimestamp(),
      }).catch(() => {});

      logManagerActivity(db, auth, {
        action: isConflictReassign ? 'dark_store_conflict_reassigned' : (isFreshAssign ? 'dark_store_bag_assigned' : 'dark_store_bag_moved_order'),
        details: isConflictReassign
          ? `Resolved conflict on bag ${bagDisplayCode(activeBag)} -> Order #${targetLabel}${effectivePrevOrderId ? ` (prev Order #${prevLabel} auto-marked delivered)` : ''}`
          : `${isFreshAssign ? 'Assigned' : 'Moved'} bag ${bagDisplayCode(activeBag)} -> Order #${targetLabel}`,
        metadata: { bagCode: bagDisplayCode(activeBag), orderId: targetLabel },
      });

      onSaved?.(
        isConflictReassign
          ? `Reassigned ${bagDisplayCode(activeBag)} -> Order #${targetLabel}${effectivePrevOrderId ? ` · Order #${prevLabel} marked Delivered` : ''}`
          : `${isFreshAssign ? 'Assigned' : 'Moved'} ${bagDisplayCode(activeBag)} -> Order #${targetLabel}`,
      );
      onClose?.();
    } catch (e) {
      setError(e?.message || 'Could not move bag to target order.');
    } finally {
      setSaving(false);
    }
  };

  const handleSendBagNote = async () => {
    const cleanText = noteInput.trim();
    if (!canEdit || !activeBag || !cleanText || sendingNote) return;
    setSendingNote(true);
    setError('');
    try {
      const actorEmail = auth.currentUser?.email || 'manager';
      const actorName = String(user?.displayName || auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const authorName = String(auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const entry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text: cleanText,
        authorName,
        authorRole: 'manager',
        authorId: String(auth.currentUser?.uid || actorEmail),
        createdAtMs: Date.now(),
      };
      await updateDoc(doc(db, 'jute_bags', activeBag.id), {
        bag_notes: arrayUnion(entry),
        latest_bag_note: cleanText,
        latest_bag_note_by: authorName,
        latest_bag_note_role: 'manager',
        latest_bag_note_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
      setBagNotes((prev) => [...prev, entry]);
      setNoteInput('');
      onSaved?.(`Added note on bag ${bagDisplayCode(activeBag)}`);
    } catch (e) {
      setError(e?.message || 'Could not send bag note.');
    } finally {
      setSendingNote(false);
    }
  };

  const handlePlaceInCrate = async (crateId) => {
    if (!canEdit || !activeBag?.id || saving) return;
    setSaving(true);
    setError('');
    try {
      const cid = String(crateId || '').trim().toUpperCase();
      const prevSlot = String(activeBag.slot_id || '').trim().toUpperCase();
      const [prevSnap, crateSnap] = await Promise.all([
        prevSlot && prevSlot !== cid ? getDoc(doc(db, 'dark_store_slots', prevSlot)).catch(() => null) : Promise.resolve(null),
        getDoc(doc(db, 'dark_store_slots', cid)).catch(() => null),
      ]);
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'jute_bags', activeBag.id),
        { status: 'unassigned', bag_stage: null, slot_id: cid, awaiting_crate_return: false, updated_at: serverTimestamp() },
        { merge: true },
      );
      if (prevSlot && prevSlot !== cid && prevSnap?.exists()) {
        const prevIds = Array.isArray(prevSnap.data()?.bagIds) ? prevSnap.data().bagIds : [];
        const nextOldIds = prevIds.filter((x) => x !== activeBag.id);
        batch.set(
          doc(db, 'dark_store_slots', prevSlot),
          { slotId: prevSlot, bagIds: nextOldIds, usedUnits: nextOldIds.length, updatedAt: serverTimestamp() },
          { merge: true },
        );
      }
      const curCrateIds = crateSnap?.exists() && Array.isArray(crateSnap.data()?.bagIds) ? crateSnap.data().bagIds : [];
      const nextCrateIds = Array.from(new Set([...curCrateIds, activeBag.id]));
      batch.set(
        doc(db, 'dark_store_slots', cid),
        { slotId: cid, rackCode: cid, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25, bagIds: nextCrateIds, usedUnits: nextCrateIds.length, updatedAt: serverTimestamp() },
        { merge: true },
      );
      await batch.commit();
      formDirtyRef.current = false;
      setForm((prev) => ({ ...prev, status: 'unassigned', slot_id: crateId }));
      onBagsPatched?.([
        {
          id: activeBag.id,
          patch: { status: 'unassigned', slot_id: crateId, awaiting_crate_return: false, updated_at: new Date().toISOString() },
        },
      ]);
      onSaved?.(`Placed ${bagDisplayCode(activeBag)} in ${crateId === 'CR1' ? 'Crate 1 (CR1)' : 'Crate 2 (CR2)'}`);
    } catch (e) {
      setError(e?.message || 'Failed to place bag in crate.');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickFreeBag = () => {
    if (!canEdit || !activeBag) return;
    laneTouchedRef.current = false;
    stageTouchedRef.current = false;
    setLinkedOrderLookup(null);
    if (!savedOrderId && !order) {
      setOrderDoc(null);
      setVerDoc(null);
    }
    set({
      status: 'unassigned',
      bag_stage: '',
      slot_id: form.slot_id === 'CR1' || form.slot_id === 'CR2' ? form.slot_id : '',
      cloth_count: '',
      current_order_id: '',
      current_customer_name: '',
      current_service: '',
      assigned_worker_id: '',
      assigned_worker_name: '',
      assigned_worker_role: '',
      priority_pinned: false,
      priority_pin_note: '',
      reason: form.reason || 'Released / cleared bag manually',
    });
  };

  const handleSave = async (e, { skipSlotConfirm = false } = {}) => {
    e?.preventDefault?.();
    if (!canEdit) return;
    setError('');
    if (activeBag) {
      const prevSlotCheck = String(activeBag.slot_id || '').trim().toUpperCase();
      const nextSlotCheck = String(form.slot_id || '').trim().toUpperCase();
      const rawOrderPreview = form.current_order_id.trim();
      const statusInputPreview = rawOrderPreview && form.status === 'unassigned' ? 'at_store' : (form.status || 'unassigned');
      const isCrateCheck = nextSlotCheck === 'CR1' || nextSlotCheck === 'CR2';
      const plannedSlotCheck = statusInputPreview === 'unassigned' ? (isCrateCheck ? nextSlotCheck : '') : nextSlotCheck;
      if (plannedSlotCheck && plannedSlotCheck !== prevSlotCheck && !isCrateCheck) {
        const targetSlotDoc = (slots || []).find((s) => s.slotId === plannedSlotCheck);
        const liveIds = (bags || [])
          .filter((b) => b.id !== activeBag.id && String(b.slot_id || '').trim().toUpperCase() === plannedSlotCheck)
          .map((b) => bagDisplayCode(b) || b.id);
        const existingIds = liveIds.length > 0
          ? liveIds
          : Array.from(new Set([...(targetSlotDoc?.bagIds || [])])).filter((id) => id && id !== activeBag.id);
        if (existingIds.length >= 3) {
          setError(`Rack ${plannedSlotCheck} is already full (3/3 max). Pick another slot.`);
          return;
        }
        if (existingIds.length >= 1 && !skipSlotConfirm) {
          setConfirmDialog({
            title: `Share Rack ${plannedSlotCheck}?`,
            description: `Rack ${plannedSlotCheck} already holds ${existingIds.length} bag${existingIds.length === 1 ? '' : 's'} (${existingIds.slice(0, 3).join(', ')}). Share this slot (${existingIds.length + 1}/3)?`,
            confirmLabel: `Share Slot (${existingIds.length + 1}/3)`,
            tone: 'warn',
            onConfirm: () => handleSave(null, { skipSlotConfirm: true }),
          });
          return;
        }
      }
    }
    setSaving(true);
    try {
      const actorEmail = user?.email || auth.currentUser?.email || 'manager';
      const actorName = String(user?.displayName || auth.currentUser?.displayName || actorEmail || 'Manager').trim();
      const reason = form.reason.trim() || 'Manual dark store override';
      const batch = writeBatch(db);
      let bagSummary = '';
      let nextOrderId = form.current_order_id.trim();
      let bagPatch = null;

      const orderChanges = {};
      const rawOrderInputPreview = form.current_order_id.trim();
      const previewStatus = rawOrderInputPreview && form.status === 'unassigned' ? 'at_store' : (form.status || 'unassigned');
      const previewStage =
        previewStatus === 'unassigned'
          ? null
          : form.bag_stage || (rawOrderInputPreview && form.status === 'unassigned' ? 'at_store_intake' : null);
      const bagStageChanged = Boolean(activeBag && previewStage !== (activeBag.bag_stage || null));
      const nextBagIsReady = previewStage === 'ready_for_dispatch' || previewStage === 'rescheduled_return';
      const previewMatchesOrder = Boolean(
        orderDoc?.id &&
          (activeBag?.current_order_id === orderDoc.id || savedOrderId === orderDoc.id || displayOrderId === orderDoc.id),
      );
      if (orderDoc && orderDoc.id) {
        // Strict Full Delivery ONLY: never mark partialDeliveryReady true, and only mark order
        // ready for delivery when ALL active linked bags are ready.
        const resolvedForOrder = resolveOrderLinkedBags(orderDoc.id, orderDoc, bags)
          .filter((lb) => (lb?.bagObj ? !lb.bagObj.retired_legacy_bag && bagIsInCirculation(lb.bagObj) : true));
        const activeOrderBagList = [...resolvedForOrder];
        if (
          activeBag?.id &&
          previewStatus !== 'unassigned' &&
          previewMatchesOrder &&
          !activeOrderBagList.some((lb) => lb.id === activeBag.id)
        ) {
          activeOrderBagList.push({ id: activeBag.id, bagObj: activeBag });
        }
        const effectiveBagList = activeOrderBagList.filter((lb) => {
          if (activeBag?.id && lb.id === activeBag.id && previewStatus === 'unassigned') return false;
          return true;
        });
        const allActiveBagsReady =
          effectiveBagList.length > 0 &&
          effectiveBagList.every((lb) => {
            if (activeBag?.id && lb.id === activeBag.id) {
              return nextBagIsReady || previewStage === 'out_for_delivery';
            }
            if (lb.bagObj) return isBagReadyForDelivery(lb.bagObj);
            return Array.isArray(orderDoc.readyBagIds) && orderDoc.readyBagIds.includes(lb.id);
          });

        if (form.orderStatus && form.orderStatus !== orderDoc.status) {
          if (String(form.orderStatus).toLowerCase().includes('cancel')) {
            const cCheck = canCancelOrDeleteOrder(orderDoc);
            if (!cCheck.allowed) {
              throw new Error(cCheck.reason);
            }
            throw new Error('Cancel orders from Order Details or Orders list so a cancellation reason and full cleanup are recorded.');
          }
          orderChanges.status = form.orderStatus;
        } else if (bagStageChanged && previewStatus !== 'unassigned' && previewMatchesOrder) {
          const curOrderSt = effectiveOrderStatus(orderDoc);
          const isTerminal = isTerminalOrderStatus(curOrderSt);
          if (!isTerminal) {
            if (nextBagIsReady && allActiveBagsReady && curOrderSt !== 'ready for delivery') {
              orderChanges.status = 'ready for delivery';
              orderChanges.zoneStatus = 'ready for delivery';
              orderChanges.readyForDeliveryAt = serverTimestamp();
            } else if ((!nextBagIsReady || !allActiveBagsReady) && previewStage && previewStage !== 'out_for_delivery' && curOrderSt === 'ready for delivery') {
              orderChanges.status = 'reached laundry facility';
              orderChanges.zoneStatus = 'reached laundry facility';
            }
          }
        }
        const nextReadyCount = effectiveBagList.filter((lb) => {
          if (activeBag?.id && lb.id === activeBag.id) {
            return nextBagIsReady || previewStage === 'out_for_delivery';
          }
          if (lb.bagObj) return isBagReadyForDelivery(lb.bagObj);
          return Array.isArray(orderDoc.readyBagIds) && orderDoc.readyBagIds.includes(lb.id);
        }).length;
        const nextPartialReady = !allActiveBagsReady && nextReadyCount > 0;
        if (bagStageChanged || orderChanges.status || orderChanges.zoneStatus) {
          orderChanges.partialDeliveryReady = nextPartialReady;
        }
        if ((form.orderZoneStatus || '') !== (orderDoc.zoneStatus || '') && !orderChanges.zoneStatus) {
          orderChanges.zoneStatus = form.orderZoneStatus || null;
        }
        if (form.orderNote.trim() !== String(orderDoc.dark_store_note || '').trim()) {
          orderChanges.dark_store_note = form.orderNote.trim();
        }
        if (bagStageChanged && activeBag?.id && previewStage !== 'out_for_delivery') {
          const prevReady = Array.isArray(orderDoc.readyBagIds) ? orderDoc.readyBagIds : [];
          const prevDel = Array.isArray(orderDoc.deliveryJuteBagIds) ? orderDoc.deliveryJuteBagIds : [];
          const nextReady = nextBagIsReady
            ? Array.from(new Set([...prevReady, activeBag.id]))
            : prevReady.filter((x) => x !== activeBag.id);
          const nextDel = allActiveBagsReady && nextBagIsReady
            ? Array.from(new Set([...prevDel, activeBag.id]))
            : allActiveBagsReady
              ? prevDel.filter((x) => x !== activeBag.id)
              : nextReady;
          const sameArray = (a, b) => a.length === b.length && a.every((v, idx) => v === b[idx]);
          if (!sameArray(prevReady, nextReady)) orderChanges.readyBagIds = nextReady;
          if (!sameArray(prevDel, nextDel)) orderChanges.deliveryJuteBagIds = nextDel;
        }
      }

      const loadOrderDoc = async (oid, hintCol) => {
        if (!oid) return null;
        if (orderDoc?.id === oid) return { col: orderCollection || 'cartdetails', data: orderDoc };
        for (const colName of Array.from(new Set([hintCol || 'cartdetails', 'cartdetails', 'hostels_orders'].filter(Boolean)))) {
          const snap = await getDoc(doc(db, colName, oid));
          if (snap.exists()) return { col: colName, data: { id: snap.id, ...snap.data() } };
        }
        return null;
      };

      let appliedOrderChangesToTarget = false;
      let appliedOrderChangesToPrev = false;
      let targetOrderLoaded = null;

      if (activeBag) {
        const prevSlotId = String(activeBag.slot_id || '').trim();
        const nextSlotId = String(form.slot_id || '').trim();
        const prevOrderId = String(activeBag.current_order_id || '').trim();
        const rawOrderInput = form.current_order_id.trim();

        const effectiveStatusInput = rawOrderInput && form.status === 'unassigned' ? 'at_store' : (form.status || 'unassigned');
        const effectiveStageInput =
          effectiveStatusInput === 'unassigned'
            ? null
            : form.bag_stage || (rawOrderInput && form.status === 'unassigned' ? 'at_store_intake' : null);
        const isCrateSlot = nextSlotId === 'CR1' || nextSlotId === 'CR2';

        targetOrderLoaded =
          effectiveStatusInput !== 'unassigned' && rawOrderInput
            ? await fetchFreshOrderDoc(rawOrderInput, activeBag.current_collection)
            : null;
        nextOrderId =
          effectiveStatusInput === 'unassigned'
            ? ''
            : targetOrderLoaded?.data?.id || rawOrderInput.replace(/^#/, '');

        const isSwitchingOrder = Boolean(nextOrderId && nextOrderId !== prevOrderId);
        const derivedOnSave =
          effectiveStatusInput !== 'unassigned' && targetOrderLoaded?.data && isSwitchingOrder && !stageTouchedRef.current
            ? deriveBagStageAndStatusFromOrder(targetOrderLoaded.data)
            : null;
        const effectiveStatus = derivedOnSave ? derivedOnSave.bagStatus : effectiveStatusInput;
        const effectiveStage = derivedOnSave ? derivedOnSave.bagStage : effectiveStageInput;
        const finalSlotId = effectiveStatus === 'unassigned' ? (isCrateSlot ? nextSlotId : '') : nextSlotId;

        const prevOrderLoaded =
          prevOrderId && (prevOrderId !== nextOrderId || effectiveStatus === 'unassigned')
            ? await fetchFreshOrderDoc(prevOrderId, activeBag.current_collection)
            : null;

        const rawCnt = String(form.cloth_count ?? '').trim();
        const parsedCnt = rawCnt !== '' && Number.isFinite(Number(rawCnt)) && Number(rawCnt) >= 0 ? Math.round(Number(rawCnt)) : null;
        const rawWt = String(form.weight_kg ?? '').trim();
        const parsedWt = rawWt !== '' && Number.isFinite(Number(rawWt)) && Number(rawWt) >= 0 ? Math.round(Number(rawWt) * 10) / 10 : null;

        const targetSynced =
          effectiveStatus !== 'unassigned' && targetOrderLoaded?.data
            ? buildBagSyncFieldsFromOrder(
                targetOrderLoaded.data,
                targetOrderLoaded.verDoc || (targetOrderLoaded.data.id === orderDoc?.id ? verDoc : null) || null,
                {
                  bag: isSwitchingOrder ? null : activeBag,
                  bagId: activeBag.id,
                  collectionName: targetOrderLoaded.col || activeBag.current_collection || 'cartdetails',
                  preferredService: laneTouchedRef.current
                    ? canonicalServiceDisplay(form.service_lane)
                    : isSwitchingOrder
                      ? form.current_service.trim() || ''
                      : form.current_service.trim() || activeBag.current_service || '',
                  preferredLane: laneTouchedRef.current || !isSwitchingOrder ? form.service_lane || '' : '',
                  explicitClothCount: parsedCnt,
                },
              )
            : {};

        const resolvedCustomerName = nextOrderId
          ? (form.current_customer_name.trim() ||
              targetSynced.current_customer_name ||
              targetOrderLoaded?.data?.userName ||
              targetOrderLoaded?.data?.customerName ||
              null)
          : null;

        const resolvedServiceLane =
          effectiveStatus === 'unassigned'
            ? null
            : isSwitchingOrder && !laneTouchedRef.current
              ? targetSynced.service_lane || form.service_lane || null
              : form.service_lane || targetSynced.service_lane || null;
        const laneExplicitlyChanged =
          laneTouchedRef.current &&
          Boolean(resolvedServiceLane && resolvedServiceLane !== (activeBag.service_lane || ''));
        const currentServiceTrimmed = form.current_service.trim();
        let resolvedCurrentService = nextOrderId
          ? (laneExplicitlyChanged
              ? canonicalServiceDisplay(resolvedServiceLane)
              : isSwitchingOrder && !laneTouchedRef.current
                ? targetSynced.current_service || currentServiceTrimmed || canonicalServiceDisplay(resolvedServiceLane) || null
                : currentServiceTrimmed || targetSynced.current_service || activeBag.current_service || null)
          : null;
        if (
          resolvedCurrentService &&
          (resolvedServiceLane === 'wash_fold' || resolvedServiceLane === 'wash_iron') &&
          inferLaneFromSvc(resolvedCurrentService) !== resolvedServiceLane
        ) {
          resolvedCurrentService = canonicalServiceDisplay(resolvedServiceLane);
        }
        const bagBreakdown = targetSynced.service_breakdown || activeBag.service_breakdown || null;
        const bagBase = {
          ...targetSynced,
          ...(bagBreakdown ? { service_breakdown: bagBreakdown } : {}),
          status: effectiveStatus,
          bag_stage: effectiveStage,
          service_lane: resolvedServiceLane,
          slot_id: finalSlotId || null,
          ...((effectiveStatus === 'unassigned' && (finalSlotId === 'CR1' || finalSlotId === 'CR2')) || effectiveStatus !== 'unassigned'
            ? { awaiting_crate_return: false }
            : { awaiting_crate_return: true }),
          ...(effectiveStatus === 'unassigned'
            ? {
                cloth_count: null,
                cloth_count_verified: null,
                verified_cloth_count: null,
                weight_kg: null,
                order_total_pieces: null,
                order_total_kg: null,
                service_breakdown: null,
                order_global_number: null,
                order_number: null,
                globalOrderNumber: null,
                current_customer_phone: null,
                area_zone: null,
                area_lat: null,
                area_lng: null,
                lane_overridden_by_manager: false,
                order_items_summary: '',
                split_note: '',
                bag_notes: [],
                latest_bag_note: null,
                latest_bag_note_at: null,
                latest_bag_note_by: null,
                delivery_rack_override: false,
                delivery_rack_override_rack: null,
                delivery_rack_override_reason: null,
              }
            : {
                ...(parsedCnt !== null
                  ? { cloth_count: parsedCnt, cloth_count_verified: parsedCnt, verified_cloth_count: parsedCnt }
                  : {}),
                ...(parsedWt !== null ? { weight_kg: parsedWt } : {}),
                ...(laneExplicitlyChanged ? { lane_overridden_by_manager: true } : {}),
              }),
          current_order_id: nextOrderId || null,
          current_collection: targetOrderLoaded?.col || (nextOrderId ? activeBag.current_collection || 'cartdetails' : null),
          current_customer_name: resolvedCustomerName || targetSynced.current_customer_name || null,
          current_service: resolvedCurrentService,
          priority_pinned: effectiveStatus === 'unassigned' ? false : Boolean(form.priority_pinned),
          priority_pin_note: effectiveStatus === 'unassigned' ? null : (form.priority_pinned ? form.priority_pin_note.trim() : ''),
          ...(effectiveStatus === 'unassigned'
            ? {
                conflict_flag: false,
                conflict_status: null,
                conflict_reason: null,
                conflict_slot_id: null,
                conflict_order_id: null,
                conflict_order_number: null,
                conflict_customer_name: null,
                conflict_previous_order_id: null,
                conflict_detected_at: null,
                assigned_worker_id: null,
                assigned_worker_name: null,
                assigned_worker_role: null,
                assigned_worker_at: null,
              }
            : {
                assigned_worker_id: form.assigned_worker_id || null,
                assigned_worker_name: form.assigned_worker_name || null,
                assigned_worker_role: form.assigned_worker_role || null,
                ...(form.assigned_worker_id !== (activeBag.assigned_worker_id || '')
                  ? { assigned_worker_at: form.assigned_worker_id ? serverTimestamp() : null }
                  : {}),
              }),
        };

        bagPatch = {
          ...bagBase,
          ...(effectiveStatus !== 'unassigned' && !activeBag.assigned_at ? { assigned_at: serverTimestamp() } : {}),
          updated_at: serverTimestamp(),
          manual_override_at: serverTimestamp(),
          manual_override_by: actorEmail,
        };
        batch.set(doc(db, 'jute_bags', activeBag.id), bagPatch, { merge: true });

        const normPrevSlot = String(prevSlotId || '').trim().toUpperCase();
        const normFinalSlot = String(finalSlotId || '').trim().toUpperCase();
        const [freshOldSlotSnap, freshNewSlotSnap] = await Promise.all([
          normPrevSlot && normPrevSlot !== normFinalSlot ? getDoc(doc(db, 'dark_store_slots', normPrevSlot)).catch(() => null) : Promise.resolve(null),
          normFinalSlot && normFinalSlot !== normPrevSlot ? getDoc(doc(db, 'dark_store_slots', normFinalSlot)).catch(() => null) : Promise.resolve(null),
        ]);
        if (normPrevSlot && normPrevSlot !== normFinalSlot && freshOldSlotSnap?.exists()) {
          const oldIds = Array.isArray(freshOldSlotSnap.data()?.bagIds) ? freshOldSlotSnap.data().bagIds : [];
          const nextOldIds = oldIds.filter((id) => id !== activeBag.id);
          batch.set(doc(db, 'dark_store_slots', normPrevSlot), { slotId: normPrevSlot, bagIds: nextOldIds, usedUnits: nextOldIds.length, updatedAt: serverTimestamp() }, { merge: true });
        }
        if (normFinalSlot && normFinalSlot !== normPrevSlot) {
          const isCrate = normFinalSlot === 'CR1' || normFinalSlot === 'CR2';
          const curNewIds = freshNewSlotSnap?.exists() && Array.isArray(freshNewSlotSnap.data()?.bagIds) ? freshNewSlotSnap.data().bagIds : [];
          if (!isCrate && !curNewIds.includes(activeBag.id) && curNewIds.length >= 3) {
            setError(`Rack ${normFinalSlot} is already full (3/3 max). Pick another slot.`);
            setSaving(false);
            return;
          }
          const nextNewIds = Array.from(new Set([...curNewIds, activeBag.id]));
          batch.set(
            doc(db, 'dark_store_slots', normFinalSlot),
            {
              slotId: normFinalSlot,
              ...(isCrate ? { rackCode: normFinalSlot, shelf: '1', section: 1, kind: 'crate', purpose: 'unassigned_crate', capacity: 25 } : {}),
              bagIds: nextNewIds,
              usedUnits: nextNewIds.length,
              updatedAt: serverTimestamp(),
            },
            { merge: true },
          );
        }

        const aliasSet = new Set(
          [activeBag.id, activeBag.short_code, activeBag.pending_short_code]
            .filter(Boolean)
            .map((x) => String(x).trim().toUpperCase()),
        );

        const touchedOrderKeys = new Set();
        if (prevOrderLoaded?.data?.id) {
          const pd = prevOrderLoaded.data;
          const { patch: stripPatch } = stripBagAliasesFromOrderDoc(pd, Array.from(aliasSet));
          const prevPatch = {
            ...stripPatch,
            updatedAt: serverTimestamp(),
            ...(pd.id === orderDoc?.id ? orderChanges : {}),
          };
          if (pd.id === orderDoc?.id) appliedOrderChangesToPrev = true;
          batch.set(doc(db, prevOrderLoaded.col, pd.id), prevPatch, { merge: true });
          touchedOrderKeys.add(`${prevOrderLoaded.col}::${pd.id}`);
        }
        // Sweep orphan order refs when saving as unassigned with no known linked order (trimmed query cost)
        if (effectiveStatus === 'unassigned') {
          const rawAliasArr = Array.from(aliasSet);
          const sweepAliases = Array.from(new Set([activeBag.id, activeBag.short_code].filter(Boolean))).slice(0, 2);
          for (const colName of ['cartdetails', 'hostels_orders']) {
            for (const a of sweepAliases) {
              const qs = await getDocs(query(collection(db, colName), where('juteBagIds', 'array-contains', a), limit(10))).catch(() => null);
              if (qs) {
                qs.docs.forEach((d) => {
                  const key = `${colName}::${d.id}`;
                  if (touchedOrderKeys.has(key)) return;
                  const { changed, patch: oPatch } = stripBagAliasesFromOrderDoc(d.data() || {}, rawAliasArr);
                  if (!changed) return;
                  touchedOrderKeys.add(key);
                  batch.set(doc(db, colName, d.id), { ...oPatch, updatedAt: serverTimestamp() }, { merge: true });
                });
              }
            }
            if (!prevOrderLoaded?.data?.id) {
              const recentSnap = await getDocs(query(collection(db, colName), orderBy('updatedAt', 'desc'), limit(40))).catch(() => null);
              if (recentSnap) {
                recentSnap.docs.forEach((d) => {
                  const key = `${colName}::${d.id}`;
                  if (touchedOrderKeys.has(key)) return;
                  const { changed, patch: oPatch } = stripBagAliasesFromOrderDoc(d.data() || {}, rawAliasArr);
                  if (!changed) return;
                  touchedOrderKeys.add(key);
                  batch.set(doc(db, colName, d.id), { ...oPatch, updatedAt: serverTimestamp() }, { merge: true });
                });
              }
            }
          }
        }

        if (targetOrderLoaded?.data?.id && nextOrderId && effectiveStatus !== 'unassigned') {
          const td = targetOrderLoaded.data;
          const existingBags = upsertOrderBagEntry(td.bags, {
            bagId: activeBag.id,
            service: bagPatch.current_service || 'Wash & Fold',
            lane: bagPatch.service_lane || 'wash_fold',
          });
          const nextJuteIds = Array.from(
            new Set([...(Array.isArray(td.juteBagIds) ? td.juteBagIds : []), activeBag.id]),
          );
          const washOverride =
            laneExplicitlyChanged && (resolvedServiceLane === 'wash_fold' || resolvedServiceLane === 'wash_iron');
          const nextWashLabel = canonicalServiceDisplay(resolvedServiceLane);
          let nextAccepted;
          if (washOverride && Array.isArray(td.riderAcceptedCategories) && td.riderAcceptedCategories.length > 0) {
            const seenCats = new Set();
            nextAccepted = [];
            td.riderAcceptedCategories.forEach((c) => {
              const rawC = String(c || '').trim();
              if (rawC && !seenCats.has(rawC.toLowerCase())) {
                seenCats.add(rawC.toLowerCase());
                nextAccepted.push(rawC);
              }
            });
            if (nextWashLabel && !seenCats.has(nextWashLabel.toLowerCase())) {
              nextAccepted.push(nextWashLabel);
            }
          }
          const targetPatch = {
            bags: existingBags,
            juteBagIds: nextJuteIds,
            bagFlow: 'per-order-v2',
            ...(nextAccepted ? { riderAcceptedCategories: nextAccepted } : {}),
            updatedAt: serverTimestamp(),
            ...(td.id === orderDoc?.id ? orderChanges : {}),
          };
          if (td.id === orderDoc?.id) appliedOrderChangesToTarget = true;
          batch.set(doc(db, targetOrderLoaded.col, td.id), targetPatch, { merge: true });
        }

        bagSummary = `Bag ${bagDisplayCode(activeBag)} (stage=${bagPatch.bag_stage || 'none'}, slot=${bagPatch.slot_id || 'none'})`;
      }

      if (orderDoc && orderDoc.id && Object.keys(orderChanges).length > 0 && !appliedOrderChangesToTarget && !appliedOrderChangesToPrev) {
        orderChanges.updatedAt = serverTimestamp();
        batch.set(doc(db, orderCollection || 'cartdetails', orderDoc.id), orderChanges, { merge: true });
      }

      await batch.commit();

      if (activeBag) {
        onBagsPatched?.([
          {
            id: activeBag.id,
            patch: {
              ...bagPatch,
              updated_at: new Date().toISOString(),
              ...(bagPatch.assigned_worker_at ? { assigned_worker_at: new Date().toISOString() } : {}),
              ...(bagPatch.assigned_at && !activeBag.assigned_at ? { assigned_at: new Date().toISOString() } : {}),
            },
          },
        ]);
      }

      if (activeBag || orderDoc) {
        await addDoc(collection(db, 'bag_assignment_history'), {
          action: 'manual_override',
          event: 'manual_override',
          bag_id: activeBag?.id || null,
          bag_code: activeBag ? bagDisplayCode(activeBag) : null,
          order_id: nextOrderId || displayOrderId || null,
          ...(targetOrderLoaded?.data?.globalOrderNumber || orderDoc?.globalOrderNumber || activeBag?.order_global_number ? { order_number: String(targetOrderLoaded?.data?.globalOrderNumber || orderDoc?.globalOrderNumber || activeBag?.order_global_number) } : {}),
          ...(targetOrderLoaded?.data?.userName || targetOrderLoaded?.data?.customerName || orderDoc?.userName || orderDoc?.customerName || activeBag?.current_customer_name ? { customer_name: String(targetOrderLoaded?.data?.userName || targetOrderLoaded?.data?.customerName || orderDoc?.userName || orderDoc?.customerName || activeBag?.current_customer_name) } : {}),
          from_stage: activeBag?.bag_stage || null,
          to_stage: bagPatch ? bagPatch.bag_stage : null,
          previous_slot_id: activeBag?.slot_id || null,
          slot_id: bagPatch ? bagPatch.slot_id : null,
          before: {
            status: activeBag?.status || null,
            bag_stage: activeBag?.bag_stage || null,
            service_lane: activeBag?.service_lane || null,
            slot_id: activeBag?.slot_id || null,
            current_order_id: activeBag?.current_order_id || null,
            assigned_worker_id: activeBag?.assigned_worker_id || null,
            assigned_worker_name: activeBag?.assigned_worker_name || null,
            order_status: orderDoc?.status || null,
            zone_status: orderDoc?.zoneStatus || null,
          },
          after: {
            status: bagPatch ? bagPatch.status : null,
            bag_stage: bagPatch ? bagPatch.bag_stage : null,
            service_lane: bagPatch ? bagPatch.service_lane : null,
            slot_id: bagPatch ? bagPatch.slot_id : null,
            current_order_id: bagPatch ? bagPatch.current_order_id : null,
            assigned_worker_id: bagPatch ? bagPatch.assigned_worker_id : null,
            assigned_worker_name: bagPatch ? bagPatch.assigned_worker_name : null,
            order_status: orderChanges.status ?? orderDoc?.status ?? null,
            zone_status: orderChanges.zoneStatus ?? orderDoc?.zoneStatus ?? null,
          },
          reason,
          by: actorEmail,
          actor_id: actorEmail,
          actor_name: actorName,
          portal: 'manager',
          at: serverTimestamp(),
          timestamp: serverTimestamp(),
        }).catch(() => {});

        logManagerActivity(db, auth, {
          action: 'dark_store_manual_override',
          details: `Manager manual override${bagSummary ? ` · ${bagSummary}` : ''}${displayOrderId ? ` · Order ${displayOrderId}` : ''}${orderChanges.status ? ` · Status -> ${orderChanges.status}` : ''} · Reason: ${reason}`,
          metadata: { orderId: displayOrderId || '', reason },
        });
      }

      onSaved?.(`Saved manual override${activeBag ? ` for ${bagDisplayCode(activeBag)}` : ''}`);
      onClose?.();
    } catch (err) {
      setError(err?.message || 'Could not save override.');
    } finally {
      setSaving(false);
    }
  };

  if ((!bag && !order) || typeof document === 'undefined') return null;

  return createPortal(
    <>
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Manage Bag & Order"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9750,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onMouseDown={(e) => {
        startedOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const ok = startedOnBackdropRef.current && e.target === e.currentTarget;
        startedOnBackdropRef.current = false;
        if (ok && !saving) onClose?.();
      }}
    >
      <form
        className="ck-bento"
        onSubmit={handleSave}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target?.tagName === 'INPUT') {
            e.preventDefault();
          }
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 660,
          maxHeight: '92vh',
          overflowY: 'auto',
          background: 'var(--ck-surface)',
          border: '1px solid var(--ck-border-strong)',
          borderRadius: 18,
          padding: 20,
          boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, borderBottom: '1px solid var(--ck-border)', paddingBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 36, height: 36, borderRadius: 10, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', color: 'var(--ck-accent-2)', display: 'grid', placeItems: 'center' }}>
              <Package size={18} />
            </span>
            <div>
              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--ck-text)' }}>
                {activeBag ? `Override Bag ${bagDisplayCode(activeBag)}` : `Override Order${orderDoc?.globalOrderNumber ? ` #${orderDoc.globalOrderNumber}` : ''}`}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                {activeBag ? `Bag ID: ${activeBag.id}` : 'No bag linked yet'}
                {orderDoc?.globalOrderNumber ? ` · Order #${orderDoc.globalOrderNumber}` : ''}{displayOrderId && !savedOrderId && !order ? ' (Save below to link)' : ''}
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="ck-btn-ghost" style={{ borderRadius: 8, padding: 6 }} aria-label="Close">
            <X size={17} />
          </button>
        </div>

        {/cancel/i.test(String(form.orderStatus || orderDoc?.status || orderDoc?.zoneStatus || '')) || orderDoc?.deleted === true ? (
          <div style={{ background: 'var(--ck-danger-solid)', color: '#fafafa', borderRadius: 12, padding: '14px 16px', border: '1.5px solid var(--ck-danger-border)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <AlertTriangle size={24} />
            <div style={{ flex: '1 1 240px' }}>
              <div style={{ fontSize: 15, fontWeight: 900, letterSpacing: '0.02em' }}>
                STOP · CANCELLED ORDER — DO NOT PROCESS
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.92, marginTop: 2 }}>
                Do not wash, dry, iron, or pack this bag. Release or segregate it immediately.
              </div>
            </div>
          </div>
        ) : null}

        {activeBag?.conflict_flag && (
          <div style={{ border: '1px solid var(--ck-violet-border)', background: 'var(--ck-violet-soft)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-violet)' }}>
                  <AlertTriangle size={15} /> Conflicted Bag Detected
                </div>
                <div style={{ marginTop: 4, fontSize: 12, fontWeight: 600, color: 'var(--ck-text)' }}>
                  {activeBag.conflict_order_number || activeBag.conflict_order_id || activeBag.current_order_id
                    ? `Prev Order #${activeBag.conflict_order_number || activeBag.conflict_order_id || activeBag.current_order_id}`
                    : 'Unlinked conflict'}
                  {activeBag.conflict_customer_name ? ` · ${activeBag.conflict_customer_name}` : ''}
                  {activeBag.conflict_slot_id ? ` · Slot ${activeBag.conflict_slot_id}` : ''}
                </div>
                {activeBag.conflict_reason && (
                  <div style={{ marginTop: 2, fontSize: 11.5, fontWeight: 600, color: 'var(--ck-violet)' }}>
                    Reason: {activeBag.conflict_reason}
                  </div>
                )}
              </div>
              <span style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-violet-border)', color: 'var(--ck-violet)', borderRadius: 999, padding: '2px 10px', fontSize: 10, fontWeight: 700, textTransform: 'uppercase' }}>
                Conflict
              </span>
            </div>
            {canEdit && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {onClearBagConflict && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onClearBagConflict(activeBag)}
                    className="ck-btn-secondary"
                    style={{ borderColor: 'var(--ck-violet-border)', color: 'var(--ck-violet)', fontSize: 11.5, padding: '6px 10px' }}
                  >
                    Clear Conflict
                  </button>
                )}
                {onMarkOrderDelivered && (activeBag.current_order_id || activeBag.conflict_order_id) && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onMarkOrderDelivered(activeBag)}
                    className="ck-btn-primary"
                    style={{ fontSize: 11.5, padding: '6px 10px' }}
                  >
                    Mark Prev Order Delivered
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => { setError(''); setScanOpFeedback(null); setBagOpMode('move_order'); }}
                  className="ck-btn-secondary"
                  style={{ borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', fontSize: 11.5, padding: '6px 10px' }}
                >
                  Reassign to Another Order (Auto-Delivered)
                </button>
              </div>
            )}
          </div>
        )}

        {activeBag && form.status === 'unassigned' && activeBag?.awaiting_crate_return && (
          <div style={{ border: '1.5px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', borderRadius: 12, padding: 12, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ck-warn)' }}>
            <div>
              <div style={{ fontWeight: 800 }}>Unassigned (Order Marked Delivered)</div>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                {activeBag.last_delivered_order_number ? `Order #${activeBag.last_delivered_order_number} marked delivered. ` : ''}
                Put this bag in Crate 1 (CR1) or Crate 2 (CR2).
              </div>
            </div>
            {canEdit && (
              <div style={{ display: 'flex', gap: 6 }}>
                {['CR1', 'CR2'].map((cid) => (
                  <button
                    key={cid}
                    type="button"
                    disabled={saving}
                    onClick={() => handlePlaceInCrate(cid)}
                    className={form.slot_id === cid ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ fontFamily: 'monospace', fontWeight: 800, padding: '5px 10px', fontSize: 11 }}
                  >
                    {cid === 'CR1' ? 'Crate 1 (CR1)' : 'Crate 2 (CR2)'}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {!canEdit && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-warn-border)', background: 'var(--ck-warn-soft)', fontSize: 12, fontWeight: 600, color: 'var(--ck-warn)' }}>
            <Lock size={14} style={{ flexShrink: 0 }} />
            <span>Read-only preview. Enable &ldquo;Manual Edit Dark Store Orders/Bags&rdquo; on this staff account to edit stages, racks, or order status.</span>
          </div>
        )}

        {/* Pick / link bag when opened from an unbagged order */}
        {order && bags.length > 0 && (
          <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 12 }}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', textTransform: 'uppercase', marginBottom: 4 }}>
              Linked Jute Bag
            </label>
            <select
              disabled={!canEdit || saving}
              className="ck-input"
              style={{ fontWeight: 700, fontFamily: 'monospace' }}
              value={selectedBagId}
              onChange={(e) => setSelectedBagId(e.target.value)}
            >
              <option value="">No bag selected</option>
              {linkableBags.map((b) => (
                <option key={b.id} value={b.id}>
                  {bagDisplayCode(b)}{b.slot_id ? ` @ ${b.slot_id}` : ''} ({bagIsInCirculation(b) ? 'Assigned to order' : 'Free'})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Bag fields */}
        {activeBag && (
          <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Edit3 size={13} /> Bag Stage, Lane &amp; Rack Placement
              </span>
              {canEdit && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {!savedOrderId && onCreateOrderForBag && (
                    <button
                      type="button"
                      onClick={() => onCreateOrderForBag(activeBag)}
                      className="ck-btn-primary"
                      style={{ padding: '5px 10px', fontSize: 11 }}
                    >
                      <Plus size={11} /> Create &amp; Link Order
                    </button>
                  )}
                  {savedOrderId && (
                    <>
                      <button
                        type="button"
                        onClick={() => { setError(''); setScanOpFeedback(null); setSplitSuccessInfo(null); setBagOpMode(bagOpMode === 'swap' ? '' : 'swap'); }}
                        className={bagOpMode === 'swap' ? 'ck-btn-primary' : 'ck-btn-secondary'}
                        style={{ padding: '5px 9px', fontSize: 11 }}
                      >
                        <ArrowRightLeft size={11} /> Swap Bag
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setScanOpFeedback(null);
                          setSplitSuccessInfo(null);
                          setSplitNote(`Split load · Bag ${Math.max(2, linkedBags.length + 1)}`);
                          setBagOpMode(bagOpMode === 'split' ? '' : 'split');
                        }}
                        className={bagOpMode === 'split' ? 'ck-btn-primary' : 'ck-btn-secondary'}
                        style={{ padding: '5px 9px', fontSize: 11, ...(bagOpMode !== 'split' ? { borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)' } : {}) }}
                      >
                        <Plus size={11} /> Add Bag (Split)
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => { setError(''); setScanOpFeedback(null); setBagOpMode(bagOpMode === 'move_order' ? '' : 'move_order'); }}
                    className={bagOpMode === 'move_order' ? 'ck-btn-primary' : 'ck-btn-secondary'}
                    style={{ padding: '5px 9px', fontSize: 11 }}
                  >
                    <Layers size={11} /> {savedOrderId ? 'Move Order' : 'Assign to Order'}
                  </button>
                  {savedOrderId && onMarkOrderDelivered && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onMarkOrderDelivered(activeBag)}
                      className="ck-btn-primary"
                      style={{ padding: '5px 10px', fontSize: 11 }}
                    >
                      <CheckCircle2 size={11} /> Mark Order as Delivered
                    </button>
                  )}
                  {!activeBag?.conflict_flag && onMarkBagConflict && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onMarkBagConflict(activeBag)}
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-violet-border)', background: 'var(--ck-violet-soft)', color: 'var(--ck-violet)', padding: '5px 9px', fontSize: 11 }}
                    >
                      <AlertTriangle size={11} /> Mark as Conflict
                    </button>
                  )}
                  {(bagIsInCirculation(activeBag) || savedOrderId) && (
                    <button
                      type="button"
                      onClick={handleQuickFreeBag}
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', padding: '5px 9px', fontSize: 11 }}
                    >
                      <RefreshCw size={11} /> Unassign &amp; Free Bag
                    </button>
                  )}
                  {canDeleteBag && onRequestDeleteBag && !bagIsInCirculation(activeBag) && (
                    <button
                      type="button"
                      onClick={() => onRequestDeleteBag(activeBag)}
                      className="ck-btn-secondary"
                      style={{ borderColor: 'var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', padding: '5px 9px', fontSize: 11 }}
                    >
                      <Trash2 size={11} /> Delete Bag
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Inline Swap / Split / Move Order drawer */}
            {canEdit && bagOpMode && (
              <div style={{ border: '1px solid var(--ck-accent-border)', background: 'var(--ck-surface)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 11, boxShadow: 'var(--ck-shadow-sm)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderBottom: '1px solid var(--ck-border)', paddingBottom: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 11.5, textTransform: 'uppercase', color: 'var(--ck-accent-2)' }}>
                      {bagOpMode === 'swap'
                        ? `Swap ${bagDisplayCode(activeBag)} With a Free Bag`
                        : bagOpMode === 'split'
                          ? `Add Extra Bag to Order #${orderDoc?.globalOrderNumber || savedOrderId}`
                          : savedOrderId
                            ? `Move Bag ${bagDisplayCode(activeBag)} to Another Order`
                            : `Assign Bag ${bagDisplayCode(activeBag)} to an Order`}
                    </strong>
                    {(bagOpMode === 'swap' || bagOpMode === 'split') && (
                      <span className="ck-pill ck-pill-xs ck-pill-blue">
                        {allFreeBags.length} Free Ready
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => { setBagOpMode(''); setScanOpFeedback(null); setSplitSuccessInfo(null); }}
                    className="ck-btn-ghost"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                  >
                    Done
                  </button>
                </div>

                {(bagOpMode === 'swap' || bagOpMode === 'split') && (
                  <>
                    {bagOpMode === 'split' && linkedBags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: '7px 10px' }}>
                        <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>
                          Already on Order ({linkedBags.length}):
                        </span>
                        {linkedBags.map((lb) => {
                          const isCur = lb.id === activeBag.id;
                          return (
                            <button
                              key={lb.id}
                              type="button"
                              disabled={isCur || !lb.bagObj}
                              onClick={() => setSelectedBagId(lb.id)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                borderRadius: 7,
                                border: `1px solid ${isCur ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                background: isCur ? 'var(--ck-accent)' : 'var(--ck-surface)',
                                color: isCur ? '#fafafa' : 'var(--ck-text)',
                                padding: '2px 8px',
                                fontFamily: 'monospace',
                                fontSize: 10.5,
                                fontWeight: 800,
                                cursor: isCur || !lb.bagObj ? 'default' : 'pointer',
                              }}
                            >
                              {lb.displayCode}
                              {lb.clothCount != null && <span style={{ opacity: 0.78, fontSize: 9.5 }}>· {lb.clothCount}pcs</span>}
                              {lb.slot_id && <span style={{ opacity: 0.78, fontSize: 9.5 }}>@{lb.slot_id}</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {splitSuccessInfo && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 10, padding: '8px 10px', fontSize: 12, color: 'var(--ck-accent-2)' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                          <CheckCircle2 size={14} />
                          Attached <strong style={{ fontFamily: 'monospace' }}>{splitSuccessInfo.code}</strong> to Order {splitSuccessInfo.orderLabel}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedBagId(splitSuccessInfo.id)}
                          className="ck-btn-primary"
                          style={{ padding: '3px 9px', fontSize: 10.5 }}
                        >
                          Inspect {splitSuccessInfo.code}
                        </button>
                      </div>
                    )}

                    {/* Scanner-ready bag search bar */}
                    <div>
                      <div style={{ position: 'relative' }}>
                        <Search size={13} style={{ color: 'var(--ck-accent-2)', position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
                        <input
                          ref={targetBagInputRef}
                          value={targetBagSearch}
                          onChange={(e) => {
                            setTargetBagSearch(e.target.value);
                            setSelectedFreeBagId('');
                            setScanOpFeedback(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleTargetBagScanEnter(e.currentTarget);
                            }
                          }}
                          placeholder="Scan barcode or search Free bag code (e.g. XQN2)..."
                          className="ck-input"
                          style={{
                            paddingLeft: 30,
                            paddingRight: 126,
                            fontFamily: 'monospace',
                            fontWeight: 700,
                            border: '1.5px solid var(--ck-accent-border)',
                          }}
                        />
                        <div style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', display: 'flex', alignItems: 'center', gap: 5 }}>
                          {targetBagSearch && (
                            <button
                              type="button"
                              onClick={() => {
                                setTargetBagSearch('');
                                setSelectedFreeBagId('');
                                setScanOpFeedback(null);
                                targetBagInputRef.current?.focus();
                              }}
                              style={{ border: 'none', background: 'var(--ck-surface-hover)', color: 'var(--ck-text-dim)', borderRadius: 5, padding: '2px 6px', fontSize: 10, fontWeight: 700, cursor: 'pointer' }}
                            >
                              Clear
                            </button>
                          )}
                          <span className="ck-pill ck-pill-xs ck-pill-blue">
                            Scanner Ready
                          </span>
                        </div>
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginTop: 4 }}>
                        Scan sticker or type code — spaces are ignored and Enter selects without closing this modal.
                      </div>
                    </div>

                    {/* Selected Free bag preview */}
                    {resolvedCandidateBag && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ background: 'var(--ck-accent)', color: '#fafafa', borderRadius: 7, padding: '2px 8px', fontFamily: 'monospace', fontWeight: 800, fontSize: 12 }}>
                            {bagDisplayCode(resolvedCandidateBag)}
                          </span>
                          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>Free bag ready</span>
                          <span className="ck-pill ck-pill-xs ck-pill-blue">
                            {resolvedCandidateBag.pasted_confirmed_at
                              ? '4-Char Pasted'
                              : resolvedCandidateBag.pending_short_code
                                ? `Pending (${resolvedCandidateBag.pending_short_code})`
                                : isShortCode(resolvedCandidateBag.id)
                                  ? '4-Char QR'
                                  : 'Legacy ID'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFreeBagId('');
                            setTargetBagSearch('');
                            setScanOpFeedback(null);
                            targetBagInputRef.current?.focus();
                          }}
                          style={{ border: 'none', background: 'none', fontSize: 11, fontWeight: 700, color: 'var(--ck-accent-2)', cursor: 'pointer' }}
                        >
                          Change
                        </button>
                      </div>
                    )}

                    {conflictingBagMatch && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, fontWeight: 700, color: 'var(--ck-warn)', background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 9, padding: '7px 10px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <AlertTriangle size={13} />
                          {conflictingBagMatch.retired_legacy_bag
                            ? `Bag ${bagDisplayCode(conflictingBagMatch)} is a retired legacy sticker.`
                            : `Bag ${bagDisplayCode(conflictingBagMatch)} is active on Order #${conflictingBagMatch.current_order_id}. Unassign it first or choose a Free bag.`}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedBagId(conflictingBagMatch.id)}
                          className="ck-btn-secondary"
                          style={{ padding: '2px 8px', fontSize: 10.5 }}
                        >
                          Inspect {bagDisplayCode(conflictingBagMatch)}
                        </button>
                      </div>
                    )}

                    {scanOpFeedback && !resolvedCandidateBag && !conflictingBagMatch && (
                      <div style={{ fontSize: 11, fontWeight: 700, color: scanOpFeedback.type === 'warn' ? 'var(--ck-warn)' : 'var(--ck-text-dim)', background: scanOpFeedback.type === 'warn' ? 'var(--ck-warn-soft)' : 'var(--ck-surface-2)', border: `1px solid ${scanOpFeedback.type === 'warn' ? 'var(--ck-warn-border)' : 'var(--ck-border)'}`, borderRadius: 8, padding: '6px 10px' }}>
                        {scanOpFeedback.text}
                      </div>
                    )}

                    {/* All Free Bags Scrollable Interactive Grid */}
                    <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-text-dim)' }}>
                          Pick Any Free Bag ({filteredFreeBags.length}{filteredFreeBags.length !== allFreeBags.length ? ` of ${allFreeBags.length}` : ''})
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {[
                            { id: 'all', label: 'All Free' },
                            { id: 'short', label: '4-Char QR' },
                            { id: 'legacy', label: 'Legacy' },
                          ].map((fTab) => {
                            const active = freeBagTypeFilter === fTab.id;
                            return (
                              <button
                                key={fTab.id}
                                type="button"
                                onClick={() => setFreeBagTypeFilter(fTab.id)}
                                style={{
                                  borderRadius: 6,
                                  border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                  background: active ? 'var(--ck-accent)' : 'var(--ck-surface)',
                                  color: active ? '#fafafa' : 'var(--ck-text-dim)',
                                  padding: '2px 8px',
                                  fontSize: 10,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {fTab.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {filteredFreeBags.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '12px 0', fontSize: 11, color: 'var(--ck-text-muted)' }}>
                          No Free bags match this search or filter.
                        </div>
                      ) : (
                        <div style={{ maxHeight: 150, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 6, paddingRight: 2 }}>
                          {filteredFreeBags.map((fb) => {
                            const code = bagDisplayCode(fb);
                            const isSelected = resolvedCandidateBag?.id === fb.id;
                            return (
                              <button
                                key={fb.id}
                                type="button"
                                onClick={() => {
                                  setSelectedFreeBagId(fb.id);
                                  setError('');
                                  setScanOpFeedback({ type: 'ok', text: `Ready: ${code} (Free) selected.` });
                                }}
                                title={`${code}${fb.id !== code ? ` (${fb.id})` : ''}`}
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'flex-start',
                                  borderRadius: 8,
                                  border: `1px solid ${isSelected ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                  background: isSelected ? 'var(--ck-accent)' : 'var(--ck-surface)',
                                  color: isSelected ? '#fafafa' : 'var(--ck-text)',
                                  padding: '5px 8px',
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                }}
                              >
                                <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 800, lineHeight: 1.2 }}>{code}</span>
                                <span style={{ fontSize: 9, fontWeight: 700, color: isSelected ? 'rgba(255,255,255,0.85)' : 'var(--ck-text-muted)' }}>
                                  {fb.pasted_confirmed_at ? 'Pasted' : fb.pending_short_code ? 'Pending' : isShortCode(fb.id) ? '4-Char' : 'Legacy'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {bagOpMode === 'split' && (
                      <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                          <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Service Preset:</span>
                          {SPLIT_SERVICE_PRESETS.map((preset) => {
                            const active = splitService.trim().toLowerCase() === preset.toLowerCase();
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => {
                                  setSplitService(preset);
                                  setSplitLane(inferLaneFromSvc(preset));
                                }}
                                style={{
                                  borderRadius: 7,
                                  border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                  background: active ? 'var(--ck-accent)' : 'var(--ck-surface)',
                                  color: active ? '#fafafa' : 'var(--ck-text-dim)',
                                  padding: '2px 8px',
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>
                            Service Label
                            <input
                              value={splitService}
                              onChange={(e) => { setSplitService(e.target.value); setSplitLane(inferLaneFromSvc(e.target.value)); }}
                              placeholder="Service (e.g. Wash & Iron)"
                              className="ck-input"
                              style={{ marginTop: 3, fontWeight: 700 }}
                            />
                          </label>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>
                            Workflow Lane
                            <select
                              value={splitLane}
                              onChange={(e) => setSplitLane(e.target.value)}
                              className="ck-input"
                              style={{ marginTop: 3, fontWeight: 700 }}
                            >
                              {WORKFLOW_LANES.map((l) => (
                                <option key={l.id} value={l.id}>
                                  {l.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>
                            Rack (Optional)
                            <select
                              value={splitSlotId}
                              onChange={(e) => setSplitSlotId(e.target.value)}
                              className="ck-input"
                              style={{ marginTop: 3, fontFamily: 'monospace', fontWeight: 700 }}
                            >
                              <option value="">Floor / Unracked</option>
                              {sortedSlots.filter((s) => !s.archivedLegacy && !s.excluded).map((sl) => (
                                <option key={sl.slotId} value={sl.slotId}>{sl.slotId} ({(sl.bagIds || []).length}/{sl.capacity ?? 1})</option>
                              ))}
                            </select>
                          </label>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>
                            Clothes in New Bag
                            <input
                              type="number"
                              min="0"
                              value={splitClothCount}
                              onChange={(e) => setSplitClothCount(e.target.value)}
                              placeholder="Piece count (e.g. 4)"
                              className="ck-input tabular"
                              style={{ marginTop: 3, fontFamily: 'monospace', fontWeight: 700 }}
                            />
                          </label>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>
                            Weight in New Bag (kg)
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              value={splitWeightKg}
                              onChange={(e) => setSplitWeightKg(e.target.value)}
                              placeholder="e.g. 2.5"
                              className="ck-input tabular"
                              style={{ marginTop: 3, fontFamily: 'monospace', fontWeight: 700 }}
                            />
                          </label>
                          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase', gridColumn: '1 / -1' }}>
                            Split Note
                            <input
                              value={splitNote}
                              onChange={(e) => setSplitNote(e.target.value)}
                              placeholder="Split label (e.g. Split load · Bag 2)"
                              className="ck-input"
                              style={{ marginTop: 3 }}
                            />
                          </label>
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
                      <span style={{ fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                        {resolvedCandidateBag
                          ? `Ready to ${bagOpMode === 'swap' ? 'swap with' : 'attach'} ${bagDisplayCode(resolvedCandidateBag)}`
                          : 'Scan or click a Free bag above to enable'}
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => { setBagOpMode(''); setScanOpFeedback(null); setSplitSuccessInfo(null); }}
                          className="ck-btn-secondary"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={saving || !resolvedCandidateBag}
                          onClick={bagOpMode === 'swap' ? handleExecuteSwapBag : handleExecuteAddSplitBag}
                          className="ck-btn-primary"
                        >
                          {saving
                            ? 'Working…'
                            : bagOpMode === 'swap'
                              ? resolvedCandidateBag
                                ? `Swap -> ${bagDisplayCode(resolvedCandidateBag)}`
                                : 'Confirm Bag Swap'
                              : resolvedCandidateBag
                                ? `Attach ${bagDisplayCode(resolvedCandidateBag)} to Order`
                                : 'Attach Additional Bag to Order'}
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {bagOpMode === 'move_order' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        value={targetOrderInput}
                        onFocus={() => setTargetOrderOpen(true)}
                        onChange={(e) => {
                          setTargetOrderInput(e.target.value);
                          setTargetOrderOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleLookupTargetOrder();
                          }
                        }}
                        placeholder="Search name, phone, #order, area, or bag..."
                        className="ck-input"
                        style={{ flex: 1, fontWeight: 700 }}
                      />
                      <button type="button" disabled={lookupOrderBusy} onClick={handleLookupTargetOrder} className="ck-btn-secondary" style={{ borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}>
                        <Search size={12} /> {lookupOrderBusy ? 'Finding…' : 'Find Order'}
                      </button>
                    </div>
                    {targetOrderOpen && targetOrderHits.length > 0 && (
                      <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--ck-accent-border)', borderRadius: 10, background: 'var(--ck-surface)' }}>
                        {targetOrderHits.map((o) => (
                          <button
                            key={o.id}
                            type="button"
                            onClick={() => {
                              setFoundTargetOrder(o);
                              setTargetOrderInput(String(o.globalOrderNumber || o.id));
                              setTargetOrderOpen(false);
                            }}
                            style={{ width: '100%', textAlign: 'left', padding: '8px 12px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text)' }}>
                                #{o.globalOrderNumber || o.id} · {o.userName || o.customerName || o.name || 'Customer'}
                              </div>
                              <div style={{ fontSize: 10.5, color: 'var(--ck-text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {[o.status, (o.userMobile || o.phoneNumber) ? maskPhone(o.userMobile || o.phoneNumber, showRawPhone) : '', o.area || o.areaKey || o.hostel].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                            <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-accent-2)', whiteSpace: 'nowrap' }}>Select</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {foundTargetOrder && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 10, padding: '8px 12px', fontSize: 12 }}>
                        <div>
                          <strong style={{ color: 'var(--ck-text)' }}>
                            #{foundTargetOrder.globalOrderNumber || foundTargetOrder.id} · {foundTargetOrder.userName || foundTargetOrder.customerName || 'Customer'}
                          </strong>
                          <div style={{ fontSize: 11, color: 'var(--ck-accent-2)' }}>Status: {foundTargetOrder.status || 'Unknown'} · {foundTargetOrder.area || 'No area'}</div>
                        </div>
                        <button type="button" disabled={saving} onClick={() => handleExecuteMoveToOrder()} className="ck-btn-primary">
                          {savedOrderId ? 'Move Bag Here' : 'Assign Bag Here'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Unified Process & Delivery Rack Overview */}
            {activeBag && (() => {
              const stageOrder = {
                at_store_intake: 0,
                picked_up: 0,
                pre_treating: 1,
                in_wash_dry: 1,
                ready_for_finishing: 2,
                in_finishing: 2,
                sun_drying: 2,
                ready_for_dispatch: 3,
                rescheduled_return: 3,
                out_for_delivery: 4,
              };
              const activeStep = stageOrder[form.bag_stage || 'at_store_intake'] ?? 0;
              const curSlotClean = String(form.slot_id || '').trim().toUpperCase();
              const sugSlotClean = String(placementRec?.slotId || '').trim().toUpperCase();
              const targetRackPrefix = String(placementRec?.matchedRack || '').trim().toUpperCase();
              const slotMismatch = !placementRec?.noRackNeeded && curSlotClean && targetRackPrefix && !curSlotClean.startsWith(targetRackPrefix);
              return (
                <div style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 12, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                      Process &amp; Rack Placement
                    </div>
                    {placementRec?.deliveryRack && (
                      <span className="ck-pill ck-pill-xs ck-pill-blue">
                        {placementRec.deliveryAreaMatched || 'Delivery Area'} &rarr; Rack {placementRec.deliveryRack}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 4 }}>
                    {['Intake', 'Wash/Prep', 'Finish', 'Ready Rack', 'Delivery'].map((lbl, idx) => (
                      <div
                        key={lbl}
                        style={{
                          textAlign: 'center',
                          padding: '4px 2px',
                          borderRadius: 8,
                          fontSize: 10,
                          fontWeight: 700,
                          border: idx === activeStep ? '1px solid var(--ck-accent)' : idx < activeStep ? '1px solid var(--ck-accent-border)' : '1px solid var(--ck-border)',
                          background: idx === activeStep ? 'var(--ck-accent)' : idx < activeStep ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                          color: idx === activeStep ? '#fafafa' : idx < activeStep ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)',
                        }}
                      >
                        {idx + 1}. {lbl}
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: 'var(--ck-surface)', border: `1px solid ${slotMismatch ? 'var(--ck-warn-border)' : 'var(--ck-border)'}`, borderRadius: 10, padding: '7px 10px' }}>
                    <div style={{ fontSize: 11.5, color: 'var(--ck-text)' }}>
                      <div style={{ fontWeight: 800 }}>
                        {placementRec?.displayTarget || 'Pick a Rack'}
                        {curSlotClean ? ` · Current Rack: ${curSlotClean}` : ' · Not on rack yet'}
                      </div>
                      <div style={{ fontSize: 10.5, fontWeight: 600, color: slotMismatch ? 'var(--ck-warn)' : 'var(--ck-text-dim)' }}>
                        {slotMismatch
                          ? `Current rack ${curSlotClean} does not match ${placementRec?.reason}`
                          : placementRec?.reason}
                      </div>
                    </div>
                    {canEdit && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        {sugSlotClean && curSlotClean !== sugSlotClean && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => set({ slot_id: sugSlotClean })}
                            className="ck-btn-primary"
                            style={{ padding: '4px 10px', fontSize: 11 }}
                          >
                            Use {sugSlotClean}
                          </button>
                        )}
                        {placementRec?.noRackNeeded && curSlotClean && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => set({ slot_id: '' })}
                            className="ck-btn-secondary"
                            style={{ borderColor: 'var(--ck-warn-border)', background: 'var(--ck-warn-soft)', color: 'var(--ck-warn)', padding: '4px 10px', fontSize: 11 }}
                          >
                            Clear Rack ({curSlotClean})
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* 1-Click Quick Stage Pills */}
            {canEdit && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Quick Stage:</span>
                {[
                  ['at_store_intake', 'Intake', 'at_store'],
                  ['in_wash_dry', 'Wash/Dry', 'at_store'],
                  ['sun_drying', 'Sun Drying', 'at_store'],
                  ['ready_for_finishing', 'To Finish', 'at_store'],
                  ['in_finishing', 'Iron/Fold', 'at_store'],
                  ['ready_for_dispatch', 'Ready on Rack', 'at_store'],
                  ['out_for_delivery', 'Out for Delivery', 'out_for_delivery'],
                ].map(([stId, lbl, bagSt]) => {
                  const active = form.bag_stage === stId;
                  return (
                    <button
                      key={stId}
                      type="button"
                      onClick={() => {
                        stageTouchedRef.current = true;
                        set({
                          bag_stage: stId,
                          status: bagSt,
                          ...(stId === 'sun_drying' ? { slot_id: '' } : {}),
                        });
                      }}
                      style={{
                        borderRadius: 8,
                        border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                        background: active ? 'var(--ck-accent)' : 'var(--ck-surface)',
                        color: active ? '#fafafa' : 'var(--ck-text-dim)',
                        padding: '3px 9px',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Bag Stage
                <select disabled={!canEdit || saving} value={form.bag_stage} onChange={(e) => { stageTouchedRef.current = true; set({ bag_stage: e.target.value }); }} className="ck-input" style={{ marginTop: 4, fontWeight: 700 }}>
                  <option value="">None / Cleared</option>
                  {BAG_STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Bag Status
                <select
                  disabled={!canEdit || saving}
                  value={form.status}
                  onChange={(e) => {
                    const nextSt = e.target.value;
                    if (nextSt === 'unassigned') {
                      laneTouchedRef.current = false;
                      stageTouchedRef.current = false;
                      set({
                        status: 'unassigned',
                        bag_stage: '',
                        slot_id: form.slot_id === 'CR1' || form.slot_id === 'CR2' ? form.slot_id : '',
                        assigned_worker_id: '',
                        assigned_worker_name: '',
                        assigned_worker_role: '',
                        current_order_id: '',
                        current_customer_name: '',
                        current_service: '',
                        priority_pinned: false,
                        priority_pin_note: '',
                      });
                      setLinkedOrderLookup(null);
                      if (!savedOrderId && !order) {
                        setOrderDoc(null);
                        setVerDoc(null);
                      }
                    } else {
                      stageTouchedRef.current = true;
                      set({
                        status: nextSt,
                        bag_stage: form.bag_stage || 'at_store_intake',
                      });
                    }
                  }}
                  className="ck-input"
                  style={{ marginTop: 4, fontWeight: 700 }}
                >
                  {BAG_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Workflow Lane
                <select
                  disabled={!canEdit || saving}
                  value={form.service_lane}
                  onChange={(e) => {
                    laneTouchedRef.current = true;
                    set({
                      service_lane: e.target.value,
                      current_service: canonicalServiceDisplay(e.target.value),
                    });
                  }}
                  className="ck-input"
                  style={{ marginTop: 4, fontWeight: 700 }}
                >
                  {WORKFLOW_LANES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Rack / Crate
                <select disabled={!canEdit || saving} value={form.slot_id} onChange={(e) => set({ slot_id: e.target.value })} className="ck-input" style={{ marginTop: 4, fontFamily: 'monospace', fontWeight: 700 }}>
                  <option value="">Not on rack (Keep in Crate 1 / Crate 2 if free)</option>
                  {sortedSlots.map((sl) => (
                    <option key={sl.slotId} value={sl.slotId}>
                      {sl.slotId} ({liveSlotCounts.get(sl.slotId) || 0}/{sl.capacity ?? 1}{sl.excluded ? ' · OFF' : ''})
                    </option>
                  ))}
                </select>
                {form.status === 'unassigned' && (
                  <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 8, padding: '6px 8px', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    <span>Unassigned Bag: Put in Crate 1 (CR1) or Crate 2 (CR2)</span>
                    <span style={{ display: 'inline-flex', gap: 4 }}>
                      {['CR1', 'CR2'].map((cid) => (
                        <button
                          key={cid}
                          type="button"
                          disabled={!canEdit || saving}
                          onClick={() => set({ slot_id: cid })}
                          style={{
                            padding: '2px 7px',
                            borderRadius: 6,
                            fontFamily: 'monospace',
                            fontSize: 10,
                            fontWeight: 800,
                            cursor: 'pointer',
                            border: form.slot_id === cid ? '1px solid var(--ck-accent)' : '1px solid var(--ck-accent-border)',
                            background: form.slot_id === cid ? 'var(--ck-accent)' : 'var(--ck-surface)',
                            color: form.slot_id === cid ? '#fafafa' : 'var(--ck-accent-2)',
                          }}
                        >
                          {cid === 'CR1' ? 'Crate 1' : 'Crate 2'}
                        </button>
                      ))}
                    </span>
                  </div>
                )}
              </label>

              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                <div>Linked Order (Search by Name, Phone, #Order, Area, Bag)</div>
                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                  <input
                    disabled={!canEdit || saving}
                    value={form.current_order_id}
                    onFocus={() => { if (canEdit) setLinkedOrderOpen(true); }}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setLinkedOrderLookup(null);
                      setLinkedOrderOpen(true);
                      if (!nextVal.trim() && !savedOrderId && !order) {
                        setOrderDoc(null);
                        setVerDoc(null);
                      }
                      if (nextVal.trim() && form.status === 'unassigned') {
                        set({
                          current_order_id: nextVal,
                          status: 'at_store',
                          bag_stage: form.bag_stage || 'at_store_intake',
                        });
                      } else {
                        set({ current_order_id: nextVal });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleLookupLinkedOrder();
                      }
                    }}
                    placeholder="Search name, phone, #order, area, or bag..."
                    className="ck-input"
                    style={{ flex: 1 }}
                  />
                  {canEdit && (
                    <button
                      type="button"
                      disabled={saving || linkedLookupBusy}
                      onClick={handleLookupLinkedOrder}
                      className="ck-btn-secondary"
                      style={{ whiteSpace: 'nowrap', borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' }}
                      title="Search orders by name, phone, area, bag code, or Order #"
                    >
                      {linkedLookupBusy ? '…' : 'Find'}
                    </button>
                  )}
                </div>
                {canEdit && linkedOrderOpen && linkedOrderHits.length > 0 && (
                  <div style={{ marginTop: 6, maxHeight: 200, overflowY: 'auto', border: '1px solid var(--ck-accent-border)', borderRadius: 10, background: 'var(--ck-surface)' }}>
                    {linkedOrderHits.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => applyLinkedOrderSelection(o)}
                        style={{ width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', borderBottom: '1px solid var(--ck-border)', background: 'transparent', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                            #{o.globalOrderNumber || o.id} · {o.userName || o.customerName || o.name || 'Customer'}
                          </div>
                          <div style={{ fontSize: 10, color: 'var(--ck-text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {[o.status, (o.userMobile || o.phoneNumber) ? maskPhone(o.userMobile || o.phoneNumber, showRawPhone) : '', o.area || o.areaKey || o.hostel].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                        <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-accent-2)', whiteSpace: 'nowrap' }}>Link</span>
                      </button>
                    ))}
                  </div>
                )}
                {linkedOrderLookup && (
                  <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, fontSize: 10.5, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                    <CustomerAvatar
                      userId={linkedOrderLookup.userId || linkedOrderLookup.uid || ''}
                      phone={linkedOrderLookup.userMobile || linkedOrderLookup.phone || ''}
                      name={linkedOrderLookup.userName || linkedOrderLookup.customerName || 'Customer'}
                      size={32}
                    />
                    <span>
                      Matched #{linkedOrderLookup.globalOrderNumber || linkedOrderLookup.id} · {linkedOrderLookup.userName || linkedOrderLookup.customerName || 'Customer'}
                      {form.current_service ? ` · ${form.current_service}` : ''}
                      {linkedOrderLookup.status ? ` · ${linkedOrderLookup.status}` : ''}
                      {!savedOrderId && !order ? ' · Save below to link' : ''}
                    </span>
                  </div>
                )}
              </div>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Customer Name
                <input disabled={!canEdit || saving} value={form.current_customer_name} onChange={(e) => set({ current_customer_name: e.target.value })} className="ck-input" style={{ marginTop: 4 }} />
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Items / Clothes in This Bag
                <input
                  type="number"
                  min="0"
                  disabled={!canEdit || saving}
                  value={form.cloth_count}
                  onChange={(e) => set({ cloth_count: e.target.value })}
                  placeholder="Piece count in this bag"
                  className="ck-input tabular"
                  style={{ marginTop: 4, fontFamily: 'monospace', fontWeight: 700 }}
                />
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                Bag Weight (kg)
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  disabled={!canEdit || saving}
                  value={form.weight_kg}
                  onChange={(e) => set({ weight_kg: e.target.value })}
                  placeholder="e.g. 3.5"
                  className="ck-input tabular"
                  style={{ marginTop: 4, fontFamily: 'monospace', fontWeight: 700 }}
                />
              </label>

              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-accent-2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span>Assigned Worker</span>
                  {canEdit && !saving && form.assigned_worker_id && (
                    <button
                      type="button"
                      onClick={() => set({ assigned_worker_id: '', assigned_worker_name: '', assigned_worker_role: '' })}
                      style={{
                        border: '1px solid var(--ck-accent-border)',
                        background: 'var(--ck-accent-soft)',
                        color: 'var(--ck-accent-2)',
                        borderRadius: 6,
                        padding: '1px 7px',
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
                <select
                  disabled={!canEdit || saving || form.status === 'unassigned'}
                  value={form.assigned_worker_id}
                  onChange={(e) => {
                    const wid = e.target.value;
                    const foundW = groupedWorkers.all.find((w) => String(w.id) === wid);
                    set({
                      assigned_worker_id: wid,
                      assigned_worker_name: foundW?.name || '',
                      assigned_worker_role: foundW?.store_role || foundW?.role || '',
                    });
                  }}
                  className="ck-input"
                  style={{
                    marginTop: 4,
                    fontWeight: 700,
                    ...(form.assigned_worker_id ? { borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)' } : {}),
                  }}
                >
                  <option value="">Unassigned (Auto-Partition)</option>
                  {groupedWorkers.onFloor.length > 0 && (
                    <optgroup label="On Floor Today">
                      {groupedWorkers.onFloor.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.store_role || w.role || 'staff'})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {groupedWorkers.offShift.length > 0 && (
                    <optgroup label="Off Shift / Other">
                      {groupedWorkers.offShift.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.store_role || w.role || 'staff'})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {form.assigned_worker_id && !groupedWorkers.all.some((w) => String(w.id) === String(form.assigned_worker_id)) && (
                    <option value={form.assigned_worker_id}>
                      {form.assigned_worker_name || form.assigned_worker_id}
                    </option>
                  )}
                </select>
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface)', color: 'var(--ck-text)', fontSize: 12, fontWeight: 700, cursor: canEdit ? 'pointer' : 'default' }}>
                <input type="checkbox" disabled={!canEdit || saving} checked={form.priority_pinned} onChange={(e) => set({ priority_pinned: e.target.checked })} />
                Pin to Priority Top
              </label>
              <input
                disabled={!canEdit || saving || !form.priority_pinned}
                value={form.priority_pin_note}
                onChange={(e) => set({ priority_pin_note: e.target.value })}
                placeholder="Priority note for floor crew"
                className="ck-input"
              />
            </div>

            {/* Two-Way Bag Notes (Manager <-> Rider) */}
            <div style={{ background: 'var(--ck-surface)', border: '1px solid var(--ck-border-strong)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)' }}>
                  <MessageSquare size={12} /> Bag Notes (Manager &lt;-&gt; Rider) ({bagNotes.length})
                </span>
                {activeBag?.latest_bag_note && (
                  <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', fontWeight: 600 }}>
                    Latest: {activeBag.latest_bag_note}
                  </span>
                )}
              </div>
              {bagNotes.length === 0 && !activeBag?.latest_bag_note ? (
                <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>
                  No notes on this bag yet. Add instructions for store staff or the delivery rider.
                </div>
              ) : bagNotes.length === 0 ? null : (
                <div style={{ maxHeight: 135, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[...bagNotes]
                    .sort((a, b) => Number(b?.createdAtMs || 0) - Number(a?.createdAtMs || 0))
                    .map((n, idx) => {
                      const role = String(n?.authorRole || 'staff').toLowerCase();
                      const isRider = role === 'rider';
                      const isMgr = role === 'manager' || role === 'admin';
                      const pillClass = isRider ? 'ck-pill-sky' : isMgr ? 'ck-pill-blue' : 'ck-pill-neutral';
                      const timeStr = n?.createdAtMs
                        ? new Date(Number(n.createdAtMs)).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
                        : '';
                      return (
                        <div key={n?.id || idx} style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 8, padding: '6px 9px', fontSize: 11.5 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className={`ck-pill ck-pill-xs ${pillClass}`} style={{ textTransform: 'uppercase' }}>
                                {role}
                              </span>
                              <span style={{ fontWeight: 800, color: 'var(--ck-text)' }}>{n?.authorName || 'Staff'}</span>
                            </div>
                            {timeStr && <span className="tabular" style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>{timeStr}</span>}
                          </div>
                          <div style={{ marginTop: 3, color: 'var(--ck-text-dim)', lineHeight: 1.35 }}>{n?.text}</div>
                        </div>
                      );
                    })}
                </div>
              )}
              {canEdit && (
                <div style={{ display: 'flex', gap: 6, paddingTop: 2 }}>
                  <input
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleSendBagNote();
                      }
                    }}
                    placeholder="Write a note visible to Managers, Store & Riders…"
                    className="ck-input"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    disabled={sendingNote || !noteInput.trim()}
                    onClick={handleSendBagNote}
                    className="ck-btn-primary"
                  >
                    <Send size={12} /> {sendingNote ? 'Sending…' : 'Add Note'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Linked Order Contents, Linked Bags & Overrides */}
        {displayOrderId && (
          <div style={{ background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              onClick={() => setOrderDetailsOpen((v) => !v)}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', color: 'var(--ck-accent-2)' }}>
                  Order {orderDoc?.globalOrderNumber ? `#${orderDoc.globalOrderNumber}` : 'Details'}
                </span>
                {linkedBags.length > 0 && (
                  <span className="ck-pill ck-pill-xs ck-pill-violet">
                    <Layers size={10} /> {linkedBags.length} Linked Bag{linkedBags.length === 1 ? '' : 's'}
                  </span>
                )}
                {parsedContents.totalPieces > 0 && (
                  <span className="ck-pill ck-pill-xs ck-pill-neutral">
                    {parsedContents.totalPieces} pcs{parsedContents.weightKg > 0 ? ` · ${parsedContents.weightKg} kg` : ''}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {orderDoc && (
                  <span style={{ fontSize: 11, color: 'var(--ck-text-dim)', fontWeight: 600 }}>
                    {parsedContents.customerName || 'Customer'}{parsedContents.customerPhone ? ` · ${parsedContents.customerPhone}` : ''}
                  </span>
                )}
                <span style={{ background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', borderRadius: 6, padding: 3, display: 'inline-flex' }}>
                  {orderDetailsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </span>
              </div>
            </button>
            {onOpenOrderEditor && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={() => {
                    onClose?.();
                    onOpenOrderEditor(displayOrderId);
                  }}
                  className="ck-btn-secondary"
                  style={{ borderColor: 'var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', padding: '6px 12px', fontSize: 11 }}
                >
                  <Edit3 size={12} /> Open Full Order Editor →
                </button>
              </div>
            )}

            {orderLoading ? (
              <div style={{ fontSize: 12, color: 'var(--ck-text-muted)' }}>Loading order details…</div>
            ) : !orderDoc ? (
              <div style={{ fontSize: 12, color: 'var(--ck-warn)' }}>Order document not found in cartdetails or hostels_orders (bag changes above still apply).</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {orderDetailsOpen && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, padding: 12, borderRadius: 10, border: '1px solid var(--ck-border)', background: 'var(--ck-surface)' }}>
                    <div style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Customer &amp; Riders</div>
                      <div style={{ fontWeight: 800, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 5 }}>
                        <User size={12} style={{ color: 'var(--ck-accent-2)' }} /> {parsedContents.customerName || activeBag?.current_customer_name || 'Customer'}
                      </div>
                      {parsedContents.customerPhone && (
                        <div style={{ color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 5 }}>
                          <Phone size={11} style={{ color: 'var(--ck-text-muted)' }} /> {parsedContents.customerPhone}
                        </div>
                      )}
                      {parsedContents.addressText && (
                        <div style={{ color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'flex-start', gap: 5 }}>
                          <MapPin size={11} style={{ color: 'var(--ck-text-muted)', marginTop: 2, flexShrink: 0 }} />
                          <span>{parsedContents.addressText}</span>
                        </div>
                      )}
                      {(parsedContents.pickupRider || parsedContents.deliveryRider) && (
                        <div style={{ color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'flex-start', gap: 5 }}>
                          <Truck size={11} style={{ color: 'var(--ck-text-muted)', marginTop: 2, flexShrink: 0 }} />
                          <span>
                            {parsedContents.pickupRider ? `Pickup: ${parsedContents.pickupRider}` : ''}
                            {parsedContents.pickupRider && parsedContents.deliveryRider ? ' · ' : ''}
                            {parsedContents.deliveryRider ? `Delivery: ${parsedContents.deliveryRider}` : ''}
                          </span>
                        </div>
                      )}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 4 }}>
                        {parsedContents.amount > 0 && (
                          <span className="ck-pill ck-pill-xs ck-pill-neutral" style={{ color: 'var(--ck-text)' }}>
                            ₹{parsedContents.amount.toLocaleString('en-IN')}{parsedContents.paymentStatus ? ` · ${parsedContents.paymentStatus}` : ''}
                          </span>
                        )}
                        {orderDoc.pickupDate && (
                          <span className="ck-pill ck-pill-xs ck-pill-neutral">
                            Pickup: {String(orderDoc.pickupDate)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ck-text-muted)', textTransform: 'uppercase' }}>Order Contents</span>
                        <span className="tabular" style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--ck-accent-2)' }}>
                          {parsedContents.totalPieces || 0} pcs{parsedContents.weightKg > 0 ? ` · ${parsedContents.weightKg} kg` : ''}
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 5 }}>
                        {SERVICE_BUCKETS.map((bucket) => {
                          const bData = parsedContents.serviceBreakdown?.[bucket.key] || { qty: 0, kg: 0 };
                          const active = (bData.qty || 0) > 0 || (bData.kg || 0) > 0;
                          return (
                            <div
                              key={bucket.key}
                              style={{
                                padding: '5px 7px',
                                borderRadius: 7,
                                border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                                background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 1,
                              }}
                            >
                              <span style={{ fontSize: 9.5, fontWeight: 700, color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {bucket.label}
                              </span>
                              <span className="tabular" style={{ fontSize: 11, fontWeight: 800, color: active ? 'var(--ck-text)' : 'var(--ck-text-muted)' }}>
                                {bData.qty || 0} pcs{bData.kg > 0 ? ` · ${bData.kg}kg` : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {(parsedContents.serviceBreakdown?.other?.qty > 0 || parsedContents.serviceBreakdown?.other?.kg > 0) && (
                        <div style={{ background: 'var(--ck-violet-soft)', border: '1px solid var(--ck-violet-border)', borderRadius: 7, padding: '4px 8px', fontSize: 10.5, fontWeight: 700, color: 'var(--ck-violet)' }}>
                          Other: {parsedContents.serviceBreakdown.other.qty || 0} pcs{parsedContents.serviceBreakdown.other.kg > 0 ? ` · ${parsedContents.serviceBreakdown.other.kg} kg` : ''}
                        </div>
                      )}
                      {parsedContents.lines.length === 0 ? (
                        <div style={{ fontSize: 11, color: 'var(--ck-text-muted)' }}>No itemized services recorded.</div>
                      ) : (
                        <div style={{ maxHeight: 130, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {parsedContents.lines.map((line, idx) => (
                            <div key={`${line.label}-${idx}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', borderRadius: 7, padding: '4px 8px', fontSize: 11 }}>
                              <span style={{ fontWeight: 700, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {line.label}{line.note ? ` (${line.note})` : ''}
                              </span>
                              <span className="tabular" style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--ck-accent-2)', flexShrink: 0 }}>
                                {line.kg > 0 ? `${line.kg} kg` : ''}{line.kg > 0 && line.qty > 0 ? ' · ' : ''}{line.qty > 0 ? `×${line.qty}` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {parsedContents.notes && (
                        <div style={{ background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', borderRadius: 7, padding: '4px 8px', fontSize: 10.5, color: 'var(--ck-warn)', fontWeight: 600 }}>
                          Note: {parsedContents.notes}
                        </div>
                      )}
                    </div>

                    {linkedBags.length > 0 && (
                      <div style={{ gridColumn: '1 / -1', background: 'var(--ck-surface-2)', border: '1px solid var(--ck-violet-border)', borderRadius: 10, padding: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--ck-violet)', textTransform: 'uppercase' }}>
                            All Linked Bags on This Order ({linkedBags.length})
                          </span>
                          <span style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>Click another bag to switch</span>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {linkedBags.map((lb) => {
                            const isCur = lb.id === activeBag?.id;
                            return (
                              <button
                                key={lb.id}
                                type="button"
                                disabled={isCur || !lb.bagObj}
                                onClick={() => setSelectedBagId(lb.id)}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '4px 9px',
                                  borderRadius: 8,
                                  border: `1px solid ${isCur ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                                  background: isCur ? 'var(--ck-accent)' : 'var(--ck-surface)',
                                  color: isCur ? '#fafafa' : 'var(--ck-text)',
                                  fontSize: 11,
                                  fontWeight: 700,
                                  cursor: isCur || !lb.bagObj ? 'default' : 'pointer',
                                }}
                              >
                                <span style={{ fontFamily: 'monospace', fontWeight: 800 }}>{lb.displayCode}</span>
                                {lb.service && <span style={{ opacity: 0.85 }}>· {lb.service}</span>}
                                {lb.clothCount != null && (
                                  <span style={{ fontSize: 10, fontWeight: 700, background: isCur ? 'rgba(255,255,255,0.2)' : 'var(--ck-accent-soft)', color: isCur ? '#fafafa' : 'var(--ck-accent-2)', padding: '1px 5px', borderRadius: 4 }}>
                                    {lb.clothCount} pcs
                                  </span>
                                )}
                                {lb.latestBagNote && (
                                  <MessageSquare size={10} title={lb.latestBagNote} />
                                )}
                                {lb.slot_id && (
                                  <span style={{ fontFamily: 'monospace', fontSize: 10, background: isCur ? 'rgba(255,255,255,0.18)' : 'var(--ck-accent-soft)', color: isCur ? '#fafafa' : 'var(--ck-accent-2)', padding: '1px 5px', borderRadius: 4 }}>
                                    {lb.slot_id}
                                  </span>
                                )}
                                {lb.stageLabel && <span style={{ fontSize: 10, opacity: 0.85 }}>{lb.stageLabel}</span>}
                                {isCur && <span style={{ fontSize: 9.5, fontWeight: 900, background: 'rgba(0,0,0,0.28)', color: '#fafafa', padding: '1px 5px', borderRadius: 4 }}>THIS</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {canEdit && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: 'var(--ck-text-muted)' }}>Quick Status:</span>
                    {['reached laundry facility', 'washing', 'drying', 'ironing', 'ready for delivery', 'out for delivery'].map((stLabel) => {
                      const active = String(form.orderStatus || '').toLowerCase() === stLabel;
                      return (
                        <button
                          key={stLabel}
                          type="button"
                          onClick={() => set({ orderStatus: stLabel })}
                          style={{
                            borderRadius: 8,
                            border: `1px solid ${active ? 'var(--ck-accent)' : 'var(--ck-border-strong)'}`,
                            background: active ? 'var(--ck-accent)' : 'var(--ck-surface)',
                            color: active ? '#fafafa' : 'var(--ck-text-dim)',
                            padding: '3px 9px',
                            fontSize: 10.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                            textTransform: 'capitalize',
                          }}
                        >
                          {stLabel}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                    Order Status
                    <select disabled={!canEdit || saving} value={form.orderStatus} onChange={(e) => set({ orderStatus: e.target.value })} className="ck-input" style={{ marginTop: 4, fontWeight: 700 }}>
                      {!form.orderStatus && <option value="">Unset / Keep Current</option>}
                      {statusChoices.map((st) => <option key={st} value={st}>{st}</option>)}
                    </select>
                  </label>

                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                    Dark Store Zone Status
                    <select disabled={!canEdit || saving} value={form.orderZoneStatus} onChange={(e) => set({ orderZoneStatus: e.target.value })} className="ck-input" style={{ marginTop: 4, fontWeight: 700 }}>
                      {zoneStatusChoices.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
                    </select>
                  </label>

                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)', gridColumn: '1 / -1' }}>
                    Floor / Override Note
                    <input disabled={!canEdit || saving} value={form.orderNote} onChange={(e) => set({ orderNote: e.target.value })} placeholder="Optional note for skipped stage or manual fix" className="ck-input" style={{ marginTop: 4 }} />
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {fullDeliveryStatus && (() => {
          const pMeta = orderDoc ? getOrderPartialMeta(orderDoc) : null;
          return (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                padding: '9px 12px',
                borderRadius: 10,
                border: `1px solid ${fullDeliveryStatus.allReady ? 'var(--ck-accent-border)' : 'var(--ck-violet-border)'}`,
                background: fullDeliveryStatus.allReady ? 'var(--ck-accent-soft)' : 'var(--ck-violet-soft)',
                fontSize: 11.5,
                fontWeight: 800,
                color: fullDeliveryStatus.allReady ? 'var(--ck-accent-2)' : 'var(--ck-violet)',
              }}
            >
              <span>
                {pMeta?.hadPartialDeliveries
                  ? `REST OF A PART DELIVERY · ${fullDeliveryStatus.readyCount} / ${fullDeliveryStatus.totalCount} bag${fullDeliveryStatus.totalCount === 1 ? '' : 's'} ready${pMeta.amountDue > 0 ? ` · ₹${Math.round(pMeta.amountDue).toLocaleString('en-IN')} due` : ''}`
                  : fullDeliveryStatus.readyCount > 0 && !fullDeliveryStatus.allReady
                    ? `PART READY · ${fullDeliveryStatus.readyCount} / ${fullDeliveryStatus.totalCount} bag${fullDeliveryStatus.totalCount === 1 ? '' : 's'} ready`
                    : `${fullDeliveryStatus.readyCount} / ${fullDeliveryStatus.totalCount} bag${fullDeliveryStatus.totalCount === 1 ? '' : 's'} ready`}
              </span>
              <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-dim)' }}>
                {fullDeliveryStatus.allReady
                  ? 'All active bags ready for delivery.'
                  : 'Ready bags can go out in part delivery or wait for the remaining bags.'}
              </span>
            </div>
          );
        })()}

        {activeBag && (
          <BagTimelinePanel
            bag={activeBag}
            order={orderDoc}
            orders={orders}
            linkedBags={linkedBags}
            slotCoOccupants={slotCoOccupants}
            onOpenCustomer={(payload) => {
              onClose?.();
              navOpenCustomer(payload);
            }}
            onOpenOrderEditor={(oid) => {
              onClose?.();
              (onOpenOrderEditor || navOpenOrderEditor)(oid);
            }}
            onSelectBag={(nb) => {
              if (!nb?.id) return;
              formDirtyRef.current = false;
              setSelectedBagId(nb.id);
              onSelectBag?.(nb);
            }}
          />
        )}

        {canEdit && (
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
            Audit Reason (logged)
            <input disabled={saving} value={form.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="e.g. Worker skipped stage scan, corrected manually" className="ck-input" style={{ marginTop: 4 }} />
          </label>
        )}

        {error && (
          <div style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid var(--ck-danger-border)', background: 'var(--ck-danger-soft)', color: 'var(--ck-danger)', fontSize: 12, fontWeight: 600 }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, borderTop: '1px solid var(--ck-border)', paddingTop: 12 }}>
          <button type="button" className="ck-btn-secondary" disabled={saving} onClick={onClose}>
            {canEdit ? 'Cancel' : 'Close'}
          </button>
          {canEdit && (
            <button type="submit" className="ck-btn-primary" disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save Override'}
            </button>
          )}
        </div>
      </form>
    </div>

    {confirmDialog && (
      <div
        role="alertdialog"
        aria-modal="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9930,
          background: 'var(--ck-backdrop)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
        }}
        onClick={() => setConfirmDialog(null)}
      >
        <div
          className="ck-bento"
          style={{
            width: '100%',
            maxWidth: 420,
            background: 'var(--ck-surface)',
            border: '1px solid var(--ck-border-strong)',
            boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
            overflow: 'hidden',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)', display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--ck-warn-soft)', border: '1px solid var(--ck-warn-border)', color: 'var(--ck-warn)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <AlertTriangle size={16} />
            </span>
            <strong style={{ fontSize: 14.5, color: 'var(--ck-text)' }}>{confirmDialog.title}</strong>
          </div>
          <div style={{ padding: '16px 20px', fontSize: 12.5, lineHeight: 1.5, color: 'var(--ck-text-dim)' }}>
            {confirmDialog.description}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 20px', borderTop: '1px solid var(--ck-border)', background: 'var(--ck-surface-2)' }}>
            <button type="button" className="ck-btn-secondary" onClick={() => setConfirmDialog(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="ck-btn-primary"
              onClick={() => {
                const fn = confirmDialog.onConfirm;
                setConfirmDialog(null);
                fn?.();
              }}
            >
              {confirmDialog.confirmLabel || 'Confirm'}
            </button>
          </div>
        </div>
      </div>
    )}
    </>,
    document.body,
  );
}
