import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  CheckCircle2, X, Loader2, Plus, Trash2, Bike, MapPin, Phone,
  User, CreditCard, Sparkles, AlertCircle, Search, Package, Crown, RotateCcw, QrCode
} from 'lucide-react';
import { Sheet, fmtKg } from './shared';
import { calculateB2cPrice, SERVICE_GROUPS, groupOf } from '../../lib/orders';
import { fetchDeliveryPolicy } from '../../firebase';
import {
  fetchActiveRiders,
  createWalkInOrder,
  searchCustomersAndSubscriptions,
  lookupCustomerByPhone,
  fetchCreateOrderBagContext,
  fetchPricesCatalog,
  validateCustomerName,
  validatePhoneNumber,
} from '../../firebase';
import { bagDisplayCode, bagIsInCirculation, parseBagCode, WORKFLOW_LANES } from '../../lib/darkStore';
import { ALL_AREA_NAMES, resolveActivatedArea } from '../../lib/puneAreas';
import { CANONICAL_SLOT_24H } from '../../lib/timeFormat';
import OrderLocationPinPicker from './OrderLocationPinPicker';

const groupLabel = Object.fromEntries(SERVICE_GROUPS.map((g) => [g.id, g.label]));
const isKgGroup = (group) => group === 'wash_fold' || group === 'wash_iron';

const DRAFT_STORAGE_KEY = 'andes_manager_create_order_draft_v2';

const CHANNEL_OPTIONS = [
  { id: 'walk_in', label: 'Walk-in' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'phone_call', label: 'Call' },
  { id: 'online_missed', label: 'App / Website' },
];

const INITIAL_STAGE_OPTIONS = [
  { id: 'reached laundry facility', label: 'At Store (Intake)' },
  { id: 'pending', label: 'Pending Pickup' },
  { id: 'ready for delivery', label: 'Ready for Delivery' },
];

const DELIVERY_SLOTS = [
  '10:00 - 12:00',
  '12:00 - 14:00',
  '14:00 - 16:00',
  '16:00 - 18:00',
  CANONICAL_SLOT_24H,
  'custom',
];

const PAYMENT_METHODS = [
  { id: 'upi', label: 'UPI (Default)' },
  { id: 'online', label: 'Online' },
  { id: 'cash', label: 'Cash (Fallback)' },
];

const TOMORROW_STR = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const DEFAULT_LINES = [];

function laneForServiceName(name, fallbackGroup = '') {
  const lower = String(name || '').toLowerCase();
  if (lower.includes('dry') || fallbackGroup === 'dry_clean') return 'dry_clean';
  if (lower.includes('shoe') || lower.includes('bag') || fallbackGroup === 'shoes') return 'shoes';
  if ((lower.includes('wash') && lower.includes('iron')) || fallbackGroup === 'wash_iron') return 'wash_iron';
  if (lower.includes('iron') || lower.includes('steam') || fallbackGroup === 'iron') return 'iron_only';
  return 'wash_fold';
}

