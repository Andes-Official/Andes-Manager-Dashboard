import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search, X, Loader2, ClipboardList, Building2, Users, Bike, Package, Clock, ArrowRight, Edit3,
  Settings, SlidersHorizontal, LayoutDashboard, Truck, Grid3X3, AlertTriangle, AlertCircle,
  WashingMachine, Navigation, MapPin, Sun, Moon, Eye, EyeOff, Lock, ShieldAlert, KeyRound,
  QrCode, Plus, LogOut, Star, Footprints, Columns3, Store,
} from 'lucide-react';
import { searchEverythingInManager } from '../../firebase';
import VoiceSearchButton from '../ui/VoiceSearchButton';
import { getShortcutLabels } from '../../lib/platformShortcuts';
import { useOpsNavigation } from '../../context/OpsNavigationContext';
import { useConsolePreferences } from '../../context/ConsolePreferencesContext';
import { useScreenLock } from '../../context/ScreenLockContext';
import { useOverlayEscape } from '../../lib/overlayStack';
import { StatusPill } from '../ui';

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
  { id: 'commands', label: 'Settings & Nav', Icon: Settings },
  { id: 'orders', label: 'Orders', Icon: ClipboardList },
  { id: 'customers', label: 'Customers', Icon: Users },
  { id: 'bags', label: 'Bags', Icon: Package },
  { id: 'riders', label: 'Riders', Icon: Bike },
  { id: 'b2b', label: 'B2B', Icon: Building2 },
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
  // Unified Settings / Nav / Quick Actions props
  isOutlet = false,
  isAdmin = false,
  isDeveloper = false,
  canSwitchStores = false,
  canSeeDeletionReports = false,
  stores = [],
  activeStore = null,
  theme = 'dark',
  onNavigateTab,
  onOpenSettings,
  onToggleTheme,
  onSelectStore,
  onOpenCreateOrder,
  onOpenScanner,
  onOpenDeletionReports,
  onAddB2b,
  onSignOut,
}) {
  const opsNav = useOpsNavigation();
  const { showMetricFormulas, toggleMetricFormulas } = useConsolePreferences();
  const { isEnabled: isLockEnabled, lockNow } = useScreenLock();

  const [query, setQuery] = useState(() => String(initialQuery || ''));
  const [activeCat, setActiveCat] = useState('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState({ orders: [], b2b: [], customers: [], riders: [], bags: [] });
  const [history, setHistory] = useState(() => readHistory());
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const seqRef = useRef(0);
  const lastNavByPointerRef = useRef(false);
  const rowsRef = useRef({ b2cRows, b2bEntries });
  useEffect(() => { rowsRef.current = { b2cRows, b2bEntries }; }, [b2cRows, b2bEntries]);

  useEffect(() => {
    if (!open) return undefined;
    setQuery(String(initialQuery || ''));
    setActiveCat('all');
    setActiveIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open, initialQuery]);

  const trimmed = query.trim();

  // Instant client-side Settings, Navigation, Stores & Quick Actions
  const allCommands = useMemo(() => {
    const out = [];
    const nav = (tabId, subId) => {
      onNavigateTab?.(tabId, subId);
      onClose?.();
    };
    const openSet = (setTab) => {
      onOpenSettings?.(setTab);
      onClose?.();
    };

    // Quick Actions
    if (onOpenCreateOrder) {
      out.push({
        id: 'act:create-order',
        group: 'Quick Actions',
        label: 'Create Walk-In Order',
        meta: 'New order',
        keywords: 'create walk in order new counter drop off add order',
        Icon: Plus,
        onSelect: () => { onOpenCreateOrder(); onClose?.(); },
      });
    }
    if (onOpenScanner) {
      out.push({
        id: 'act:scanner',
        group: 'Quick Actions',
        label: 'Open Camera QR Scanner',
        meta: 'Scan bag QR',
        keywords: 'scan scanner camera qr barcode jute bag mobile',
        Icon: QrCode,
        onSelect: () => { onOpenScanner(); onClose?.(); },
      });
    }
    if (!isOutlet && onAddB2b) {
      out.push({
        id: 'act:add-b2b',
        group: 'Quick Actions',
        label: 'Add B2B Entry',
        meta: 'Commercial batch',
        keywords: 'add b2b hostel commercial batch new entry',
        Icon: Building2,
        onSelect: () => { onAddB2b(); onClose?.(); },
      });
    }

    // Settings & Preferences
    out.push(
      {
        id: 'set:print',
        group: 'Settings & Preferences',
        label: 'Print Settings (QR Sticker Size)',
        meta: '60×60 mm default',
        keywords: 'settings print qr sticker size label thermal 60x60 margin roll printer',
        Icon: SlidersHorizontal,
        onSelect: () => openSet('print'),
      },
      {
        id: 'set:prefs',
        group: 'Settings & Preferences',
        label: 'Preferences & Shortcuts',
        meta: 'Settings',
        keywords: 'settings preferences theme appearance shortcuts formula eyes display',
        Icon: Settings,
        onSelect: () => openSet('prefs'),
      },
      {
        id: 'set:lock',
        group: 'Settings & Preferences',
        label: 'Screen Lock & 4-Digit PIN',
        meta: isLockEnabled ? 'Enabled' : 'Set up PIN',
        keywords: 'settings screen lock pin security timeout inactivity auto lock',
        Icon: Lock,
        onSelect: () => openSet('lock'),
      },
      {
        id: 'set:theme',
        group: 'Settings & Preferences',
        label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        meta: theme === 'dark' ? 'Dark → Light' : 'Light → Dark',
        keywords: 'theme dark light mode appearance toggle color midnight gallery',
        Icon: theme === 'dark' ? Sun : Moon,
        onSelect: () => { onToggleTheme?.(); onClose?.(); },
      },
      {
        id: 'set:formulas',
        group: 'Settings & Preferences',
        label: showMetricFormulas ? 'Hide Metric Formula Eyes' : 'Show Metric Formula Eyes',
        meta: 'This session',
        keywords: 'formula eye calculation explain kpi metrics toggle',
        Icon: showMetricFormulas ? EyeOff : Eye,
        onSelect: () => { toggleMetricFormulas(); onClose?.(); },
      },
    );

    if (isLockEnabled) {
      out.push({
        id: 'set:lock-now',
        group: 'Settings & Preferences',
        label: 'Lock Screen Now',
        meta: 'Immediate lock',
        keywords: 'lock screen now security pin',
        Icon: Lock,
        onSelect: () => { onClose?.(); lockNow('manual'); },
      });
    }
    if (isAdmin) {
      out.push({
        id: 'set:password',
        group: 'Settings & Preferences',
        label: 'Change Password & Sessions',
        meta: 'Admin security',
        keywords: 'settings password change security sign out sessions admin',
        Icon: KeyRound,
        onSelect: () => openSet('password'),
      });
    }
    if (isDeveloper) {
      out.push({
        id: 'set:maps',
        group: 'Settings & Preferences',
        label: 'Maps & API Key Settings',
        meta: 'Developer only',
        keywords: 'settings maps google api key esri live tracking developer',
        Icon: MapPin,
        onSelect: () => openSet('maps'),
      });
    }
    if (canSeeDeletionReports && onOpenDeletionReports) {
      out.push({
        id: 'set:deletions',
        group: 'Settings & Preferences',
        label: 'Deletion Reports & Restore',
        meta: 'Audit trail',
        keywords: 'deletion reports deleted restore audit log archive admin',
        Icon: ShieldAlert,
        onSelect: () => { onOpenDeletionReports(); onClose?.(); },
      });
    }
    if (onSignOut) {
      out.push({
        id: 'set:signout',
        group: 'Settings & Preferences',
        label: 'Sign Out',
        meta: 'Account',
        keywords: 'sign out logout exit account',
        Icon: LogOut,
        onSelect: () => { onSignOut(); onClose?.(); },
      });
    }

    // Navigation
    if (isOutlet) {
      out.push(
        { id: 'nav:outlet_overview', group: 'Navigate', label: 'Outlet Overview & Intake', meta: 'Outlet', keywords: 'outlet overview intake counter', Icon: LayoutDashboard, onSelect: () => nav('outlet_overview') },
        { id: 'nav:outlet_orders', group: 'Navigate', label: 'Outlet Orders', meta: 'Outlet', keywords: 'outlet orders list', Icon: ClipboardList, onSelect: () => nav('outlet_orders') },
        { id: 'nav:outlet_transfers', group: 'Navigate', label: 'Kothrud Transfers', meta: 'Outlet', keywords: 'kothrud transfer batches shuttle', Icon: Truck, onSelect: () => nav('outlet_transfers') },
        { id: 'nav:outlet_shelf', group: 'Navigate', label: 'Pickup Shelf (S-01 – S-20)', meta: 'Outlet', keywords: 'pickup shelf rack handoff', Icon: Package, onSelect: () => nav('outlet_shelf') },
        { id: 'nav:outlet_issues', group: 'Navigate', label: 'Outlet Issues', meta: 'Outlet', keywords: 'outlet issues complaints', Icon: AlertCircle, onSelect: () => nav('outlet_issues') },
        { id: 'nav:outlet_team', group: 'Navigate', label: 'Counter Team', meta: 'Outlet', keywords: 'counter team staff shifts', Icon: Users, onSelect: () => nav('outlet_team') },
      );
    } else {
      out.push(
        { id: 'nav:overview', group: 'Navigate', label: 'Overview', meta: 'Dark Store', keywords: 'overview dashboard home kpi pipeline revenue', Icon: LayoutDashboard, onSelect: () => nav('overview') },
        { id: 'nav:orders_all', group: 'Navigate', label: 'All Orders', meta: 'Orders', keywords: 'all orders list search reconciliation ledger', Icon: ClipboardList, onSelect: () => nav('orders', 'all') },
        { id: 'nav:orders_placed', group: 'Navigate', label: 'Orders Placed', meta: 'Orders', keywords: 'orders placed new pending verification', Icon: ClipboardList, onSelect: () => nav('orders', 'placed') },
        { id: 'nav:orders_pickedup', group: 'Navigate', label: 'Orders Picked Up', meta: 'Orders', keywords: 'picked up store processing received', Icon: ClipboardList, onSelect: () => nav('orders', 'pickedup') },
        { id: 'nav:orders_delivered', group: 'Navigate', label: 'Orders Delivered', meta: 'Orders', keywords: 'delivered completed closed orders', Icon: ClipboardList, onSelect: () => nav('orders', 'delivered') },
        { id: 'nav:orders_walkins', group: 'Navigate', label: 'Walk-In Orders', meta: 'Orders', keywords: 'walk in walkin counter self pickup orders', Icon: Store, onSelect: () => nav('orders', 'walkins') },
        { id: 'nav:orders_subs', group: 'Navigate', label: 'Subscription Orders', meta: 'Orders', keywords: 'subscription orders monthly plan redemptions', Icon: Users, onSelect: () => nav('orders', 'sub_orders') },
        { id: 'nav:subscribers', group: 'Navigate', label: 'Subscribers (Monthly Plans)', meta: 'Orders', keywords: 'subscribers monthly plans plus premium society', Icon: Users, onSelect: () => nav('orders', 'subscribers:subscriptions') },
        { id: 'nav:andes_pass', group: 'Navigate', label: 'Andes Pass Holders', meta: 'Orders', keywords: 'andes pass perks vip holders pass members', Icon: Star, onSelect: () => nav('orders', 'subscribers:andes_pass') },
        { id: 'nav:dispatch', group: 'Navigate', label: 'Dispatch Board', meta: 'Dark Store', keywords: 'dispatch pickup delivery riders today delayed walk-in', Icon: Truck, onSelect: () => nav('dispatch') },
        { id: 'nav:floor', group: 'Navigate', label: 'Floor Map & Racks', meta: 'Floor & Bags', keywords: 'floor map racks slots cr1 cr2 shelves kothrud', Icon: Grid3X3, onSelect: () => nav('floor', 'floor') },
        { id: 'nav:priority', group: 'Navigate', label: 'Priority Queue', meta: 'Floor & Bags', keywords: 'priority queue stale sla pinned bags', Icon: Star, onSelect: () => nav('floor', 'priority') },
        { id: 'nav:bags', group: 'Navigate', label: 'Jute Bags & QR Stickers', meta: 'Floor & Bags', keywords: 'jute bags stickers qr print create batch legacy', Icon: Package, onSelect: () => nav('floor', 'bags') },
        { id: 'nav:scan', group: 'Navigate', label: 'Scan / Lookup Bag', meta: 'Floor & Bags', keywords: 'scan lookup bag dossier qr barcode', Icon: QrCode, onSelect: () => nav('floor', 'scan') },
        { id: 'nav:footwear', group: 'Navigate', label: 'Footwear & Bags (2-Day SLA)', meta: 'Floor & Bags', keywords: 'footwear shoes sneakers bags sun dry 48h', Icon: Footprints, onSelect: () => nav('floor', 'footwear') },
        { id: 'nav:delays', group: 'Navigate', label: 'Delayed Orders & Customer Delayed', meta: 'Delays & Issues', keywords: 'delayed customer delayed overdue p0 reschedule walkin', Icon: AlertTriangle, onSelect: () => nav('delays_issues', 'delays') },
        { id: 'nav:issues', group: 'Navigate', label: 'Operations Issues', meta: 'Delays & Issues', keywords: 'issues complaints damage missing report', Icon: AlertCircle, onSelect: () => nav('delays_issues', 'issues') },
        { id: 'nav:live_board', group: 'Navigate', label: 'Live Activity Board', meta: 'Team & Live', keywords: 'live activity board trello workers riders events', Icon: Columns3, onSelect: () => nav('team_live', 'live_board') },
        { id: 'nav:ops', group: 'Navigate', label: 'Workers & Shifts', meta: 'Team & Live', keywords: 'workers shifts attendance break pin machines complaints', Icon: WashingMachine, onSelect: () => nav('team_live', 'ops') },
        { id: 'nav:riders', group: 'Navigate', label: 'Riders Fleet', meta: 'Team & Live', keywords: 'riders fleet password shifts areas assign cap', Icon: Navigation, onSelect: () => nav('team_live', 'riders') },
        { id: 'nav:live_map', group: 'Navigate', label: 'Live Team Map', meta: 'Team & Live', keywords: 'live map gps tracking esri riders locations', Icon: MapPin, onSelect: () => nav('team_live', 'live_map') },
        { id: 'nav:b2b', group: 'Navigate', label: 'B2B Batches & Hostels', meta: 'Dark Store', keywords: 'b2b hostels commercial zolo one8 hostel 99 meera aaalay tally', Icon: Building2, onSelect: () => nav('b2b') },
      );
    }

    // Store Switcher
    if (canSwitchStores && stores.length > 0 && onSelectStore) {
      stores.forEach((st) => {
        const isCurrent = activeStore?.id === st.id;
        out.push({
          id: `store:${st.id}`,
          group: 'Switch Store',
          label: `Switch to ${st.shortLabel || st.name}`,
          meta: isCurrent ? 'Active' : st.storeType === 'outlet' ? 'Outlet' : 'Dark Store',
          keywords: `switch store location ${st.id} ${st.name || ''} ${st.shortLabel || ''} ${st.storeType || ''}`,
          Icon: Store,
          onSelect: () => { onSelectStore(st.id); onClose?.(); },
        });
      });
    }

    return out;
  }, [
    isOutlet, isAdmin, isDeveloper, canSwitchStores, canSeeDeletionReports,
    stores, activeStore?.id, theme, isLockEnabled, showMetricFormulas,
    toggleMetricFormulas, lockNow, onNavigateTab, onOpenSettings, onToggleTheme,
    onSelectStore, onOpenCreateOrder, onOpenScanner, onOpenDeletionReports, onAddB2b, onSignOut, onClose,
  ]);

  const matchedCommands = useMemo(() => {
    if (!trimmed) {
      // Show curated top shortcuts when query is empty
      const curatedIds = new Set([
        'set:print', 'set:theme', 'set:lock', 'act:create-order', 'act:scanner',
        'nav:dispatch', 'nav:subscribers', 'nav:andes_pass', 'nav:bags', 'nav:ops', 'nav:b2b',
      ]);
      return allCommands.filter((c) => curatedIds.has(c.id));
    }
    const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    return allCommands.filter((c) => {
      const hay = `${c.label} ${c.meta} ${c.group} ${c.keywords}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });
  }, [allCommands, trimmed]);

  // Async DB search (orders, b2b, customers, riders, bags)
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
        const res = await searchEverythingInManager(trimmed, rowsRef.current);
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
    }, 280);

    return () => window.clearTimeout(timer);
  }, [open, trimmed]);

  const counts = useMemo(() => ({
    commands: matchedCommands.length,
    orders: results.orders.length,
    b2b: results.b2b.length,
    customers: results.customers.length,
    riders: results.riders.length,
    bags: results.bags.length,
    all: matchedCommands.length + results.orders.length + results.b2b.length + results.customers.length + results.riders.length + results.bags.length,
  }), [matchedCommands.length, results]);

  const showSection = (id) => activeCat === 'all' || activeCat === id;

  const pickOrder = (o) => {
    if (onSelectOrder) onSelectOrder(o);
    else opsNav.openOrderInAllOrders(o?.id || o);
    onClose?.();
  };
  const pickB2b = (e) => { onSelectB2b?.(e); onClose?.(); };
  const pickCustomer = (c) => {
    if (onSelectCustomer) onSelectCustomer(c);
    else opsNav.openCustomer(c);
    onClose?.();
  };
  const pickRider = (r) => {
    if (onSelectRider) onSelectRider(r);
    else opsNav.openRider(r);
    onClose?.();
  };
  const pickBag = (b) => {
    if (onSelectBag) onSelectBag(b);
    else opsNav.openBag(b);
    onClose?.();
  };

  // Flat list of selectable actions for full keyboard navigation (↑↓ + Enter)
  const flatActions = useMemo(() => {
    const out = [];
    if (showSection('commands')) matchedCommands.forEach((c) => out.push({ key: c.id, run: c.onSelect }));
    if (showSection('orders')) results.orders.forEach((o) => out.push({ key: `go-${o.id}`, run: () => pickOrder(o) }));
    if (showSection('b2b')) results.b2b.forEach((e) => out.push({ key: `gb-${e.id}`, run: () => pickB2b(e) }));
    if (showSection('customers')) results.customers.forEach((c, idx) => out.push({ key: `gc-${c.uid || idx}`, run: () => pickCustomer(c) }));
    if (showSection('riders')) results.riders.forEach((r) => out.push({ key: `gr-${r.id}`, run: () => pickRider(r) }));
    if (showSection('bags')) results.bags.forEach((b) => out.push({ key: `gbag-${b.id}`, run: () => pickBag(b) }));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCat, matchedCommands, results]);

  const flatIndexMap = useMemo(() => {
    const m = new Map();
    flatActions.forEach((item, i) => m.set(item.key, i));
    return m;
  }, [flatActions]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, activeCat]);

  useEffect(() => {
    if (!open) return;
    if (lastNavByPointerRef.current) {
      lastNavByPointerRef.current = false;
      return;
    }
    const el = listRef.current?.querySelector(`[data-gidx="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useOverlayEscape(open, () => onClose?.());

  useEffect(() => {
    if (!open) return undefined;
    const onWinKeyDown = (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (flatActions.length ? (i + 1) % flatActions.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (flatActions.length ? (i - 1 + flatActions.length) % flatActions.length : 0));
      } else if (e.key === 'Enter' && flatActions[activeIndex]) {
        const tag = String(document.activeElement?.tagName || '').toLowerCase();
        if (tag === 'button' && document.activeElement !== e.target) return;
        e.preventDefault();
        flatActions[activeIndex].run();
      }
    };
    window.addEventListener('keydown', onWinKeyDown);
    return () => window.removeEventListener('keydown', onWinKeyDown);
  }, [open, flatActions, activeIndex]);

  if (!open || typeof document === 'undefined') return null;

  const shortcuts = getShortcutLabels();

  const rowBtnStyle = (isActive) => ({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    width: '100%',
    padding: '9px 11px',
    borderRadius: 10,
    border: `1px solid ${isActive ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
    background: isActive ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
    cursor: 'pointer',
    textAlign: 'left',
    color: 'var(--ck-text)',
    transition: 'background 110ms var(--ck-ease), border-color 110ms var(--ck-ease)',
  });

  const sectionHeadStyle = {
    fontSize: 10.5,
    fontWeight: 700,
    color: 'var(--ck-text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    marginBottom: 6,
    display: 'flex',
    alignItems: 'center',
    gap: 5,
  };

  return createPortal(
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9600,
        background: 'var(--ck-backdrop)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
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
        aria-label="Global search and commands"
        style={{
          width: '100%',
          maxWidth: 680,
          maxHeight: '86vh',
          background: 'var(--ck-surface)',
          color: 'var(--ck-text)',
          borderRadius: 16,
          boxShadow: 'var(--ck-sheen), var(--ck-shadow-lg)',
          border: '1px solid var(--ck-border-strong)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Top Input */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '13px 15px', borderBottom: '1px solid var(--ck-border)' }}>
          {loading ? (
            <Loader2 size={17} className="spin" style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
          ) : (
            <Search size={17} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search orders, customers, bags, settings, pages, or actions…"
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              fontSize: 14,
              fontWeight: 500,
              color: 'var(--ck-text)',
              background: 'transparent',
            }}
          />
          <VoiceSearchButton
            onResult={(spoken) => {
              setQuery(spoken);
              inputRef.current?.focus();
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(''); inputRef.current?.focus(); }}
              className="ck-btn-secondary"
              style={{ borderRadius: 7, padding: '3px 8px', fontSize: 11.5 }}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="ck-icon-btn"
            style={{ width: 28, height: 28 }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Category Filter Pills */}
        <div style={{ display: 'flex', gap: 5, overflowX: 'auto', padding: '9px 13px', borderBottom: '1px solid var(--ck-border)', background: 'var(--ck-rail)' }}>
          {CATEGORIES.map(({ id, label }) => {
            const active = activeCat === id;
            const c = counts[id] ?? 0;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveCat(id)}
                className={active ? 'ck-btn-primary' : 'ck-btn-secondary'}
                style={{
                  whiteSpace: 'nowrap',
                  minHeight: 28,
                  padding: '0 10px',
                  fontSize: 11.5,
                  borderRadius: 999,
                  flexShrink: 0,
                  boxShadow: 'none',
                }}
              >
                {label} {(trimmed || id === 'commands') ? `(${c})` : ''}
              </button>
            );
          })}
        </div>

        {/* Results Body */}
        <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, background: 'var(--ck-canvas)' }}>
          {error && <div className="form-error" style={{ marginBottom: 10 }}>{error}</div>}

          {!trimmed ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {history.length > 0 && activeCat === 'all' && (
                <section>
                  <div style={sectionHeadStyle}>
                    <Clock size={12} /> Recent searches
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {history.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setQuery(item)}
                        className="ck-btn-secondary"
                        style={{ padding: '4px 10px', fontSize: 12, borderRadius: 999 }}
                      >
                        <Clock size={11} style={{ color: 'var(--ck-text-muted)' }} /> {item}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {showSection('commands') && matchedCommands.length > 0 && (
                <section>
                  <div style={sectionHeadStyle}>
                    <Settings size={12} /> Settings, Actions &amp; Navigation
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {matchedCommands.map((cmd) => {
                      const idx = flatIndexMap.get(cmd.id);
                      const isActive = idx === activeIndex;
                      const Icon = cmd.Icon;
                      return (
                        <button
                          key={cmd.id}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={cmd.onSelect}
                          style={rowBtnStyle(isActive)}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                            <span
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 7,
                                border: `1px solid ${isActive ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                                background: isActive ? 'var(--ck-surface)' : 'var(--ck-surface-2)',
                                color: isActive ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              <Icon size={14} />
                            </span>
                            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {cmd.label}
                            </span>
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--ck-text-muted)', flexShrink: 0 }}>{cmd.meta}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          ) : loading && counts.all === 0 ? (
            <div style={{ padding: '36px 12px', textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <Loader2 size={16} className="spin" /> Searching across settings, orders, B2B, customers, riders &amp; bags…
            </div>
          ) : counts.all === 0 ? (
            <div style={{ padding: '36px 12px', textAlign: 'center', color: 'var(--ck-text-dim)', fontSize: 13 }}>
              No matches found for <strong style={{ color: 'var(--ck-text)' }}>“{trimmed}”</strong>.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {showSection('commands') && matchedCommands.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-accent-2)' }}>
                    <Settings size={12} /> Settings, Pages &amp; Actions ({matchedCommands.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {matchedCommands.map((cmd) => {
                      const idx = flatIndexMap.get(cmd.id);
                      const isActive = idx === activeIndex;
                      const Icon = cmd.Icon;
                      return (
                        <button
                          key={cmd.id}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={cmd.onSelect}
                          style={rowBtnStyle(isActive)}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                            <span
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 7,
                                border: `1px solid ${isActive ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                                background: isActive ? 'var(--ck-surface)' : 'var(--ck-surface-2)',
                                color: isActive ? 'var(--ck-accent-2)' : 'var(--ck-text-dim)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              <Icon size={14} />
                            </span>
                            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ck-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {cmd.label}
                              </span>
                              <span style={{ fontSize: 10.5, color: 'var(--ck-text-muted)' }}>{cmd.group}</span>
                            </span>
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--ck-text-muted)', flexShrink: 0 }}>{cmd.meta}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('orders') && results.orders.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-accent-2)' }}>
                    <ClipboardList size={12} /> Orders ({results.orders.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {results.orders.map((o) => {
                      const idx = flatIndexMap.get(`go-${o.id}`);
                      const isActive = idx === activeIndex;
                      const ordNum = o.globalOrderNumber ? `#${o.globalOrderNumber}` : `#${String(o.id || '').slice(-6).toUpperCase()}`;
                      const name = o.userName || o.customerName || o.name || 'Customer';
                      const phone = o.userMobile || o.phoneNumber || o.mobile || '';
                      const amt = Number(o.totalCost ?? o.originalTotalCost ?? o.totalAmount ?? 0);
                      return (
                        <div
                          key={`go-${o.id}`}
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          style={{ ...rowBtnStyle(isActive), padding: 0, overflow: 'hidden' }}
                        >
                          <button
                            type="button"
                            onClick={() => pickOrder(o)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 10,
                              padding: '9px 0 9px 11px',
                              border: 'none',
                              background: 'transparent',
                              color: 'inherit',
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span className="tabular" style={{ fontWeight: 700, fontSize: 12, color: 'var(--ck-text)', background: 'var(--ck-surface-2)', border: '1px solid var(--ck-border-strong)', padding: '1px 6px', borderRadius: 5 }}>{ordNum}</span>
                                <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}>{name}</span>
                                {phone && <span className="tabular" style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{phone}</span>}
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {[o.status, o.area || o.areaZone, o.pickupDate || ''].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                              <div className="tabular" style={{ fontWeight: 700, fontSize: 13, color: 'var(--ck-text)' }}>₹{Math.round(amt)}</div>
                              <div style={{ fontSize: 10, color: 'var(--ck-text-muted)' }}>Details</div>
                            </div>
                          </button>
                          <div style={{ padding: '0 10px 0 6px', flexShrink: 0 }}>
                            <button
                              type="button"
                              title="Open in Order Editor"
                              aria-label={`Edit ${ordNum}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                opsNav.openOrderEditor(o.id);
                                onClose?.();
                              }}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 7,
                                border: '1px solid var(--ck-border-strong)',
                                background: 'var(--ck-surface-2)',
                                color: 'var(--ck-text-dim)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                              }}
                            >
                              <Edit3 size={12.5} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('customers') && results.customers.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-violet)' }}>
                    <Users size={12} /> Customers ({results.customers.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {results.customers.map((c, cIdx) => {
                      const key = `gc-${c.uid || cIdx}`;
                      const idx = flatIndexMap.get(key);
                      const isActive = idx === activeIndex;
                      const isPerksSub = String(c.subscriptionPlanId || '').toLowerCase().startsWith('andes_pass') || String(c.subscriptionPlanLabel || '').toLowerCase().includes('andes pass');
                      return (
                        <button
                          key={key}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={() => pickCustomer(c)}
                          style={rowBtnStyle(isActive)}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}>{c.name || 'Customer'}</span>
                              {c.hasActiveSub && !isPerksSub && (
                                <span style={{ fontSize: 10, fontWeight: 700, background: 'var(--ck-violet-soft)', border: '1px solid var(--ck-violet-border)', color: 'var(--ck-violet)', padding: '1px 6px', borderRadius: 999 }}>
                                  {c.subscriptionPlanLabel || 'Subscriber'}
                                </span>
                              )}
                              {(c.hasActivePass || (c.hasActiveSub && isPerksSub)) && (
                                <StatusPill tone="sky" size="xs" label="Andes Pass" />
                              )}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {[c.phone, c.email, c.address].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <ArrowRight size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('bags') && results.bags.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-warn)' }}>
                    <Package size={12} /> Jute Bags ({results.bags.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {results.bags.map((b) => {
                      const idx = flatIndexMap.get(`gbag-${b.id}`);
                      const isActive = idx === activeIndex;
                      const code = b.bagCode || b.bag_code || b.code || b.id;
                      const linkedOrderId = b.current_order_id || b.currentOrderId || '';
                      return (
                        <button
                          key={`gbag-${b.id}`}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={() => pickBag(b)}
                          style={rowBtnStyle(isActive)}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--ck-text)', fontFamily: 'ui-monospace, monospace' }}>{code}</div>
                            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                              {[b.status, b.current_rack || b.rack ? `Rack ${b.current_rack || b.rack}` : '', b.customer_name || b.customerName || '', linkedOrderId ? 'Linked' : 'Free'].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <ArrowRight size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('riders') && results.riders.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-ok)' }}>
                    <Bike size={12} /> Riders ({results.riders.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {results.riders.map((r) => {
                      const idx = flatIndexMap.get(`gr-${r.id}`);
                      const isActive = idx === activeIndex;
                      return (
                        <button
                          key={`gr-${r.id}`}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={() => pickRider(r)}
                          style={rowBtnStyle(isActive)}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}>{r.name || r.fullName || 'Rider'}</div>
                            <div style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                              {[r.phone || r.mobile || r.phoneNumber, r.area, r.status].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <ArrowRight size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showSection('b2b') && results.b2b.length > 0 && (
                <section>
                  <div style={{ ...sectionHeadStyle, color: 'var(--ck-accent-2)' }}>
                    <Building2 size={12} /> B2B ({results.b2b.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {results.b2b.map((e) => {
                      const idx = flatIndexMap.get(`gb-${e.id}`);
                      const isActive = idx === activeIndex;
                      return (
                        <button
                          key={`gb-${e.id}`}
                          type="button"
                          data-gidx={idx}
                          onMouseEnter={() => {
                            if (idx !== undefined) {
                              lastNavByPointerRef.current = true;
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={() => pickB2b(e)}
                          style={rowBtnStyle(isActive)}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ck-text)' }}>{e.client || e.clientName || e.hostel || e.propertyName || 'B2B Entry'}</div>
                            <div className="tabular" style={{ fontSize: 11, color: 'var(--ck-text-muted)', marginTop: 2 }}>
                              {[e.date, e.kg ? `${e.kg} kg` : '', e.clothes ? `${e.clothes} pcs` : '', e.status].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <ArrowRight size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 14px', borderTop: '1px solid var(--ck-border)', background: 'var(--ck-rail)', fontSize: 11, color: 'var(--ck-text-muted)' }}>
          <span>
            <kbd className="ck-kbd" style={{ marginRight: 4 }}>↑↓</kbd> Move · <kbd className="ck-kbd" style={{ marginLeft: 2, marginRight: 4 }}>↵</kbd> Open · <kbd className="ck-kbd" style={{ marginLeft: 2 }}>Esc</kbd>
          </span>
          <span>Shortcut: <strong style={{ color: 'var(--ck-text)' }}>{shortcuts.searchText}</strong></span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