function readDraft() {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeDraft(data) {
  try {
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

function clearDraftStorage() {
  try {
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function makeBagEntry(bagObj, serviceName = 'Wash & Fold', clothCount = '') {
  const id = String(bagObj?.id || bagObj?.bagId || '').trim();
  const code = bagDisplayCode(bagObj) || id;
  const rawSlot = String(bagObj?.slot_id || '').trim().toUpperCase();
  const activeSlot = rawSlot === 'CR1' || rawSlot === 'CR2' ? '' : rawSlot;
  return {
    bagId: id,
    bagCode: code,
    service: serviceName || 'Wash & Fold',
    lane: laneForServiceName(serviceName),
    slotId: activeSlot,
    clothCount: clothCount === undefined || clothCount === null ? '' : String(clothCount),
    serviceCustom: false,
  };
}

function isWashGroup(group) {
  return group === 'wash_fold' || group === 'wash_iron';
}

export default function CreateWalkInOrderSheet({
  onClose,
  pricesCatalog: passedPricesCatalog = {},
  onCreated,
  initialBag = null,
  freeBags: passedFreeBags = null,
  slots: passedSlots = null,
  recentRows = [],
  activeStore = null,
}) {
  const initialDraft = useMemo(() => (initialBag?.id ? null : readDraft()), [initialBag?.id]);

  // Source & Initial Stage
  const [orderChannelType, setOrderChannelType] = useState(
    () => initialDraft?.orderChannelType || (initialBag ? 'walk_in' : 'walk_in'),
  );
  const [initialOrderStatus, setInitialOrderStatus] = useState(() => {
    const s = initialDraft?.initialOrderStatus;
    if (s === 'reached store') return 'reached laundry facility';
    return s || 'reached laundry facility';
  });

  // Customer Details + Area/Pin + Auto-detected Membership
  const [customerName, setCustomerName] = useState(() => initialDraft?.customerName || '');
  const [customerPhone, setCustomerPhone] = useState(() => initialDraft?.customerPhone || '');
  const [address, setAddress] = useState(() => initialDraft?.address || '');
  const [areaZone, setAreaZone] = useState(() => initialDraft?.areaZone || '');
  const [areaManuallySet, setAreaManuallySet] = useState(() => Boolean(initialDraft?.areaManuallySet));
  const [pinCoords, setPinCoords] = useState(() => initialDraft?.pinCoords || null);
  const [showMapPin, setShowMapPin] = useState(false);
  const [userId, setUserId] = useState(() => initialDraft?.userId || '');
  const [phoneLookupState, setPhoneLookupState] = useState('');
  const [showMembershipOverride, setShowMembershipOverride] = useState(false);

  const [subscriptionLinked, setSubscriptionLinked] = useState(() => Boolean(initialDraft?.subscriptionLinked));
  const [subscriptionId, setSubscriptionId] = useState(() => initialDraft?.subscriptionId || '');
  const [subscriptionPlanId, setSubscriptionPlanId] = useState(() => initialDraft?.subscriptionPlanId || '');
  const [subscriptionPlanLabel, setSubscriptionPlanLabel] = useState(() => initialDraft?.subscriptionPlanLabel || '');
  const [subscriptionPlan, setSubscriptionPlan] = useState(() => initialDraft?.subscriptionPlan || null);
  const [passCovered, setPassCovered] = useState(() => Boolean(initialDraft?.passCovered));
  const [hasAndesPass, setHasAndesPass] = useState(() => Boolean(initialDraft?.hasAndesPass));
  const [passPlanLabel, setPassPlanLabel] = useState(() => initialDraft?.passPlanLabel || 'Andes Pass');

  // Customer search autocomplete
  const [custQuery, setCustQuery] = useState('');
  const [custResults, setCustResults] = useState([]);
  const [searchingCust, setSearchingCust] = useState(false);
  const [showCustDropdown, setShowCustDropdown] = useState(false);

  // Services Lines (empty by default — no forced Wash & Fold!)
  const [lines, setLines] = useState(() =>
    Array.isArray(initialDraft?.lines) ? initialDraft.lines : DEFAULT_LINES,
  );
  const [customTotal, setCustomTotal] = useState(() => initialDraft?.customTotal ?? '');

  // Delivery Options
  const [deliverySelected, setDeliverySelected] = useState(() => (initialDraft?.deliverySelected !== undefined ? Boolean(initialDraft.deliverySelected) : true));
  const [isStorePickup, setIsStorePickup] = useState(() => (initialDraft?.isStorePickup !== undefined ? Boolean(initialDraft.isStorePickup) : true));
  const [isEmployeeOrder, setIsEmployeeOrder] = useState(() => Boolean(initialDraft?.isEmployeeOrder));
  const [employeeName, setEmployeeName] = useState(() => initialDraft?.employeeName || '');
  const [dropDate, setDropDate] = useState(() => initialDraft?.dropDate || TOMORROW_STR());
  const [dropSlot, setDropSlot] = useState(() =>
    DELIVERY_SLOTS.includes(initialDraft?.dropSlot) ? initialDraft.dropSlot : CANONICAL_SLOT_24H,
  );
  const [customExactTime, setCustomExactTime] = useState(() => initialDraft?.customExactTime || '16:30');
  const [autoCreateAccount, setAutoCreateAccount] = useState(true);
  const [walkInPhoneWarn, setWalkInPhoneWarn] = useState(false);
  const [assignedRiderId, setAssignedRiderId] = useState(() => initialDraft?.assignedRiderId || '');
  const [riders, setRiders] = useState([]);

  // Payment Details (UPI-first default; Cash tucked in last-resort fallback)
  const [paymentStatus, setPaymentStatus] = useState(() => initialDraft?.paymentStatus || 'pending');
  const [paymentMethod, setPaymentMethod] = useState(() =>
    ['upi', 'online', 'cash'].includes(initialDraft?.paymentMethod) ? initialDraft.paymentMethod : 'upi',
  );
  const [showCashFallback, setShowCashFallback] = useState(() => initialDraft?.paymentMethod === 'cash');
  const [paymentNotes, setPaymentNotes] = useState(() => initialDraft?.paymentNotes || '');

  // Catalog & Bag Resources
  const [catalog, setCatalog] = useState(passedPricesCatalog || {});
  const [rawBags, setRawBags] = useState(() => (Array.isArray(passedFreeBags) ? passedFreeBags : []));
  const [rawSlots, setRawSlots] = useState(() => (Array.isArray(passedSlots) ? passedSlots : []));
  const [loadingBags, setLoadingBags] = useState(!Array.isArray(passedFreeBags));

  // Linked Bags Selection
  const [selectedBags, setSelectedBags] = useState(() => {
    const saved = Array.isArray(initialDraft?.selectedBags) ? initialDraft.selectedBags : [];
    if (initialBag?.id) {
      const hasIt = saved.some((b) => b.bagId === initialBag.id);
      if (!hasIt) return [makeBagEntry(initialBag, initialDraft?.lines?.[0]?.name || 'Wash & Fold'), ...saved];
    }
    return saved;
  });
  const [bagScanInput, setBagScanInput] = useState('');
  const [bagPickerFilter, setBagPickerFilter] = useState('');
  const [bagScanFeedback, setBagScanFeedback] = useState(null);
  const bagScanInputRef = useRef(null);

  // Form Submit State
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Load riders, bag resources & catalog if missing
  useEffect(() => {
    fetchActiveRiders()
      .then((list) => setRiders(list))
      .catch((err) => console.error('Failed to load riders:', err));

    if (!passedPricesCatalog || Object.keys(passedPricesCatalog).length === 0) {
      fetchPricesCatalog()
        .then((cat) => { if (cat && Object.keys(cat).length) setCatalog(cat); })
        .catch(() => {});
    }

    if (!Array.isArray(passedFreeBags) || !Array.isArray(passedSlots)) {
      setLoadingBags(true);
      fetchCreateOrderBagContext()
        .then(({ bags, slots }) => {
          if (!Array.isArray(passedFreeBags)) setRawBags(bags);
          if (!Array.isArray(passedSlots)) setRawSlots(slots);
        })
        .catch(() => {})
        .finally(() => setLoadingBags(false));
    }
  }, []);

  // Merge initialBag if opened cleanly on top of existing draft
  useEffect(() => {
    if (!initialBag?.id) return;
    setSelectedBags((prev) => {
      if (prev.some((b) => b.bagId === initialBag.id)) return prev;
      return [...prev, makeBagEntry(initialBag, lines[0]?.name || 'Wash & Fold')];
    });
    setInitialOrderStatus('reached laundry facility');
  }, [initialBag?.id]);

  // Auto-detect customer, Monthly Subscription, and Andes Pass from 10-digit phone
  useEffect(() => {
    const digits = String(customerPhone || '').replace(/\D/g, '');
    if (digits.length < 10) {
      setPhoneLookupState('');
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setPhoneLookupState('checking');
      try {
        const hit = await lookupCustomerByPhone(digits);
        if (!alive) return;
        if (!hit) {
          setPhoneLookupState('none');
          return;
        }
        if (hit.uid && hit.isRealUserId) setUserId(hit.uid);
        if (!customerName.trim() && hit.name && !validateCustomerName(hit.name)) {
          setCustomerName(hit.name);
        }
        if (!address.trim() && hit.address) {
          setAddress(hit.address);
          const autoA = resolveActivatedArea({ text: hit.address, lat: hit.latitude, lng: hit.longitude, allowStoreHqFallback: false });
          if (autoA && !areaManuallySet) setAreaZone(autoA);
        } else if (hit.area && !areaManuallySet && !areaZone) {
          setAreaZone(hit.area);
        }
        if (hit.latitude && hit.longitude && !pinCoords) {
          setPinCoords({ latitude: hit.latitude, longitude: hit.longitude, selectionSource: 'previous_order' });
        }
        if (hit.hasActiveSub) {
          setSubscriptionLinked(true);
          setSubscriptionId(hit.subscriptionId || hit.subscriptionPlanId || '');
          setSubscriptionPlanId(hit.subscriptionPlanId || '');
          setSubscriptionPlanLabel(hit.subscriptionPlanLabel || '');
          setSubscriptionPlan(hit.subscriptionPlan || null);
          setPassCovered(true);
          if (customTotal === '') setCustomTotal('0');
        }
        if (hit.hasActivePass) {
          setHasAndesPass(true);
          setPassPlanLabel(hit.passPlanLabel || 'Andes Pass');
        }
        setPhoneLookupState(
          hit.hasActiveSub || hit.hasActivePass ? 'found_member' : 'found_customer',
        );
      } catch {
        if (alive) setPhoneLookupState('');
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerPhone]);

  // Auto-persist form draft to sessionStorage so NO entered information is ever lost
  useEffect(() => {
    writeDraft({
      orderChannelType,
      initialOrderStatus,
      customerName,
      customerPhone,
      address,
      areaZone,
      areaManuallySet,
      pinCoords,
      userId,
      subscriptionLinked,
      subscriptionId,
      subscriptionPlanId,
      subscriptionPlanLabel,
      subscriptionPlan,
      passCovered,
      hasAndesPass,
      passPlanLabel,
      lines,
      customTotal,
      deliverySelected,
      isStorePickup,
      isEmployeeOrder,
      employeeName,
      dropDate,
      dropSlot,
      customExactTime,
      assignedRiderId,
      paymentStatus,
      paymentMethod,
      paymentNotes,
      selectedBags,
    });
  }, [
    orderChannelType,
    initialOrderStatus,
    customerName,
    customerPhone,
    address,
    areaZone,
    areaManuallySet,
    pinCoords,
    userId,
    subscriptionLinked,
    subscriptionId,
    subscriptionPlanId,
    subscriptionPlanLabel,
    subscriptionPlan,
    passCovered,
    hasAndesPass,
    passPlanLabel,
    lines,
    customTotal,
    deliverySelected,
    isStorePickup,
    isEmployeeOrder,
    employeeName,
    dropDate,
    dropSlot,
    customExactTime,
    assignedRiderId,
    paymentStatus,
    paymentMethod,
    paymentNotes,
    selectedBags,
  ]);

  // Live customer & subscription search
  useEffect(() => {
    if (!showCustDropdown && !custQuery.trim()) return undefined;
    let cancelled = false;
    setSearchingCust(true);
    const timer = window.setTimeout(() => {
      searchCustomersAndSubscriptions(custQuery, recentRows)
        .then((res) => {
          if (!cancelled) setCustResults(res);
        })
        .catch(() => {
          if (!cancelled) setCustResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingCust(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [custQuery, showCustDropdown, recentRows]);

  const handleClearForm = () => {
    clearDraftStorage();
    setOrderChannelType(initialBag ? 'walk_in' : 'walk_in');
    setInitialOrderStatus('reached laundry facility');
    setCustomerName('');
    setCustomerPhone('');
    setAddress('');
    setAreaZone('');
    setAreaManuallySet(false);
    setPinCoords(null);
    setShowMapPin(false);
    setPhoneLookupState('');
    setShowMembershipOverride(false);
    setWalkInPhoneWarn(false);
    setCustQuery('');
    setShowCustDropdown(false);
    setBagScanInput('');
    setBagPickerFilter('');
    setAutoCreateAccount(true);
    setUserId('');
    setSubscriptionLinked(false);
    setSubscriptionId('');
    setSubscriptionPlanId('');
    setSubscriptionPlanLabel('');
    setSubscriptionPlan(null);
    setPassCovered(false);
    setHasAndesPass(false);
    setPassPlanLabel('Andes Pass');
    setLines(DEFAULT_LINES);
    setCustomTotal('');
    setDeliverySelected(true);
    setIsStorePickup(true);
    setIsEmployeeOrder(false);
    setEmployeeName('');
    setDropDate(TOMORROW_STR());
    setDropSlot(CANONICAL_SLOT_24H);
    setCustomExactTime('16:30');
    setAssignedRiderId('');
    setPaymentStatus('pending');
    setPaymentMethod('upi');
    setShowCashFallback(false);
    setPaymentNotes('');
    setSelectedBags(initialBag?.id ? [makeBagEntry(initialBag, 'Wash & Fold')] : []);
    setError('');
    setBagScanFeedback(null);
  };

  const applySelectedCustomer = (c) => {
    const validName = !validateCustomerName(c.name) ? String(c.name).trim() : '';
    setCustomerName(validName);
    if (c.phone) setCustomerPhone(c.phone);
    if (c.address) setAddress(c.address);
    setUserId(c.isRealUserId === false ? '' : (c.uid || ''));
    if (c.hasActiveSub || c.subscriptionId || c.subscriptionPlanId) {
      setSubscriptionLinked(true);
      setSubscriptionId(c.subscriptionId || c.subscriptionPlanId || '');
      setSubscriptionPlanId(c.subscriptionPlanId || c.subscriptionId || '');
      setSubscriptionPlanLabel(c.subscriptionPlanLabel || c.subscriptionPlanId || 'Active Subscription');
      setSubscriptionPlan(c.subscriptionPlan || null);
      setPassCovered(Boolean(c.hasActiveSub));
      if (c.hasActiveSub && customTotal === '') {
        setCustomTotal('0');
      }
    }
    setShowCustDropdown(false);
    setCustQuery('');
  };

  // Available Free Jute Bags
  const freeBagsList = useMemo(() => {
    const selectedSet = new Set(selectedBags.map((b) => b.bagId));
    return (rawBags || [])
      .filter((b) => !bagIsInCirculation(b) && !b.retired_legacy_bag && !selectedSet.has(b.id))
      .sort((a, b) => bagDisplayCode(a).localeCompare(bagDisplayCode(b)));
  }, [rawBags, selectedBags]);

  const filteredFreeBags = useMemo(() => {
    const q = bagPickerFilter.trim().toLowerCase();
    if (!q) return freeBagsList;
    return freeBagsList.filter((b) => {
      const code = bagDisplayCode(b).toLowerCase();
      const id = String(b.id || '').toLowerCase();
      return code.includes(q) || id.includes(q);
    });
  }, [freeBagsList, bagPickerFilter]);

  const availableSlots = useMemo(() => {
    return (rawSlots || [])
      .filter((s) => !s.excluded)
      .sort((a, b) => {
        const ua = Array.isArray(a.bagIds) ? a.bagIds.length : Number(a.usedUnits || 0);
        const ub = Array.isArray(b.bagIds) ? b.bagIds.length : Number(b.usedUnits || 0);
        if ((ua === 0) !== (ub === 0)) return ua === 0 ? -1 : 1;
        return String(a.slotId || '').localeCompare(String(b.slotId || ''));
      });
  }, [rawSlots]);

  const handleAddBagObj = (bagObj) => {
    if (!bagObj?.id) return;
    if (selectedBags.some((b) => b.bagId === bagObj.id)) {
      setBagScanFeedback({ tone: 'info', text: `Bag ${bagDisplayCode(bagObj)} is already attached below.` });
      return;
    }
    const defaultService = lines[0]?.name || 'Wash & Fold';
    setSelectedBags((prev) => [...prev, makeBagEntry(bagObj, defaultService)]);
    if (initialOrderStatus === 'pending') {
      setInitialOrderStatus('reached laundry facility');
    }
    setBagScanInput('');
    setBagScanFeedback({ tone: 'blue', text: `Attached Bag ${bagDisplayCode(bagObj)}.` });
  };

  const tryDirectBagAttach = (rawVal, requireExact = false) => {
    const parsed = parseBagCode(rawVal).replace(/\s+/g, '').toUpperCase();
    if (!parsed || (!requireExact && parsed.length < 4)) return false;
    const exactMatch = (rawBags || []).find((b) => {
      const codes = [b.id, b.short_code, b.pending_short_code, ...(Array.isArray(b.legacy_ids) ? b.legacy_ids : [])]
        .filter(Boolean)
        .map((x) => String(x).replace(/\s+/g, '').toUpperCase());
      return codes.includes(parsed);
    });
    if (!exactMatch) {
      if (requireExact) setBagScanFeedback({ tone: 'rose', text: `No jute bag found matching "${parsed || rawVal}".` });
      return false;
    }
    if (bagIsInCirculation(exactMatch)) {
      setBagScanFeedback({
        tone: 'rose',
        text: `Bag ${bagDisplayCode(exactMatch)} is already in use (${exactMatch.current_customer_name || exactMatch.current_order_id}). Free it first.`,
      });
      return true;
    }
    handleAddBagObj(exactMatch);
    return true;
  };

  const handleBagScanKeyDown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    const rawVal = String(e.currentTarget.value || bagScanInput || '').trim();
    if (!rawVal) return;
    tryDirectBagAttach(rawVal, true);
  };

  // Distinct service choices from catalog
  const serviceOptions = useMemo(() => {
    const seen = new Set();
    const list = [];
    Object.values(catalog || {})
      .filter((p) => p && p.name && p.active !== false)
      .forEach((p) => {
        const key = String(p.name).trim().toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        const isKg = p.pricePerKg > 0 || String(p.unit || '').toLowerCase().includes('kg');
        list.push({
          name: p.name,
          group: groupOf(p.name),
          rate: p.pricePerKg > 0 ? p.pricePerKg : p.price || 0,
          isKg,
        });
      });

    const core = [
      { name: 'Wash & Fold', group: 'wash_fold', rate: 59, isKg: true },
      { name: 'Wash & Iron', group: 'wash_iron', rate: 89, isKg: true },
      { name: 'Dry Cleaning', group: 'dry_clean', rate: 49, isKg: false },
      { name: 'Only Iron', group: 'iron', rate: 10, isKg: false },
      { name: 'Shoes & Bags', group: 'shoes', rate: 199, isKg: false },
    ];

    core.forEach((c) => {
      const k = c.name.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        list.unshift(c);
      }
    });

    return list;
  }, [catalog]);

  const updateLinkedBag = (idx, field, val) => {
    setSelectedBags((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const next = { ...item, [field]: val };
        if (field === 'service') {
          next.lane = laneForServiceName(val);
          next.serviceCustom = true;
        } else if (field === 'lane') {
          next.serviceCustom = true;
          if (val === 'wash_iron') next.service = 'Wash & Iron';
          else if (val === 'wash_fold') next.service = 'Wash & Fold';
        }
        return next;
      }),
    );
  };

  const removeLinkedBag = (bagId) => {
    setSelectedBags((prev) => prev.filter((b) => b.bagId !== bagId));
  };

  const syncBagsWithLines = (nextLines) => {
    if (!Array.isArray(nextLines) || nextLines.length === 0) return;
    const primary = nextLines[0];
    const primarySvc = primary?.name || 'Wash & Fold';
    const primaryLane = laneForServiceName(primarySvc, primary?.group);
    setSelectedBags((prev) =>
      prev.map((sb) => {
        if (!sb.serviceCustom) {
          return {
            ...sb,
            service: primarySvc,
            lane: primaryLane,
          };
        }
        return sb;
      }),
    );
  };

  const updateLine = (index, field, value) => {
    let computedLines = null;
    setLines((prev) => {
      const next = prev.map((l, i) => {
        if (i !== index) return l;
        const updated = { ...l, [field]: value };
        if (field === 'name') {
          const match = serviceOptions.find((o) => o.name.toLowerCase() === String(value).toLowerCase());
          if (match) {
            updated.group = match.group;
            updated.rate = match.rate;
          }
        }
        return updated;
      });
      computedLines = next;
      return next;
    });
    if (field === 'name' && computedLines) {
      syncBagsWithLines(computedLines);
    }
  };

  const activeWashGroup = useMemo(
    () => lines.find((l) => isWashGroup(l.group))?.group || null,
    [lines],
  );

  const addLine = () => {
    const existingNames = new Set(lines.map((l) => String(l.name || '').toLowerCase()));
    const candidate =
      serviceOptions.find((o) => !isWashGroup(o.group) && !existingNames.has(o.name.toLowerCase())) ||
      serviceOptions.find((o) => !isWashGroup(o.group)) ||
      serviceOptions[0];
    setLines((prev) => [
      ...prev,
      {
        name: candidate?.name || 'Dry Cleaning',
        group: candidate?.group || 'dry_clean',
        kg: '',
        qty: 1,
        rate: candidate?.rate || 0,
      },
    ]);
  };

  const removeLine = (index) => {
    const next = lines.filter((_, i) => i !== index);
    setLines(next);
    syncBagsWithLines(next);
  };

  const addQuickService = (name, group, fallbackRate, isKg) => {
    const liveMatch = serviceOptions.find((o) => o.name.toLowerCase() === name.toLowerCase());
    const effRate = liveMatch?.rate > 0 ? liveMatch.rate : fallbackRate;
    setLines((prev) => {
      if (isWashGroup(group) && prev.some((l) => l.group === group)) return prev;
      return [...prev, { name, group, kg: '', qty: isKg ? '' : 1, rate: effRate }];
    });
  };

  const dummyOrder = useMemo(() => ({
    id: 'walkin_preview',
    isWalkIn: orderChannelType === 'walk_in',
    isStorePickup: orderChannelType === 'walk_in' && Boolean(isStorePickup),
    deliverySelected: orderChannelType === 'walk_in' ? !isStorePickup : Boolean(deliverySelected),
    passApplied: Boolean(hasAndesPass),
    passCovered: Boolean(passCovered || subscriptionLinked),
    ratePerKg: serviceOptions.find((o) => o.group === 'wash_fold')?.rate || 59,
    convenienceFee: 0,
  }), [serviceOptions, orderChannelType, deliverySelected, isStorePickup, hasAndesPass, passCovered, subscriptionLinked]);

  const [deliveryPolicy, setDeliveryPolicy] = useState(null);
  useEffect(() => {
    let alive = true;
    fetchDeliveryPolicy().then((p) => { if (alive && p) setDeliveryPolicy(p); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const priceInfo = useMemo(() => {
    return calculateB2cPrice(dummyOrder, lines, catalog, deliveryPolicy);
  }, [dummyOrder, lines, catalog, deliveryPolicy]);

  const finalAmount = customTotal !== '' && !isNaN(Number(customTotal))
    ? Number(customTotal)
    : priceInfo.total;

  const totalKg = Math.round(lines.reduce((s, l) => s + (Number(l.kg) || 0), 0) * 100) / 100;
  const totalClothes = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);

  const selectedRiderObj = useMemo(() => {
    return riders.find((r) => r.id === assignedRiderId) || null;
  }, [riders, assignedRiderId]);

  const handleChannelChange = (chId) => {
    setOrderChannelType(chId);
    setWalkInPhoneWarn(false);
    if (chId === 'walk_in') {
      setInitialOrderStatus('reached laundry facility');
      setAssignedRiderId('');
    } else if (selectedBags.length === 0) {
      setInitialOrderStatus('pending');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const trimmedName = customerName.trim();
    const nameErr = validateCustomerName(trimmedName);
    if (nameErr) {
      setError(nameErr);
      return;
    }

    const cleanPhone = customerPhone.replace(/\D/g, '');
    const phoneErr = validatePhoneNumber(cleanPhone, { required: false });
    if (phoneErr) {
      setError(phoneErr);
      return;
    }

    if (orderChannelType === 'walk_in' && !cleanPhone && !walkInPhoneWarn) {
      setWalkInPhoneWarn(true);
      setError('Ask the walk-in customer for their 10-digit phone number so we can create/link their account — or click Submit again to save without phone.');
      return;
    }

    const isWalkIn = orderChannelType === 'walk_in';
    const needsHomeDelivery = isWalkIn ? !isStorePickup : Boolean(deliverySelected);
    if (needsHomeDelivery && !address.trim() && (assignedRiderId || isWalkIn)) {
      setError('Address / location is required for home delivery.');
      return;
    }

    if (lines.length === 0) {
      setError('Please add at least one service line.');
      return;
    }

    // Both Wash & Fold and Wash & Iron may coexist on multi-service orders.

    const hasWeightOrClothes = lines.some((l) => Number(l.kg) > 0 || Number(l.qty) > 0)
      || selectedBags.some((b) => Number(b.clothCount) > 0);
    if (!hasWeightOrClothes) {
      setError('Please enter clothes count or weight for the order.');
      return;
    }

    const resolvedDropSlot =
      dropSlot === 'custom'
        ? (customExactTime || '16:30')
        : (dropSlot || CANONICAL_SLOT_24H);

    setSaving(true);
    try {
      const created = await createWalkInOrder({
        storeId: activeStore?.id || '',
        customerName: trimmedName,
        customerPhone: cleanPhone,
        address: address.trim(),
        areaZone: areaZone.trim(),
        locationCoords: pinCoords,
        userId,
        autoCreateAccount: isWalkIn && autoCreateAccount && cleanPhone.length >= 10 && !userId,
        orderChannelType,
        initialOrderStatus,
        subscriptionLinked,
        subscriptionId: subscriptionId.trim(),
        subscriptionPlanId: subscriptionPlanId.trim(),
        subscriptionPlanLabel: subscriptionPlanLabel.trim(),
        subscriptionPlan,
        passCovered,
        passApplied: hasAndesPass,
        passPlanLabel,
        lines,
        deliverySelected: isWalkIn ? !isStorePickup : deliverySelected,
        isStorePickup: isWalkIn ? isStorePickup : false,
        isEmployeeOrder,
        employeeName: isEmployeeOrder ? employeeName.trim() : '',
        dropDate: (isWalkIn ? true : deliverySelected) ? dropDate : null,
        dropSlot: (isWalkIn ? true : deliverySelected) ? resolvedDropSlot : null,
        walkInRequestedTime: isWalkIn ? resolvedDropSlot : null,
        assignedRider: needsHomeDelivery ? selectedRiderObj : null,
        linkedBags: selectedBags,
        payment: {
          status: paymentStatus,
          method: paymentMethod,
          amount: finalAmount,
          notes: paymentNotes.trim(),
        },
      });

      clearDraftStorage();
      if (onCreated) {
        onCreated(created);
      }
      onClose();
    } catch (err) {
      console.error('Failed to create order:', err);
      setError(err?.message || 'Failed to create order. Please check inputs.');
      setSaving(false);
    }
  };

  const hasDraftData = Boolean(
    customerName || customerPhone || address || paymentNotes || customTotal || selectedBags.length > 0 || subscriptionLinked,
  );

  return (
    <Sheet
      title={selectedBags.length > 0 ? `Create & Link ${selectedBags.length} Bag${selectedBags.length > 1 ? 's' : ''}` : 'Create Order'}
      onClose={onClose}
      preventBackdropClose={true}
    >
      <form
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target?.tagName === 'INPUT') {
            e.preventDefault();
          }
        }}
        style={{ paddingBottom: 24 }}
      >
        {/* 1. Order Source & Initial Stage */}
        <div style={{ marginBottom: 16, borderBottom: '1px solid var(--ck-border)', paddingBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <label className="form-label" style={{ margin: 0 }}>Order Source *</label>
            {hasDraftData && (
              <button
                type="button"
                onClick={handleClearForm}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  borderRadius: 7,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-accent-soft)',
                  color: 'var(--ck-accent-2)',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <RotateCcw size={11} /> Clear
              </button>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, marginBottom: 12 }}>
            {CHANNEL_OPTIONS.map((opt) => {
              const active = orderChannelType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleChannelChange(opt.id)}
                  style={{
                    textAlign: 'center',
                    padding: '9px 6px',
                    borderRadius: 10,
                    border: active ? '1.5px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
                    background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                    color: active ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <label className="form-label" style={{ marginBottom: 6 }}>Initial Order Stage</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
            {INITIAL_STAGE_OPTIONS.map((st) => {
              const active = initialOrderStatus === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setInitialOrderStatus(st.id)}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 8,
                    border: active ? '1.5px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
                    background: active ? 'var(--ck-accent)' : 'var(--ck-surface-2)',
                    color: active ? '#ffffff' : 'var(--ck-text-dim)',
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {st.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Customer Search, Details & Subscription Backlink */}
        <div style={{ marginBottom: 16, borderBottom: '1px solid var(--ck-border)', paddingBottom: 16 }}>
          <h4 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <User size={15} style={{ color: 'var(--ck-accent-2)' }} />
            <span>Customer &amp; Subscription Lookup</span>
          </h4>

          {/* Search existing customer / subscription */}
          <div style={{ position: 'relative', marginBottom: 12 }}>
            <div style={{ position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-accent-2)', pointerEvents: 'none' }} />
              <input
                className="form-input"
                style={{ paddingLeft: 32, paddingRight: 70, background: 'var(--ck-surface-2)', borderColor: 'var(--ck-accent-border)' }}
                placeholder="Search customer or subscription (Name, Phone, Address, Sub ID)..."
                value={custQuery}
                onFocus={() => setShowCustDropdown(true)}
                onChange={(e) => {
                  setCustQuery(e.target.value);
                  setShowCustDropdown(true);
                }}
              />
              {showCustDropdown && (
                <button
                  type="button"
                  onClick={() => setShowCustDropdown(false)}
                  style={{
                    position: 'absolute',
                    right: 8,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: '1px solid var(--ck-border)',
                    background: 'var(--ck-surface)',
                    borderRadius: 6,
                    padding: '3px 7px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: 'var(--ck-text-dim)',
                    cursor: 'pointer',
                  }}
                >
                  Close
                </button>
              )}
            </div>

            {showCustDropdown && (
              <div
                style={{
                  marginTop: 6,
                  maxHeight: 220,
                  overflowY: 'auto',
                  borderRadius: 10,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-surface)',
                  boxShadow: 'var(--ck-shadow-md)',
                }}
              >
                {searchingCust ? (
                  <div style={{ padding: 12, fontSize: 12, color: 'var(--ck-text-dim)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Loader2 size={13} className="spin" /> Searching customers &amp; subscriptions...
                  </div>
                ) : custResults.length === 0 ? (
                  <div style={{ padding: 12, fontSize: 12, color: 'var(--ck-text-dim)' }}>
                    No saved match found. Fill customer details below directly.
                  </div>
                ) : (
                  custResults.map((c, idx) => (
                    <button
                      key={`${c.uid}_${idx}`}
                      type="button"
                      onClick={() => applySelectedCustomer(c)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '9px 12px',
                        border: 'none',
                        borderBottom: '1px solid var(--ck-border)',
                        background: 'var(--ck-surface)',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--ck-text)' }}>
                          {c.name || 'Unnamed Customer'}
                          {c.phone ? <span className="tabular" style={{ fontWeight: 600, color: 'var(--ck-text-dim)', marginLeft: 6 }}>{c.phone}</span> : <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)', marginLeft: 6 }}>(No phone)</span>}
                        </div>
                        {c.address && (
                          <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 340 }}>
                            {c.address}
                          </div>
                        )}
                      </div>
                      {c.hasActiveSub && (
                        <span
                          style={{
                            flexShrink: 0,
                            padding: '2px 7px',
                            borderRadius: 6,
                            background: 'var(--ck-violet-soft)',
                            border: '1px solid var(--ck-violet-border)',
                            color: 'var(--ck-violet)',
                            fontSize: 10,
                            fontWeight: 800,
                          }}
                        >
                          SUB · {c.subscriptionPlanLabel || c.subscriptionPlanId || 'ACTIVE'}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {orderChannelType === 'walk_in' && (
            <div style={{
              marginBottom: 12,
              padding: '9px 11px',
              borderRadius: 10,
              background: 'var(--ck-accent-soft)',
              border: '1px solid var(--ck-accent-border)',
              fontSize: 12,
              color: 'var(--ck-accent-2)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}>
              <div style={{ fontWeight: 700 }}>
                Ask the walk-in customer for their full name and 10-digit mobile number. We will link or create their Andes account automatically.
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoCreateAccount}
                  onChange={(e) => setAutoCreateAccount(e.target.checked)}
                />
                Auto-create Andes customer account (if phone not registered)
              </label>
            </div>
          )}

          <div className="form-row two-col">
            <div>
              <label className="form-label">Customer Name *</label>
              <input
                className="form-input"
                required
                placeholder="Full name"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">
                Phone Number {phoneLookupState === 'checking' && <span style={{ color: 'var(--ck-accent-2)', fontSize: 11 }}>· Checking…</span>}
              </label>
              <input
                className="form-input"
                type="tel"
                placeholder="10-digit mobile"
                value={customerPhone}
                onChange={(e) => {
                  setCustomerPhone(e.target.value);
                  setWalkInPhoneWarn(false);
                }}
              />
            </div>
          </div>

          <div className="form-row">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="form-label" style={{ margin: 0 }}>Address</label>
              <button
                type="button"
                onClick={() => setShowMapPin((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 8px',
                  borderRadius: 7,
                  border: '1px solid var(--ck-accent-border)',
                  background: showMapPin ? 'var(--ck-accent)' : 'var(--ck-accent-soft)',
                  color: showMapPin ? '#ffffff' : 'var(--ck-accent-2)',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <MapPin size={12} /> {pinCoords ? 'Pin Set · Edit' : 'Drop Pin on Map'}
              </button>
            </div>
            <textarea
              className="form-input"
              rows={2}
              placeholder="Flat, society, street"
              value={address}
              onChange={(e) => {
                const v = e.target.value;
                setAddress(v);
                if (!areaManuallySet && v.trim().length > 3) {
                  const det = resolveActivatedArea({ text: v, allowStoreHqFallback: false });
                  if (det) setAreaZone(det);
                }
              }}
              style={{ resize: 'vertical' }}
            />
          </div>

          {showMapPin && (
            <div style={{ marginBottom: 10 }}>
              <OrderLocationPinPicker
                latitude={pinCoords?.latitude ?? null}
                longitude={pinCoords?.longitude ?? null}
                addressText={address}
                onChange={(pt) => {
                  setPinCoords({ latitude: pt.latitude, longitude: pt.longitude, selectionSource: pt.selectionSource });
                  if (pt.area && !areaManuallySet) setAreaZone(pt.area);
                }}
              />
            </div>
          )}

          <div className="form-row">
            <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Activated Area</span>
              {areaZone && !areaManuallySet && (
                <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ck-accent-2)', background: 'var(--ck-accent-soft)', padding: '1px 7px', borderRadius: 99, border: '1px solid var(--ck-accent-border)' }}>
                  Auto: {areaZone}
                </span>
              )}
            </label>
            <select
              className="form-input"
              value={areaZone}
              onChange={(e) => {
                setAreaZone(e.target.value);
                setAreaManuallySet(Boolean(e.target.value));
              }}
            >
              <option value="">Auto-detect from address / pin</option>
              {ALL_AREA_NAMES.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </div>

          {/* Membership Auto-Detection Pill + Clean Override */}
          <div
            style={{
              borderRadius: 10,
              border: subscriptionLinked || hasAndesPass ? '1.5px solid var(--ck-accent)' : '1px solid var(--ck-border-strong)',
              background: subscriptionLinked || hasAndesPass ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
              padding: '8px 10px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Crown size={14} style={{ color: 'var(--ck-accent-2)' }} />
                {subscriptionLinked && (
                  <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ck-accent-2)', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', padding: '2px 8px', borderRadius: 99 }}>
                    Sub: {subscriptionPlanLabel || 'Active'} {passCovered ? '(₹0)' : ''}
                  </span>
                )}
                {hasAndesPass && (
                  <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ck-violet)', background: 'var(--ck-violet-soft)', border: '1px solid var(--ck-violet-border)', padding: '2px 8px', borderRadius: 99 }}>
                    {passPlanLabel}
                  </span>
                )}
                {!subscriptionLinked && !hasAndesPass && (
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ck-text-dim)' }}>
                    {phoneLookupState === 'found_customer' || phoneLookupState === 'none'
                      ? 'No active subscription or pass'
                      : 'Membership auto-checks by phone'}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowMembershipOverride((v) => !v)}
                style={{
                  padding: '3px 9px',
                  borderRadius: 7,
                  border: '1px solid var(--ck-accent-border)',
                  background: 'var(--ck-surface)',
                  color: 'var(--ck-accent-2)',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {showMembershipOverride ? 'Hide' : 'Override'}
              </button>
            </div>

            {showMembershipOverride && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={passCovered}
                      onChange={(e) => {
                        setPassCovered(e.target.checked);
                        if (e.target.checked) {
                          setSubscriptionLinked(true);
                          if (customTotal === '') setCustomTotal('0');
                        }
                      }}
                    />
                    Monthly Subscription
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--ck-text)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={hasAndesPass}
                      onChange={(e) => setHasAndesPass(e.target.checked)}
                    />
                    Andes Pass
                  </label>
                </div>
                {subscriptionLinked && (
                  <div className="form-row two-col" style={{ margin: 0 }}>
                    <input
                      className="form-input"
                      placeholder="Subscription ID"
                      value={subscriptionId}
                      onChange={(e) => {
                        setSubscriptionId(e.target.value);
                        if (!subscriptionPlanId) setSubscriptionPlanId(e.target.value);
                      }}
                    />
                    <input
                      className="form-input"
                      placeholder="Plan Label"
                      value={subscriptionPlanLabel}
                      onChange={(e) => setSubscriptionPlanLabel(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 3. Link Jute Bag(s) Now (Optional 1-step Create & Link) */}
        <div style={{ marginBottom: 16, borderBottom: '1px solid var(--ck-border)', paddingBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Package size={15} style={{ color: 'var(--ck-accent-2)' }} />
              <span>Link Jute Bag(s) Now</span>
            </h4>
            <span
              style={{
                padding: '2px 8px',
                borderRadius: 99,
                background: 'var(--ck-accent-soft)',
                border: '1px solid var(--ck-accent-border)',
                color: 'var(--ck-accent-2)',
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {loadingBags ? 'Loading...' : `${freeBagsList.length} Free Bags`}
            </span>
          </div>

          {/* Direct bag QR / code input — auto-adds on exact match */}
          <div style={{ position: 'relative', marginBottom: 8 }}>
            <QrCode size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ck-accent-2)', pointerEvents: 'none' }} />
            <input
              ref={bagScanInputRef}
              className="form-input"
              style={{ paddingLeft: 32, paddingRight: 36, fontFamily: 'monospace', fontWeight: 700, background: 'var(--ck-surface-2)', borderColor: 'var(--ck-accent-border)', textTransform: 'uppercase' }}
              placeholder="Scan or type bag code (e.g. XQN2)"
              value={bagScanInput}
              onChange={(e) => {
                const v = e.target.value;
                setBagScanInput(v);
                setBagPickerFilter(v);
                setBagScanFeedback(null);
                tryDirectBagAttach(v, false);
              }}
              onKeyDown={handleBagScanKeyDown}
            />
            <button
              type="button"
              onClick={() => tryDirectBagAttach(bagScanInput, true)}
              title="Add bag"
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                border: '1px solid var(--ck-accent-border)',
                background: 'var(--ck-accent-soft)',
                color: 'var(--ck-accent-2)',
                borderRadius: 6,
                padding: '4px 6px',
                cursor: 'pointer',
              }}
            >
              <Plus size={13} />
            </button>
          </div>

          {bagScanFeedback && (
            <div
              style={{
                marginBottom: 8,
                padding: '6px 10px',
                borderRadius: 8,
                fontSize: 11.5,
                fontWeight: 700,
                background: bagScanFeedback.tone === 'rose' ? 'var(--ck-danger-soft)' : 'var(--ck-accent-soft)',
                color: bagScanFeedback.tone === 'rose' ? 'var(--ck-danger)' : 'var(--ck-accent-2)',
                border: `1px solid ${bagScanFeedback.tone === 'rose' ? 'var(--ck-danger-border)' : 'var(--ck-accent-border)'}`,
              }}
            >
              {bagScanFeedback.text}
            </div>
          )}

          {/* Quick Free Bag Selector */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', maxHeight: 92, overflowY: 'auto', padding: 6, background: 'var(--ck-surface-2)', borderRadius: 8, border: '1px solid var(--ck-border)', marginBottom: 10 }}>
            {filteredFreeBags.length === 0 ? (
              <span style={{ fontSize: 11.5, color: 'var(--ck-text-muted)', padding: 2 }}>
                {loadingBags ? 'Loading free bags...' : 'No matching free bags available.'}
              </span>
            ) : (
              filteredFreeBags.slice(0, 30).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => handleAddBagObj(b)}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 7,
                    border: '1px solid var(--ck-accent-border)',
                    background: 'var(--ck-surface)',
                    color: 'var(--ck-accent-2)',
                    fontFamily: 'monospace',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  + {bagDisplayCode(b)}
                </button>
              ))
            )}
          </div>

          {/* Attached Bags List */}
          {selectedBags.map((sb, idx) => (
            <div
              key={sb.bagId}
              style={{
                background: 'var(--ck-accent-soft)',
                border: '1px solid var(--ck-accent-border)',
                borderRadius: 10,
                padding: 10,
                marginBottom: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      padding: '3px 9px',
                      borderRadius: 7,
                      background: 'var(--ck-surface)',
                      border: '1px solid var(--ck-accent-border)',
                      color: 'var(--ck-accent-2)',
                      fontFamily: 'monospace',
                      fontWeight: 900,
                      fontSize: 12.5,
                    }}
                  >
                    {sb.bagCode}
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                    Linked Bag #{idx + 1}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => removeLinkedBag(sb.bagId)}
                  style={{ border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface)', borderRadius: 6, padding: '4px 6px', color: 'var(--ck-text-dim)', cursor: 'pointer' }}
                  title="Unlink this bag"
                >
                  <X size={13} />
                </button>
              </div>

              <div className="form-row two-col" style={{ marginBottom: 8 }}>
                <div>
                  <label className="form-label" style={{ fontSize: 10.5 }}>Bag Service</label>
                  <input
                    className="form-input"
                    value={sb.service}
                    onChange={(e) => updateLinkedBag(idx, 'service', e.target.value)}
                    placeholder="e.g. Wash & Fold"
                  />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: 10.5 }}>Workflow Lane</label>
                  <select
                    className="form-input"
                    value={sb.lane}
                    onChange={(e) => updateLinkedBag(idx, 'lane', e.target.value)}
                  >
                    {WORKFLOW_LANES.map((ln) => (
                      <option key={ln.id} value={ln.id}>
                        {ln.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-row two-col" style={{ margin: 0 }}>
                <div>
                  <label className="form-label" style={{ fontSize: 10.5 }}>Rack (Optional)</label>
                  <select
                    className="form-input"
                    value={sb.slotId}
                    onChange={(e) => updateLinkedBag(idx, 'slotId', e.target.value)}
                  >
                    <option value="">Store Intake (No rack yet)</option>
                    {availableSlots.map((sl) => {
                      const used = Array.isArray(sl.bagIds) ? sl.bagIds.length : Number(sl.usedUnits || 0);
                      return (
                        <option key={sl.slotId} value={sl.slotId}>
                          {sl.slotId} ({used}/{sl.capacity ?? 1} used)
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: 10.5 }}>Clothes in This Bag (Optional)</label>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    placeholder="e.g. 12 pcs"
                    value={sb.clothCount}
                    onChange={(e) => updateLinkedBag(idx, 'clothCount', e.target.value)}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* 4. Services & Quantities */}
        <div style={{ marginBottom: 16, borderBottom: '1px solid var(--ck-border)', paddingBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={15} style={{ color: 'var(--ck-accent-2)' }} />
              <span>Services</span>
            </h4>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {[
              ['Wash & Fold', 'wash_fold', 59, true],
              ['Wash & Iron', 'wash_iron', 89, true],
              ['Dry Cleaning', 'dry_clean', 49, false],
              ['Only Iron', 'iron', 10, false],
              ['Shoes & Bags', 'shoes', 199, false],
            ].map(([name, grp, rate, isKg]) => (
              <button
                key={name}
                type="button"
                className="chip"
                style={{ fontSize: 11.5, fontWeight: 700 }}
                onClick={() => addQuickService(name, grp, rate, isKg)}
              >
                + {name}
              </button>
            ))}
          </div>

          {lines.length === 0 && (
            <div style={{ padding: '12px', borderRadius: 8, border: '1px dashed var(--ck-accent-border)', background: 'var(--ck-accent-soft)', color: 'var(--ck-accent-2)', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>
              Pick a service above to start building the order.
            </div>
          )}

          <div className="b2c-metrics-grid" style={{ marginBottom: 12, background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border)', padding: 8, borderRadius: 8 }}>
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val">{totalKg > 0 ? fmtKg(totalKg) : '0 kg'}</span>
              <span className="b2c-metric-lbl">Total Weight</span>
            </div>
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val">{totalClothes} pcs</span>
              <span className="b2c-metric-lbl">Total Clothes</span>
            </div>
            <div className="b2c-metric-cell">
              <span className="b2c-metric-val b2c-price-highlight">₹{finalAmount}</span>
              <span className="b2c-metric-lbl">{passCovered ? 'Pass / Extra' : 'Total Bill'}</span>
            </div>
          </div>

          {lines.map((l, i) => (
            <div key={i} style={{ background: 'var(--ck-surface-2)', padding: '10px 12px', borderRadius: 8, marginBottom: 8, border: '1px solid var(--ck-border)' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                <select
                  className="form-input"
                  style={{ flex: 1, fontWeight: 600 }}
                  value={l.name}
                  onChange={(e) => updateLine(i, 'name', e.target.value)}
                >
                  {serviceOptions.map((opt, idx) => {
                    const dupSameWash = lines.some((ol, oIdx) => oIdx !== i && isWashGroup(ol.group) && ol.group === opt.group);
                    return (
                      <option key={idx} value={opt.name} disabled={dupSameWash}>
                        {opt.name} ({groupLabel[opt.group] || opt.group}) — ₹{opt.rate}{opt.isKg ? '/kg' : '/pc'}
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  className="btn-danger-ghost"
                  onClick={() => removeLine(i)}
                  title="Remove service line"
                  style={{ padding: 6, background: 'var(--ck-danger-soft)', border: '1px solid var(--ck-danger-border)', borderRadius: 6, cursor: 'pointer', color: 'var(--ck-danger)' }}
                >
                  <Trash2 size={15} />
                </button>
              </div>

              <div className="form-row two-col" style={{ margin: 0 }}>
                <div>
                  <label className="form-label" style={{ fontSize: 11 }}>
                    {isKgGroup(l.group) ? 'Weight in KG' : 'Weight (kg, optional)'}
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="e.g. 3.5"
                    value={l.kg}
                    onChange={(e) => updateLine(i, 'kg', e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label" style={{ fontSize: 11 }}>Clothes Count (pcs) *</label>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    placeholder="e.g. 8"
                    value={l.qty}
                    onChange={(e) => updateLine(i, 'qty', e.target.value)}
                  />
                </div>
              </div>
            </div>
          ))}

          <button
            type="button"
            className="chip"
            style={{ marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={addLine}
          >
            <Plus size={13} /> Add another service
          </button>

          <div className="b2c-price-calc-box" style={{ marginTop: 12 }}>
            <div className="b2c-price-calc-row">
              <span>Standard Per-Kg Rate:</span>
              <strong>₹{priceInfo.perKgRate}/kg</strong>
            </div>
            <div className="b2c-price-calc-row">
              <span>Calculated Services Subtotal:</span>
              <span>₹{priceInfo.subtotal}</span>
            </div>
            <div className="b2c-price-calc-total">
              <span>Calculated Order Bill:</span>
              <strong className="tabular" style={{ fontSize: 16, color: 'var(--ck-accent-2)' }}>₹{priceInfo.total}</strong>
            </div>
          </div>

          <div className="form-row" style={{ marginTop: 10, marginBottom: 0 }}>
            <label className="form-label">
              Custom Bill Override <span className="ops-muted">(Optional — leave blank for auto ₹{priceInfo.total})</span>
            </label>
            <input
              className="form-input"
              type="number"
              min="0"
              step="1"
              placeholder={`Auto: ₹${priceInfo.total}`}
              value={customTotal}
              onChange={(e) => setCustomTotal(e.target.value)}
            />
          </div>
        </div>

        {/* 5. Delivery & Rider Assignment */}
        <div style={{ marginBottom: 16, borderBottom: '1px solid var(--ck-border)', paddingBottom: 16 }}>
          <h4 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Bike size={15} style={{ color: 'var(--ck-violet)' }} />
            <span>Delivery &amp; Rider</span>
          </h4>

          <div style={{ background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', borderRadius: 8, padding: 12 }}>
            <div className="form-row two-col">
              <div>
                <label className="form-label">Delivery Date *</label>
                <input
                  className="form-input"
                  type="date"
                  required
                  value={dropDate}
                  onChange={(e) => setDropDate(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label">{orderChannelType === 'walk_in' ? 'Collection / Delivery Time' : 'Delivery Time'}</label>
                <select
                  className="form-input"
                  value={dropSlot}
                  onChange={(e) => setDropSlot(e.target.value)}
                >
                  {DELIVERY_SLOTS.map((s) => (
                    <option key={s} value={s}>{s === 'custom' ? 'Custom exact time' : s}</option>
                  ))}
                </select>
                {dropSlot === 'custom' && (
                  <input
                    className="form-input"
                    type="time"
                    value={customExactTime}
                    onChange={(e) => setCustomExactTime(e.target.value)}
                    style={{ marginTop: 6 }}
                  />
                )}
              </div>
            </div>

            {orderChannelType === 'walk_in' ? (
              <div style={{
                marginTop: 6,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--ck-surface-2)',
                border: '1px solid var(--ck-accent-border)',
                color: 'var(--ck-text)',
                fontSize: 12,
                fontWeight: 700,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}>
                <div>
                  Walk-in orders do not auto-assign a pickup rider. Choose whether the customer will collect from the store counter or need home delivery.
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isStorePickup}
                    onChange={(e) => setIsStorePickup(e.target.checked)}
                  />
                  Store Pickup (Customer collects from store, no rider needed)
                </label>
                {!isStorePickup && (
                  <div className="form-row" style={{ marginBottom: 0, marginTop: 4 }}>
                    <label className="form-label">Delivery Rider (optional)</label>
                    <select
                      className="form-input"
                      value={assignedRiderId}
                      onChange={(e) => setAssignedRiderId(e.target.value)}
                    >
                      <option value="">-- Assign rider later --</option>
                      {riders.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} {r.onDuty ? 'On Duty' : 'Off Duty'} {r.activeCount > 0 ? `(${r.activeCount} active)` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            ) : (
              <div className="form-row" style={{ marginBottom: 0 }}>
                <label className="form-label">Directly Assign to Rider</label>
                <select
                  className="form-input"
                  value={assignedRiderId}
                  onChange={(e) => setAssignedRiderId(e.target.value)}
                >
                  <option value="">-- No rider assigned (Assign later) --</option>
                  {riders.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} {r.onDuty ? 'On Duty' : 'Off Duty'} {r.activeCount > 0 ? `(${r.activeCount} active)` : ''}
                    </option>
                  ))}
                </select>
                {selectedRiderObj && (
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ck-accent-2)', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <CheckCircle2 size={13} />
                    <span>Assigned to <strong>{selectedRiderObj.name}</strong> as a Delivery Stop.</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 6. Payment Details */}
        <div style={{ marginBottom: 18 }}>
          <h4 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 700, color: 'var(--ck-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <CreditCard size={15} style={{ color: 'var(--ck-accent-2)' }} />
            <span>Payment Details</span>
          </h4>

          <div className="form-row">
            <label className="form-label">Payment Status</label>
            <div className="toggle-seg" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
              <button
                type="button"
                className={paymentStatus !== 'paid' ? 'on-no' : ''}
                onClick={() => setPaymentStatus('pending')}
              >
                Pending
              </button>
              <button
                type="button"
                className={paymentStatus === 'paid' ? 'on-yes' : ''}
                onClick={() => setPaymentStatus('paid')}
              >
                <CheckCircle2 size={14} /> Paid
              </button>
            </div>
          </div>

          <div className="form-row two-col">
            <div>
              <label className="form-label">Payment Method</label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                {PAYMENT_METHODS.map((m) => {
                  const active = paymentMethod === m.id;
                  const isCash = m.id === 'cash';
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setPaymentMethod(m.id);
                        setShowCashFallback(isCash);
                      }}
                      style={{
                        padding: '8px 6px',
                        borderRadius: 9,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        border: `1px solid ${active ? (isCash ? 'var(--ck-warn-border)' : 'var(--ck-accent)') : 'var(--ck-border-strong)'}`,
                        background: active ? (isCash ? 'var(--ck-warn-soft)' : 'var(--ck-accent-soft)') : 'var(--ck-surface-2)',
                        color: active ? (isCash ? 'var(--ck-warn)' : 'var(--ck-accent-2)') : 'var(--ck-text-dim)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {m.id === 'upi' ? 'UPI' : m.id === 'online' ? 'Online' : 'Cash (Fallback)'}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="form-label">Final Amount (₹)</label>
              <input
                className="form-input tabular"
                type="number"
                step="1"
                min="0"
                value={finalAmount}
                readOnly
                style={{ background: 'var(--ck-surface-2)', fontWeight: 700, color: 'var(--ck-accent-2)' }}
              />
            </div>
          </div>

          {(showCashFallback || paymentMethod === 'cash') && paymentMethod === 'cash' && (
            <div
              className="form-row"
              style={{
                marginBottom: 10,
                padding: '8px 11px',
                borderRadius: 9,
                border: '1px solid var(--ck-warn-border)',
                background: 'var(--ck-warn-soft)',
                color: 'var(--ck-warn)',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              Fallback option: use Cash only when UPI/Online isn&apos;t possible.
            </div>
          )}

          <div className="form-row" style={{ marginBottom: 10, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: 'var(--ck-violet)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isEmployeeOrder}
                onChange={(e) => setIsEmployeeOrder(e.target.checked)}
              />
              Employee Order (Low Priority)
            </label>
            {isEmployeeOrder && (
              <input
                className="form-input"
                style={{ flex: '1 1 180px', margin: 0 }}
                placeholder="Employee name (optional)"
                value={employeeName}
                onChange={(e) => setEmployeeName(e.target.value)}
              />
            )}
          </div>

          <div className="form-row" style={{ marginBottom: 0 }}>
            <label className="form-label">Order / Payment Notes</label>
            <input
              className="form-input"
              placeholder="Optional note"
              value={paymentNotes}
              onChange={(e) => setPaymentNotes(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div className="form-error" style={{ marginBottom: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        <button
          className="btn-primary"
          type="submit"
          disabled={saving}
          style={{ width: '100%', padding: '12px', fontSize: 15, fontWeight: 700 }}
        >
          {saving ? <Loader2 size={18} className="spin" /> : null}
          <span>
            {selectedBags.length > 0
              ? `Create & Link ${selectedBags.length} Bag${selectedBags.length > 1 ? 's' : ''} (₹${finalAmount})`
              : `Create Order (₹${finalAmount})`}
          </span>
        </button>
      </form>
    </Sheet>
  );
}
