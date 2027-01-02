import React, { Suspense, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Plus, Loader2, Users, LogOut, LayoutDashboard, Building2, AlertCircle, AlertTriangle,
  Search, X, Clock, ShieldAlert, Settings, Download, Store, Grid3X3, Star,
  QrCode, Package, Footprints, WashingMachine, Columns3, Navigation, ClipboardList,
  MapPin, Truck, Lock, ChevronDown, Check, Sun, Moon, ArrowLeftRight, Menu,
  Eye, EyeOff, PanelLeftClose, PanelLeftOpen, HelpCircle,
} from 'lucide-react';
import AndesLogo from './components/AndesLogo';
import ConsoleNoticeHost from './components/ConsoleNoticeHost';
import { ConsoleNoticeProvider } from './context/ConsoleNoticeContext';
import { ConsolePreferencesProvider, useConsolePreferences } from './context/ConsolePreferencesContext';
import { OpsNavigationProvider } from './context/OpsNavigationContext';
import { ScreenLockProvider, useScreenLock } from './context/ScreenLockContext';
import { clearUserLockedFlag } from './lib/screenLock';
import { getShortcutLabels } from './lib/platformShortcuts';
import { stageOf, isSubscriptionRow } from './lib/orders';
import DeployUpdateBanner from './components/DeployUpdateBanner';
import VoiceSearchButton from './components/ui/VoiceSearchButton';
import PreviewEnvBadge from './components/PreviewEnvBadge';
import PwaStatusHost from './components/PwaStatusHost';
import { downloadDeletionReportCsv } from './lib/deletionReports';
import ErrorBoundary from './components/ErrorBoundary';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { isPortalPreviewHost } from './lib/portalEnv';
import { RangeBar, todayStr, rangeLabel } from './components/Ops/shared';
import useRangeData, { clearRangeCache } from './hooks/useDayData';
import { clearDispatchDayCache } from './hooks/useDispatchData';
import useLiveDelayData from './hooks/useLiveDelayData';
import { useAnimatedMount } from './hooks/useAnimatedMount';
import { clearAllLiveCollections } from './lib/liveCollections';
import { clearUnifiedSubscribersCache } from './lib/subscribersCache';
import { MANAGER_TAB_IMPORTERS, scheduleIdleManagerPrefetch } from './lib/tabPrefetch';
import { CockpitSkeleton, SlideOverDrawer, SlidingTabs, StatusPill, ActionMenu } from './components/ui';
import { hasOpenOverlays, isScreenLocked, useOverlayEscape } from './lib/overlayStack';
import {
  DEFAULT_STORES,
  firebaseConfig,
  fetchSubscribersAndPasses,
  readCachedSubscribersAndPasses,
  clearFirebaseSearchCaches,
  subscribeStores,
  subscribeHostels,
  subscribeB2bProperties,
  subscribeAuth,
  subscribeStaffSession,
  signIn,
  signOut,
  isAllowedUser,
  isManagerUser,
  resolveManagerAccess,
  auth,
  readMgrForcedLogoutNotice,
  setMgrForcedLogoutNotice,
  mgrRevokeReasonMessage,
} from './firebase';

// Lazy-load heavy tabs, charts, modals, and motion-powered lock screen so initial boot stays tiny.
const OverviewTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.overview);
const DeletionReportsModal = lazyWithRetry(() => import('./components/Ops/DeletionReportsModal'));
const ManagerSettingsModal = lazyWithRetry(() => import('./components/ManagerSettingsModal'));
const ManagerLogicGuideDrawer = lazyWithRetry(() => import('./components/Ops/ManagerLogicGuideDrawer'));
const ScreenLockOverlay = lazyWithRetry(() => import('./components/ScreenLockOverlay'));
const StoreViewHub = lazyWithRetry(MANAGER_TAB_IMPORTERS.floor);
const CameraQrScannerModal = lazyWithRetry(() => import('./components/StoreView/CameraQrScannerModal'));
const CreateWalkInOrderSheet = lazyWithRetry(() => import('./components/Ops/CreateWalkInOrderSheet'));
const InventoryTab = lazyWithRetry(() => import('./components/Inventory/InventoryTab'));
const B2CTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.b2c);
const AllOrdersTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.all_orders);
const DispatchBoardTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.dispatch);
const OrderWorkbenchTab = lazyWithRetry(() => import('./components/Ops/OrderWorkbenchTab'));
const DelayedOnHoldTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.delays);
const SubscribersTab = lazyWithRetry(() => import('./components/Ops/SubscribersTab'));
const B2BTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.b2b);
const IssuesTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.issues);
const RidersTab = lazyWithRetry(() => import('./components/Ops/RidersTab'));
const LiveTeamMapTab = lazyWithRetry(MANAGER_TAB_IMPORTERS.live_map);
const ArchiveTab = lazyWithRetry(() => import('./components/Ops/ArchiveTab'));
const GlobalSearchModal = lazyWithRetry(() => import('./components/Ops/GlobalSearchModal'));
const GlobalOrderDetailsHost = lazyWithRetry(() => import('./components/Ops/GlobalOrderDetailsHost'));
const CustomerDrawer = lazyWithRetry(() => import('./components/Ops/CustomerDrawer'));

// Outlet modules (Wave 2 Subagent B3 replaces stubs with full screens)
const OutletOverviewIntake = lazyWithRetry(MANAGER_TAB_IMPORTERS.outlet_overview);
const OutletOrdersTab = lazyWithRetry(() => import('./components/Outlet/OutletOrdersTab'));
const OutletTransfersTab = lazyWithRetry(() => import('./components/Outlet/OutletTransfersTab'));
const OutletPickupShelfTab = lazyWithRetry(() => import('./components/Outlet/OutletPickupShelfTab'));
const OutletIssuesTeamTab = lazyWithRetry(() => import('./components/Outlet/OutletIssuesTeamTab'));

const THEME_KEY = 'andes_mgr_theme';

// 7 unified Dark Store sidebar items
const DARK_STORE_TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, title: 'Operations Overview' },
  { id: 'orders', label: 'Orders', icon: ClipboardList, title: 'Orders & Reconciliation' },
  { id: 'dispatch', label: 'Dispatch', icon: Truck, title: 'Pickup & Delivery Dispatch' },
  { id: 'floor', label: 'Floor & Bags', icon: Grid3X3, title: 'Floor Map & Jute Bags' },
  { id: 'delays_issues', label: 'Delays & Issues', icon: AlertTriangle, title: 'Delays & Operations Issues' },
  { id: 'team_live', label: 'Team & Live', icon: Users, title: 'Team, Riders & Live Map' },
  { id: 'b2b', label: 'B2B', icon: Building2, title: 'B2B Batches & Hostels' },
];

// 6 unified Outlet sidebar items
const OUTLET_TABS = [
  { id: 'outlet_overview', label: 'Overview & Intake', icon: LayoutDashboard, title: 'Outlet Overview & Intake' },
  { id: 'outlet_orders', label: 'Outlet Orders', icon: ClipboardList, title: 'Outlet Orders' },
  { id: 'outlet_transfers', label: 'Kothrud Transfers', icon: ArrowLeftRight, title: 'Kothrud Transfer Batches' },
  { id: 'outlet_shelf', label: 'Pickup Shelf', icon: Package, title: 'Pickup Shelf (S-01 – S-20)' },
  { id: 'outlet_issues', label: 'Outlet Issues', icon: AlertCircle, title: 'Outlet Issues' },
  { id: 'outlet_team', label: 'Counter Team', icon: Users, title: 'Outlet Counter Team' },
];

const DARK_STORE_IDS = new Set(DARK_STORE_TABS.map((t) => t.id));
const OUTLET_IDS = new Set(OUTLET_TABS.map((t) => t.id));

const FLOOR_INNER_TABS = [
  { id: 'floor', label: 'Floor Map', icon: Grid3X3 },
  { id: 'priority', label: 'Priority Queue', icon: Star },
  { id: 'bags', label: 'Jute Bags & Stickers', icon: Package },
  { id: 'scan', label: 'Scan / Lookup Bag', icon: QrCode },
  { id: 'footwear', label: 'Footwear & Bags', icon: Footprints },
];
const FLOOR_SECTION_IDS = new Set(FLOOR_INNER_TABS.map((t) => t.id));

const TEAM_INNER_TABS = [
  { id: 'live_board', label: 'Live Activity', icon: Columns3 },
  { id: 'ops', label: 'Workers & Shifts', icon: WashingMachine },
  { id: 'riders', label: 'Riders', icon: Navigation },
  { id: 'live_map', label: 'Live Team Map', icon: MapPin },
];
const TEAM_SUB_IDS = new Set(TEAM_INNER_TABS.map((t) => t.id));

const DELAYS_INNER_TABS = [
  { id: 'delays', label: 'Delayed Orders', icon: AlertTriangle },
  { id: 'issues', label: 'Issues', icon: AlertCircle },
];

const B2C_STAGES = [
  { id: 'placed', label: 'Order placed' },
  { id: 'pickedup', label: 'Picked Up (Transit)' },
  { id: 'delivered', label: 'Delivered' },
];

const EMPTY_PERMISSIONS = {
  canDelete: false,
  canExportData: false,
  canEditDarkStore: false,
  canEditDarkStoreOrders: false,
  canManageWallets: false,
  canEditFloorLayout: false,
  canManageBagQrs: false,
  canEditWorkerPolicies: false,
  canResetWorkerPins: false,
  canManageQueuePolicy: false,
  canManageRiders: false,
  canManageStaff: false,
  canGlobalAutoAssign: false,
  canMassReassign: false,
  canViewRiderPasswords: false,
  canEditSecuritySettings: false,
  canEditApiKeys: false,
};

const FULL_ADMIN_PERMISSIONS = {
  canDelete: true,
  canExportData: true,
  canEditDarkStore: true,
  canEditDarkStoreOrders: true,
  canManageWallets: true,
  canEditFloorLayout: true,
  canManageBagQrs: true,
  canEditWorkerPolicies: true,
  canResetWorkerPins: true,
  canManageQueuePolicy: true,
  canManageRiders: true,
  canManageStaff: true,
  canGlobalAutoAssign: true,
  canMassReassign: true,
  canViewRiderPasswords: true,
  canEditSecuritySettings: true,
  canEditApiKeys: false, // Developer-only
};

const istDay = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

const SEARCH_HISTORY_KEY = 'andes_mgr_b2c_search_history_v1';
const RAIL_COLLAPSED_KEY = 'andes_mgr_rail_collapsed';
const MAX_SEARCH_HISTORY = 12;

function readInitialRailCollapsed() {
  try {
    return window.localStorage.getItem(RAIL_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function readInitialTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function readSearchHistory() {
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_SEARCH_HISTORY) : [];
  } catch {
    return [];
  }
}

function writeSearchHistory(list) {
  try {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, MAX_SEARCH_HISTORY)));
  } catch {
    // ignore storage quota errors
  }
}

/** Parse initial / popstate URL parameters, mapping legacy ?mode=store & old tab names seamlessly. */
function parseUrlState() {
  const today = todayStr();
  const fallback = {
    storeParam: '',
    tab: 'overview',
    ordersSub: 'all',
    delaysSub: 'delays',
    teamSub: 'live_board',
    sv: 'floor',
    rack: '',
    range: { from: today, to: today },
    stage: 'placed',
    filter: 'all',
    orderId: '',
  };
  try {
    const sp = new URLSearchParams(window.location.search);
    const legacyMode = sp.get('mode');
    const rawTab = String(sp.get('tab') || '').trim().toLowerCase().replace(/-/g, '_');
    const rawSv = sp.get('sv') || '';
    const rawSub = sp.get('sub') || '';
    const rawOrder = sp.get('order') || sp.get('orderId') || '';
    const fromParam = sp.get('from');
    const toParam = sp.get('to');
    const isoRe = /^\d{4}-\d{2}-\d{2}$/;
    const from = isoRe.test(fromParam || '') ? fromParam : today;
    const to = isoRe.test(toParam || '') && toParam >= from ? toParam : from;
    const stageParam = sp.get('stage') || 'placed';
    const filterParam = sp.get('filter') || 'all';

    let tab = fallback.tab;
    let ordersSub = ['placed', 'pickedup', 'delivered', 'walkins', 'collected', 'sub_orders', 'subscribers'].includes(rawSub) ? rawSub : 'all';
    const rawView = sp.get('view') || '';
    const subscribersView = rawView === 'andes_pass' ? 'andes_pass' : 'subscriptions';
    let delaysSub = rawSub === 'issues' ? 'issues' : 'delays';
    let teamSub = TEAM_SUB_IDS.has(rawSub) ? rawSub : 'live_board';
    let sv = FLOOR_SECTION_IDS.has(rawSv) ? rawSv : 'floor';

    if (legacyMode === 'store') {
      if (rawSv === 'live_board' || rawSv === 'ops' || rawSv === 'live_map') {
        tab = 'team_live';
        teamSub = rawSv;
      } else if (rawSv === 'orders') {
        tab = 'orders';
        ordersSub = 'all';
      } else {
        tab = 'floor';
        sv = FLOOR_SECTION_IDS.has(rawSv) ? rawSv : 'floor';
      }
    } else if (DARK_STORE_IDS.has(rawTab) || OUTLET_IDS.has(rawTab)) {
      tab = rawTab;
      if (rawTab === 'floor' && FLOOR_SECTION_IDS.has(rawSv)) sv = rawSv;
      if (rawTab === 'team_live' && TEAM_SUB_IDS.has(rawSv)) teamSub = rawSv;
    } else if (rawTab === 'all_orders') {
      tab = 'orders';
      ordersSub = 'all';
    } else if (rawTab === 'b2c') {
      tab = 'orders';
      if (stageParam === 'subscribers') ordersSub = 'subscribers';
      else if (stageParam.startsWith('sub-')) ordersSub = 'sub_orders';
      else if (stageParam === 'pickedup' || stageParam === 'delivered') ordersSub = stageParam;
      else ordersSub = 'placed';
    } else if (rawTab === 'order_editor') {
      tab = 'orders';
      ordersSub = 'all';
    } else if (rawTab === 'delayed_hold') {
      tab = 'delays_issues';
      delaysSub = 'delays';
    } else if (rawTab === 'issues') {
      tab = 'delays_issues';
      delaysSub = 'issues';
    } else if (rawTab === 'riders') {
      tab = 'team_live';
      teamSub = 'riders';
    } else if (rawTab === 'live_map') {
      tab = 'team_live';
      teamSub = 'live_map';
    } else if (rawTab === 'counter') {
      tab = 'outlet_overview';
    } else if (rawTab === 'inventory' || rawTab === 'archive') {
      tab = rawTab;
    }

    return {
      storeParam: sp.get('store') || '',
      tab,
      ordersSub,
      delaysSub,
      teamSub,
      sv,
      rack: sp.get('rack') || '',
      range: { from, to },
      stage: stageParam,
      filter: filterParam,
      orderId: rawOrder,
      subscribersView,
    };
  } catch {
    return fallback;
  }
}

/** Persistent B2C search bar with device search history and /all slash command. */
function B2cSearchBar({ value, onChange, loading, totalLoaded, onOpenGlobalSearch }) {
  const inputRef = useRef(null);
  const wrapRef = useRef(null);
  const shortcuts = getShortcutLabels();
  const [history, setHistory] = useState(() => readSearchHistory());
  const [openHistory, setOpenHistory] = useState(false);

  const saveQuery = (raw) => {
    const q = String(raw || '').trim();
    if (q.length < 2 || q.startsWith('/')) return;
    setHistory((prev) => {
      const next = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, MAX_SEARCH_HISTORY);
      writeSearchHistory(next);
      return next;
    });
  };

  const triggerGlobal = (seed = '') => {
    onChange('');
    setOpenHistory(false);
    onOpenGlobalSearch?.(String(seed || '').trim());
  };

  const handleInputChange = (nextVal) => {
    const slashAuto = String(nextVal || '').match(/^\/(all|everything|search|global)\s+(.*)$/i);
    if (slashAuto && onOpenGlobalSearch) {
      triggerGlobal(slashAuto[2]);
      return;
    }
    onChange(nextVal);
  };

  useEffect(() => {
    const q = String(value || '').trim();
    if (q.length < 2 || q.startsWith('/')) return undefined;
    const t = setTimeout(() => saveQuery(q), 1200);
    return () => clearTimeout(t);
  }, [value]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (isScreenLocked() || hasOpenOverlays()) return;
        const active = document.activeElement;
        const tag = String(active?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !active?.isContentEditable) {
          e.preventDefault();
          inputRef.current?.focus();
        }
      }
    };
    const onDocMouseDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpenHistory(false);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onDocMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onDocMouseDown);
    };
  }, []);

  const trimmedVal = String(value || '').trim();
  const isSlashInput = trimmedVal.startsWith('/');
  const slashRemainder = isSlashInput
    ? trimmedVal.replace(/^\/(?:(all|everything|search|global)\b\s*)?/i, '').trim()
    : '';

  const filteredHistory = history.filter((item) => {
    const q = trimmedVal.toLowerCase();
    return !q || item.toLowerCase().includes(q);
  });

  const removeHistoryItem = (item, e) => {
    e.stopPropagation();
    setHistory((prev) => {
      const next = prev.filter((x) => x !== item);
      writeSearchHistory(next);
      return next;
    });
  };

  const clearHistory = () => {
    setHistory([]);
    writeSearchHistory([]);
  };

  return (
    <div ref={wrapRef} className="ck-search-adapt" style={{ position: 'relative', marginBottom: 12 }}>
      <div className={`b2c-search-bar ${value ? 'has-query' : ''}`}>
        <Search size={17} className="b2c-search-icon" />
        <input
          ref={inputRef}
          type="text"
          className="b2c-search-input"
          placeholder="Search orders by #, name, phone, area, or bag…"
          value={value}
          onFocus={() => setOpenHistory(true)}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && trimmedVal) {
              if (isSlashInput && onOpenGlobalSearch) {
                e.preventDefault();
                triggerGlobal(slashRemainder);
                return;
              }
              saveQuery(value);
              setOpenHistory(false);
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              if (value) onChange('');
              setOpenHistory(false);
            }
          }}
        />
        <div className="b2c-search-right">
          <VoiceSearchButton
            onResult={(spoken) => {
              onChange(spoken);
              inputRef.current?.focus();
            }}
          />
          {loading ? (
            <span className="b2c-search-pill">
              <Loader2 size={12} className="spin" /> Loading…
            </span>
          ) : !value && onOpenGlobalSearch ? (
            <button
              type="button"
              className="b2c-search-kbd"
              style={{ cursor: 'pointer', border: '1px solid var(--ck-border-strong)', background: 'var(--ck-surface)', color: 'var(--ck-accent-2)', padding: '2px 7px' }}
              title={`Type /all or press ${shortcuts.searchText}`}
              onClick={() => triggerGlobal('')}
            >
              /all
            </button>
          ) : (
            !value && totalLoaded > 0 && (
              <span className="b2c-search-kbd" title="Press / to search">/</span>
            )
          )}
          {value && (
            <button
              type="button"
              className="b2c-search-clear"
              onClick={() => {
                onChange('');
                inputRef.current?.focus();
              }}
              title="Clear search (Esc)"
            >
              <X size={14} /> Clear
            </button>
          )}
        </div>
      </div>

      {(isSlashInput || (openHistory && (onOpenGlobalSearch || filteredHistory.length > 0))) && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 'calc(100% + 6px)',
            zIndex: 40,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border-strong)',
            borderRadius: 12,
            boxShadow: 'var(--ck-shadow-md)',
            overflow: 'hidden',
          }}
        >
          {onOpenGlobalSearch && (isSlashInput || !trimmedVal) && (
            <button
              type="button"
              onClick={() => triggerGlobal(slashRemainder)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                border: 'none',
                borderBottom: filteredHistory.length > 0 && !isSlashInput ? '1px solid var(--ck-border)' : 'none',
                background: isSlashInput ? 'var(--ck-accent-soft)' : 'var(--ck-surface)',
                color: 'var(--ck-text)',
                fontSize: 12.5,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 700, fontSize: 11, color: 'var(--ck-accent-2)', background: 'var(--ck-accent-soft)', border: '1px solid var(--ck-accent-border)', padding: '1px 6px', borderRadius: 5 }}>/all</span>
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {slashRemainder
                    ? `Global search for “${slashRemainder}”`
                    : `Orders, B2B, Customers, Riders & Bags (${shortcuts.searchText})`}
                </span>
              </span>
              <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ck-text-muted)', flexShrink: 0 }}>Enter</span>
            </button>
          )}
          {!isSlashInput && filteredHistory.length > 0 && (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 12px',
                  borderBottom: '1px solid var(--ck-border)',
                  fontSize: 11,
                  color: 'var(--ck-text-muted)',
                  fontWeight: 600,
                }}
              >
                <span>Recent searches</span>
                <button
                  type="button"
                  onClick={clearHistory}
                  style={{ border: 'none', background: 'transparent', color: 'var(--ck-danger)', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                >
                  Clear
                </button>
              </div>
              <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                {filteredHistory.map((item) => (
                  <div
                    key={item}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      onChange(item);
                      saveQuery(item);
                      setOpenHistory(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        onChange(item);
                        saveQuery(item);
                        setOpenHistory(false);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 12px',
                      cursor: 'pointer',
                      fontSize: 12.5,
                      color: 'var(--ck-text)',
                      borderBottom: '1px solid var(--ck-border)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <Clock size={13} style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item}</span>
                    </span>
                    <button
                      type="button"
                      onClick={(e) => removeHistoryItem(item, e)}
                      title="Remove from history"
                      style={{ border: 'none', background: 'transparent', color: 'var(--ck-text-muted)', cursor: 'pointer', padding: 2 }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- main app ---------------- */

function TopbarUtilityControls({ onOpenSearch, onOpenScanner, onOpenGuide, onToggleTheme, theme }) {
  const { showMetricFormulas, toggleMetricFormulas } = useConsolePreferences();
  const { isEnabled: isLockEnabled, lockNow } = useScreenLock();
  const shortcuts = getShortcutLabels();

  return (
    <>
      <button
        type="button"
        className="ck-search-pill"
        onClick={onOpenSearch}
        aria-label="Global search"
        title={`Search (${shortcuts.searchText})`}
      >
        <Search size={13.5} style={{ flexShrink: 0 }} />
        <span>Search</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 4 }}>
          {shortcuts.searchKeys.map((k) => (
            <kbd key={k} className="ck-kbd">{k}</kbd>
          ))}
        </span>
      </button>
      <button
        type="button"
        className="ck-icon-btn"
        onClick={onOpenScanner}
        aria-label="Quick scan bag QR"
        title="Scan bag QR"
      >
        <QrCode size={15} />
      </button>
      <button
        type="button"
        className={`ck-icon-btn ${showMetricFormulas ? 'is-active' : ''}`}
        onClick={toggleMetricFormulas}
        aria-pressed={showMetricFormulas}
        aria-label={showMetricFormulas ? 'Hide metric formulas' : 'Show metric formulas'}
        title={showMetricFormulas ? 'Hide formula eyes (this session)' : 'Show formula eyes (this session)'}
      >
        {showMetricFormulas ? <Eye size={15} /> : <EyeOff size={15} />}
      </button>
      <button
        type="button"
        className="ck-icon-btn"
        onClick={onOpenGuide}
        aria-label="Logic and algorithms guide"
        title="Logic & Algorithms Guide"
      >
        <HelpCircle size={15} />
      </button>
      {isLockEnabled && (
        <button
          type="button"
          className="ck-icon-btn"
          onClick={() => lockNow('manual')}
          aria-label="Lock screen now"
          title={`Lock screen (${shortcuts.lockText})`}
        >
          <Lock size={14.5} />
        </button>
      )}
      <button
        type="button"
        className="ck-icon-btn"
        onClick={onToggleTheme}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
      >
        {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
      </button>
    </>
  );
}

function ScreenLockGate({ userEmail, userRole, onSignOut }) {
  const { isLocked } = useScreenLock();
  if (!isLocked) return null;
  return (
    <Suspense fallback={null}>
      <ScreenLockOverlay userEmail={userEmail} userRole={userRole} onSignOut={onSignOut} />
    </Suspense>
  );
}

function MobileMoreUtilityButtons({ onClose }) {
  const { showMetricFormulas, toggleMetricFormulas } = useConsolePreferences();
  const { isEnabled: isLockEnabled, lockNow } = useScreenLock();
  return (
    <>
      <button
        type="button"
        className="ck-btn-secondary"
        style={{ flex: 1 }}
        onClick={() => {
          toggleMetricFormulas();
          onClose();
        }}
      >
        {showMetricFormulas ? <EyeOff size={14} /> : <Eye size={14} />}
        {showMetricFormulas ? ' Hide Formulas' : ' Show Formulas'}
      </button>
      {isLockEnabled && (
        <button
          type="button"
          className="ck-btn-secondary"
          style={{ flex: 1 }}
          onClick={() => {
            onClose();
            lockNow('manual');
          }}
        >
          <Lock size={14} /> Lock Screen
        </button>
      )}
    </>
  );
}

export default function App() {
  const shortcuts = getShortcutLabels();
  const [railCollapsed, setRailCollapsed] = useState(() => readInitialRailCollapsed());

  const toggleRail = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(RAIL_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };
  const [user, setUser] = useState(undefined); // undefined = checking
  const [authError, setAuthError] = useState('');
  const [theme, setTheme] = useState(() => readInitialTheme());
  const themeDidMountRef = useRef(false);

  useEffect(() => {
    const root = document.documentElement;
    if (themeDidMountRef.current) {
      root.classList.add('ck-theme-switching');
      root.setAttribute('data-theme', theme);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            root.classList.remove('ck-theme-switching');
          });
        });
      } else {
        root.classList.remove('ck-theme-switching');
      }
    } else {
      themeDidMountRef.current = true;
      root.setAttribute('data-theme', theme);
    }
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', theme === 'light' ? '#f6f7f9' : '#101115');
    }
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const initialUrl = useMemo(() => parseUrlState(), []);
  const pendingAuthErrorRef = useRef('');

  const [stores, setStores] = useState(DEFAULT_STORES);
  const [selectedStoreId, setSelectedStoreId] = useState(initialUrl.storeParam || 'kothrud-dark-store');
  const [storeMenuOpen, setStoreMenuOpen] = useState(false);
  const storeMenuRef = useRef(null);

  const [tab, setTab] = useState(initialUrl.tab);
  const [ordersSub, setOrdersSub] = useState(initialUrl.ordersSub);
  const [delaysSub, setDelaysSub] = useState(initialUrl.delaysSub);
  const [delaysIntent, setDelaysIntent] = useState({ tab: 'delayed', cat: 'all', nonce: 0 });
  const [teamSub, setTeamSub] = useState(initialUrl.teamSub);
  const [svSection, setSvSection] = useState(initialUrl.sv);
  const [svRack, setSvRack] = useState(initialUrl.rack);

  const [range, setRange] = useState(initialUrl.range);
  const [focusId, setFocusId] = useState(null);
  const [workbenchOrderId, setWorkbenchOrderId] = useState(initialUrl.orderId);
  const [orderEditorOpen, setOrderEditorOpen] = useState(Boolean(initialUrl.orderId));
  const [globalCustomer, setGlobalCustomer] = useState(null);
  const [b2cFilter, setB2cFilter] = useState(initialUrl.filter);
  const [b2cStage, setB2cStage] = useState(initialUrl.stage);
  const [b2cSearch, setB2cSearch] = useState('');
  const [subsLight, setSubsLight] = useState(() => readCachedSubscribersAndPasses()?.data ?? null);
  const [subscribersTabView, setSubscribersTabView] = useState(initialUrl.subscribersView || 'subscriptions');
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState('print');
  const [adding, setAdding] = useState(false);
  const [createOrderModal, setCreateOrderModal] = useState({ open: false, initialBag: null, bags: null, slots: null });
  const [pendingBagOrder, setPendingBagOrder] = useState(null);
  const [pendingRiderId, setPendingRiderId] = useState('');
  const [dispatchIntent, setDispatchIntent] = useState({ bucket: '', riderId: '' });
  const [allOrdersIntent, setAllOrdersIntent] = useState({ tab: '', nonce: 0 });
  const [pendingBagSearch, setPendingBagSearch] = useState('');
  const [orderCreatedBanner, setOrderCreatedBanner] = useState(null);
  const [hostels, setHostels] = useState([]);
  const [properties, setProperties] = useState([]);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [deletionModalOpen, setDeletionModalOpen] = useState(false);
  const [activeDeletionReport, setActiveDeletionReport] = useState(null);
  const [deletionToast, setDeletionToast] = useState(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [logicGuideOpen, setLogicGuideOpen] = useState(false);
  const [logicGuideMode, setLogicGuideMode] = useState('guide');
  const [globalOrderDetails, setGlobalOrderDetails] = useState(null);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchSeed, setGlobalSearchSeed] = useState('');
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [forcedNotice, setForcedNotice] = useState(() => readMgrForcedLogoutNotice());
  const forcingLogoutRef = useRef(false);
  const lastTokenCheckRef = useRef(0);

  const openGlobalSearch = (seed = '') => {
    setGlobalSearchSeed(String(seed || ''));
    setGlobalSearchOpen(true);
  };

  const clearLocalDashboardCaches = () => {
    clearRangeCache();
    clearAllLiveCollections();
    clearDispatchDayCache();
    clearFirebaseSearchCaches();
    clearUnifiedSubscribersCache();
    import('./components/Ops/CustomerDrawer').then((m) => m.clearCustomerDrawerCaches?.()).catch(() => {});
    import('./components/Ops/LiveTeamMapTab').then((m) => m.clearLiveTeamMapCache?.()).catch(() => {});
    import('./components/Ops/RidersTab').then((m) => m.clearRidersDrawerCache?.()).catch(() => {});
    setSubsLight(null);
  };

  const closeAllDrawers = useCallback(() => {
    setGlobalOrderDetails(null);
    setGlobalCustomer(null);
    setOrderEditorOpen(false);
    setMobileMoreOpen(false);
    setStoreMenuOpen(false);
  }, []);

  const resetAppUiState = useCallback(() => {
    closeAllDrawers();
    setWorkbenchOrderId('');
    setB2cSearch('');
    setGlobalSearchOpen(false);
    setGlobalSearchSeed('');
    setDeletionModalOpen(false);
    setActiveDeletionReport(null);
    setSettingsModalOpen(false);
    setLogicGuideOpen(false);
    setCameraScannerOpen(false);
    setCreateOrderModal({ open: false, initialBag: null, bags: null, slots: null });
    setPendingBagOrder(null);
    setPendingRiderId('');
    setPendingBagSearch('');
  }, [closeAllDrawers]);

  const handleForcedLogout = useCallback((message) => {
    if (forcingLogoutRef.current) return;
    forcingLogoutRef.current = true;
    const msg = String(message || mgrRevokeReasonMessage('password_changed'));
    try {
      resetAppUiState();
      setMgrForcedLogoutNotice(msg);
      setForcedNotice(msg);
      pendingAuthErrorRef.current = '';
      setAuthError('');
      clearLocalDashboardCaches();
      setLoginPassword('');
      clearUserLockedFlag(auth.currentUser?.uid);
      signOut({ forced: true });
    } finally {
      window.setTimeout(() => { forcingLogoutRef.current = false; }, 1000);
    }
  }, [resetAppUiState]);

  useEffect(() => {
    const onReport = (e) => {
      const report = e?.detail?.report;
      if (!report) return;
      if (e?.detail?.autoOpen) {
        setActiveDeletionReport(report);
        setDeletionModalOpen(true);
      } else {
        setDeletionToast(report);
      }
    };
    window.addEventListener('andes:deletion-report', onReport);
    return () => window.removeEventListener('andes:deletion-report', onReport);
  }, []);

  const [accessState, setAccessState] = useState({
    checked: false,
    allowed: false,
    isAdmin: false,
    isDeveloper: false,
    role: '',
    storeId: 'kothrud-dark-store',
    storeType: 'dark_store',
    permissions: { ...EMPTY_PERMISSIONS },
  });

  const isViewer = accessState.role === 'admin_viewer';
  const isAdmin = Boolean(user && (isAllowedUser(user) || accessState.isAdmin));
  const isDeveloper = Boolean(user && accessState.isDeveloper);
  const canSwitchStores = Boolean(isAdmin || isDeveloper);

  const effectivePerms = useMemo(() => {
    if (user && isAllowedUser(user)) {
      return { ...FULL_ADMIN_PERMISSIONS, canEditApiKeys: Boolean(accessState.isDeveloper) };
    }
    return accessState.permissions || { ...EMPTY_PERMISSIONS };
  }, [user, accessState.permissions, accessState.isDeveloper]);

  const canSeeDeletionReports = Boolean(effectivePerms.canDelete || isAdmin);
  const canUseApp = Boolean(user && (isAllowedUser(user) || isManagerUser(user) || accessState.allowed));

  // Subscribe to physical store facilities (`store_locations`)
  useEffect(() => {
    if (!canUseApp) return undefined;
    return subscribeStores((list) => {
      if (Array.isArray(list) && list.length > 0) setStores(list);
    });
  }, [canUseApp]);

  // Enforce strict store scoping: non-admin/non-dev users are locked to their assigned storeId.
  const activeStore = useMemo(() => {
    const fallback = stores[0] || DEFAULT_STORES[0];
    if (!canSwitchStores) {
      const assignedId = accessState.storeId || 'kothrud-dark-store';
      return (
        stores.find((s) => s.id === assignedId)
        || {
          id: assignedId,
          name: assignedId.includes('bhugaon') ? 'Bhugaon' : 'Kothrud',
          shortLabel: assignedId.includes('bhugaon') ? 'Bhugaon' : 'Kothrud',
          storeType: accessState.storeType || (assignedId.includes('bhugaon') ? 'outlet' : 'dark_store'),
          label: `${assignedId.includes('bhugaon') ? 'Bhugaon' : 'Kothrud'} · ${(accessState.storeType || (assignedId.includes('bhugaon') ? 'outlet' : 'dark_store')) === 'outlet' ? 'Outlet' : 'Dark Store'}`,
        }
      );
    }
    return stores.find((s) => s.id === selectedStoreId) || stores.find((s) => s.id === accessState.storeId) || fallback;
  }, [stores, canSwitchStores, selectedStoreId, accessState.storeId, accessState.storeType]);

  const isOutlet = activeStore.storeType === 'outlet';

  // Ensure active tab matches active store type (Dark Store vs Outlet)
  useEffect(() => {
    if (isOutlet) {
      if (!OUTLET_IDS.has(tab)) setTab('outlet_overview');
    } else if (OUTLET_IDS.has(tab)) {
      setTab('overview');
    }
  }, [isOutlet, tab]);

  const handleSelectStore = (storeId) => {
    if (!canSwitchStores) return;
    const next = stores.find((s) => s.id === storeId);
    if (!next) return;
    closeAllDrawers();
    setSelectedStoreId(next.id);
    setFocusId(null);
    setTab(next.storeType === 'outlet' ? 'outlet_overview' : 'overview');
  };

  // Load range data only when the active Dark Store tab actually consumes it (cuts wasted 23-36d reads)
  const needsRangeData = canUseApp && !isOutlet && (
    tab === 'overview'
    || tab === 'b2b'
    || (tab === 'orders' && ordersSub !== 'all' && ordersSub !== 'subscribers')
  );
  const needB2bRange = tab === 'overview' || tab === 'b2b';
  const data = useRangeData(range, needsRangeData, { needB2b: needB2bRange });
  const liveDelays = useLiveDelayData(canUseApp && !isOutlet);
  const b2cRowsRef = useRef(data.b2cRows);
  useEffect(() => { b2cRowsRef.current = data.b2cRows; }, [data.b2cRows]);

  /* auth listener + real-time session revocation watcher */
  useEffect(() => {
    let unsubStaff = null;
    let authGen = 0;
    const unsubAuth = subscribeAuth((u) => {
      authGen += 1;
      const myGen = authGen;
      if (unsubStaff) {
        try { unsubStaff(); } catch { /* ignore */ }
        unsubStaff = null;
      }
      setUser(u);
      if (!u) {
        resetAppUiState();
        setAccessState({
          checked: true,
          allowed: false,
          isAdmin: false,
          isDeveloper: false,
          role: '',
          storeId: 'kothrud-dark-store',
          storeType: 'dark_store',
          permissions: { ...EMPTY_PERMISSIONS },
        });
        if (pendingAuthErrorRef.current) {
          setAuthError(pendingAuthErrorRef.current);
          pendingAuthErrorRef.current = '';
        }
        return;
      }
      resolveManagerAccess(u).then((res) => {
        if (myGen !== authGen) return;
        setAccessState({ checked: true, ...res });
        if (res.allowed) {
          setSelectedStoreId((prev) => {
            if (res.isAdmin || res.isDeveloper) {
              return prev || res.storeId || 'kothrud-dark-store';
            }
            return res.storeId || 'kothrud-dark-store';
          });
        }
        if (!res.allowed) {
          const msg = res.role === 'disabled'
            ? 'Your staff account has been disabled. Contact an administrator.'
            : 'This account does not have Manager Dashboard access. Sign in with a manager or admin account.';
          pendingAuthErrorRef.current = msg;
          setAuthError(msg);
          signOut({ forced: true });
        } else {
          pendingAuthErrorRef.current = '';
          setAuthError('');
          unsubStaff = subscribeStaffSession(u, {
            onRevoked: (reasonMsg) => handleForcedLogout(reasonMsg),
            onAccessChange: (nextAccess) => {
              if (myGen !== authGen) return;
              setAccessState({ checked: true, ...nextAccess });
              if (!nextAccess.allowed) {
                handleForcedLogout(
                  nextAccess.role === 'disabled'
                    ? mgrRevokeReasonMessage('account_disabled')
                    : 'This account no longer has Manager Dashboard access. All active sessions were signed out.',
                );
              }
            },
          });
        }
      });
    });

    return () => {
      authGen += 1;
      if (unsubStaff) {
        try { unsubStaff(); } catch { /* ignore */ }
      }
      unsubAuth?.();
    };
  }, [handleForcedLogout]);

  useEffect(() => {
    const verifyToken = async (minIntervalMs = 60000) => {
      if (document.visibilityState !== 'visible') return;
      const curUser = auth.currentUser;
      if (!curUser) return;
      const now = Date.now();
      if (now - lastTokenCheckRef.current < minIntervalMs) return;
      lastTokenCheckRef.current = now;
      try {
        await curUser.getIdToken(true);
      } catch (err) {
        const code = err?.code || '';
        if (
          code === 'auth/user-token-expired'
          || code === 'auth/invalid-user-token'
          || code === 'auth/token-expired'
          || code === 'auth/user-disabled'
        ) {
          handleForcedLogout(
            code === 'auth/user-disabled'
              ? mgrRevokeReasonMessage('account_disabled')
              : mgrRevokeReasonMessage('password_changed'),
          );
        }
      }
    };
    const onVisible = () => { verifyToken(60000); };
    document.addEventListener('visibilitychange', onVisible);
    const intervalId = window.setInterval(() => { verifyToken(4.5 * 60 * 1000); }, 5 * 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(intervalId);
    };
  }, [handleForcedLogout]);

  /* B2B client names — strictly gated to screens that consume them */
  const needHostels = canUseApp && !isOutlet && (tab === 'b2b' || (tab === 'delays_issues' && delaysSub === 'issues') || adding);
  const needProperties = canUseApp && !isOutlet && (tab === 'b2b' || adding);
  useEffect(() => (needHostels ? subscribeHostels(setHostels) : undefined), [needHostels]);
  useEffect(() => (needProperties ? subscribeB2bProperties(setProperties) : undefined), [needProperties]);

  /* subscription & Andes Pass purchases via unified cache, gated to overview / orders */
  useEffect(() => {
    if (canUseApp && !isOutlet) {
      scheduleIdleManagerPrefetch(tab);
    }
  }, [canUseApp, isOutlet, tab]);

  const needSubsLight = canUseApp && !isOutlet && (tab === 'overview' || tab === 'orders');
  useEffect(() => {
    if (!needSubsLight) return undefined;
    const hit = readCachedSubscribersAndPasses();
    if (hit?.data) {
      setSubsLight(hit.data);
      return undefined;
    }
    let alive = true;
    fetchSubscribersAndPasses({ light: true })
      .then((res) => {
        if (alive) setSubsLight(res);
      })
      .catch((err) => {
        console.error(err);
        if (alive) setSubsLight((prev) => prev ?? { subscribers: [], passHolders: [] });
      });
    return () => { alive = false; };
  }, [needSubsLight]);

  /* Navigation helper (supports legacy tab names from child components like OverviewTab) */
  const go = useCallback((rawTarget, id = null, filter = 'all') => {
    if (rawTarget === 'b2c') {
      setTab('orders');
      setFocusId(id);
      const target = id && b2cRowsRef.current.find((r) => r.id === id);
      const st = target ? stageOf(target) : null;
      const filterStageMap = {
        pickedup: 'pickedup',
        picked_only: 'pickedup',
        at_store: 'pickedup',
        ready: 'pickedup',
        out_for_delivery: 'pickedup',
        awaiting: 'pickedup',
        bagdiff: 'pickedup',
        delivered: 'delivered',
      };
      const base = st && st !== 'cancelled' ? st : (filterStageMap[filter] || 'placed');
      const nextFilter = filter === 'pickedup' || filter === 'delivered' ? 'all' : filter;
      setB2cFilter(nextFilter);
      if (target && isSubscriptionRow(target)) {
        setOrdersSub('sub_orders');
        setB2cStage(`sub-${base}`);
      } else {
        setOrdersSub(base);
        setB2cStage(base);
      }
      return;
    }
    if (rawTarget === 'orders_priority') {
      setTab('orders');
      setOrdersSub('all');
      setAllOrdersIntent({ tab: 'priority', nonce: Date.now() });
      setFocusId(id);
      return;
    }
    if (rawTarget === 'walkins') {
      setTab('orders');
      setOrdersSub('walkins');
      setB2cFilter('all');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'collected') {
      setTab('orders');
      setOrdersSub('collected');
      setB2cFilter('all');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'delays_issues') {
      setTab('delays_issues');
      setDelaysSub('delays');
      setFocusId(id);
      if (filter === 'customer_delayed') {
        setDelaysIntent({ tab: 'denied', cat: 'all', nonce: Date.now() });
      } else if (filter === 'stuck') {
        setDelaysIntent({ tab: 'stuck', cat: 'all', nonce: Date.now() });
      } else if (filter === 'walkins') {
        setDelaysIntent({ tab: 'walkins', cat: 'all', nonce: Date.now() });
      } else if (filter === 'pickup_delay' || filter === 'processing_delay' || filter === 'delivery_delay') {
        setDelaysIntent({ tab: 'delayed', cat: filter, nonce: Date.now() });
      } else {
        setDelaysIntent({ tab: 'delayed', cat: 'all', nonce: Date.now() });
      }
      return;
    }
    if (rawTarget === 'dispatch' && filter === 'unassigned') {
      setTab('dispatch');
      setDispatchIntent({ bucket: 'all', riderId: '__unassigned__', nonce: Date.now() });
      return;
    }
    if (rawTarget === 'all_orders') {
      setTab('orders');
      setOrdersSub('all');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'subscribers') {
      setTab('orders');
      setOrdersSub('subscribers');
      setSubscribersTabView('subscriptions');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'subscribers_pass') {
      setTab('orders');
      setOrdersSub('subscribers');
      setSubscribersTabView('andes_pass');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'delayed_hold') {
      setTab('delays_issues');
      setDelaysSub('delays');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'issues') {
      setTab('delays_issues');
      setDelaysSub('issues');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'riders') {
      setTab('team_live');
      setTeamSub('riders');
      setFocusId(id);
      return;
    }
    if (rawTarget === 'live_map') {
      setTab('team_live');
      setTeamSub('live_map');
      setFocusId(id);
      return;
    }
    setTab(rawTarget);
    setFocusId(id);
    setB2cFilter(filter);
  }, []);

  const handleStoreSectionChange = (sec) => {
    if (sec === 'orders') {
      setTab('orders');
      setOrdersSub('all');
      return;
    }
    if (sec === 'live_board' || sec === 'ops' || sec === 'live_map') {
      setTab('team_live');
      setTeamSub(sec);
      return;
    }
    setSvSection(sec);
    setTab('floor');
  };

  const openOrderBagsModal = useCallback((row) => {
    if (!row?.id) return;
    closeAllDrawers();
    setPendingBagOrder({ order: { id: row.id, ...(row.order || {}) }, nonce: Date.now() });
    if (isOutlet) {
      setTab('outlet_shelf');
    } else {
      setSvSection('bags');
      setTab('floor');
    }
  }, [closeAllDrawers, isOutlet]);

  const openOrderEditor = useCallback((orderId) => {
    const id = String(orderId?.id || orderId || '').trim();
    if (!id) return;
    setGlobalOrderDetails(null);
    setGlobalCustomer(null);
    setWorkbenchOrderId(id);
    setOrderEditorOpen(true);
  }, []);

  const openDispatch = useCallback((bucket = 'pickup_today', riderId = 'all') => {
    closeAllDrawers();
    setDispatchIntent({ bucket: bucket || 'pickup_today', riderId: riderId || 'all' });
    setTab('dispatch');
  }, [closeAllDrawers]);

  const openGlobalCustomer = useCallback((cust) => {
    if (!cust) return;
    setGlobalOrderDetails(null);
    setOrderEditorOpen(false);
    if (typeof cust === 'string') {
      setGlobalCustomer({ name: cust });
      return;
    }
    setGlobalCustomer({
      userId: cust.userId || cust.uid || cust.order?.userId || cust.order?.uid || '',
      name: cust.name || cust.customer || cust.customerName || cust.order?.userName || cust.order?.customerName || 'Customer',
      phone: cust.phone || cust.mobile || cust.order?.userMobile || cust.order?.phoneNumber || '',
      address: cust.address || cust.order?.address || '',
      orderId: cust.orderId || cust.order?.id || '',
      order: cust.order || null,
      subscription: cust.subscription || null,
    });
  }, []);

  const openGlobalBag = useCallback((target) => {
    if (!target) return;
    closeAllDrawers();
    if (typeof target === 'string') {
      setPendingBagSearch(target.trim().toUpperCase());
      if (isOutlet) {
        setTab('outlet_shelf');
      } else {
        setSvSection('bags');
        setTab('floor');
      }
      return;
    }
    if (target.id || target.order) {
      setPendingBagOrder({ order: { id: target.id || target.order?.id, ...(target.order || {}) }, nonce: Date.now() });
      setSvSection('bags');
      setTab(isOutlet ? 'outlet_shelf' : 'floor');
    }
  }, [closeAllDrawers, isOutlet]);

  const openGlobalRider = useCallback((riderTarget) => {
    const id = String(riderTarget?.id || riderTarget?.riderId || riderTarget?.uid || riderTarget || '').trim();
    if (!id) return;
    closeAllDrawers();
    if (!isOutlet) {
      setTab('team_live');
      setTeamSub('riders');
    }
    setPendingRiderId(id);
  }, [closeAllDrawers, isOutlet]);

  const openGlobalOrderDetails = useCallback((target) => {
    if (!target) return;
    const id = typeof target === 'string' ? target.trim() : String(target.id || target.order?.id || '').trim();
    if (!id) return;
    setGlobalCustomer(null);
    setOrderEditorOpen(false);
    setGlobalOrderDetails({ id, row: typeof target === 'object' && target.order ? target : null });
  }, []);

  const openGlobalOrderInAllOrders = useCallback((orderId) => {
    const id = String(orderId?.id || orderId || '').trim();
    if (!id) return;
    closeAllDrawers();
    if (isOutlet) {
      setTab('outlet_orders');
    } else {
      setTab('orders');
      setOrdersSub('all');
    }
    setFocusId(id);
  }, [closeAllDrawers, isOutlet]);

  const openQrScanner = () => {
    setCameraScannerOpen(true);
  };

  const handleCameraScanResult = useCallback((code) => {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return;
    closeAllDrawers();
    setPendingBagSearch(clean);
    if (isOutlet) {
      setTab('outlet_shelf');
    } else {
      setSvSection('scan');
      setTab('floor');
    }
  }, [closeAllDrawers, isOutlet]);

  /* URL Deep-Link Sync: ?store=, ?tab=, ?order=, ?sv=, ?rack=, ?from=, ?to=, ?sub=, ?stage=, ?filter= */
  useEffect(() => {
    if (!canUseApp) return;
    try {
      const sp = new URLSearchParams();
      if (activeStore?.id) sp.set('store', activeStore.id);
      if (tab && tab !== 'overview' && tab !== 'outlet_overview') sp.set('tab', tab);
      const today = todayStr();
      if (range?.from && range?.to && (range.from !== today || range.to !== today)) {
        sp.set('from', range.from);
        sp.set('to', range.to);
      }
      if (tab === 'orders') {
        if (ordersSub && ordersSub !== 'all') sp.set('sub', ordersSub);
        if (ordersSub === 'sub_orders' && b2cStage && b2cStage !== 'sub-placed') sp.set('stage', b2cStage);
        if (ordersSub === 'subscribers' && subscribersTabView === 'andes_pass') sp.set('view', 'andes_pass');
        if (b2cFilter && b2cFilter !== 'all') sp.set('filter', b2cFilter);
      } else if (tab === 'delays_issues' && delaysSub !== 'delays') {
        sp.set('sub', delaysSub);
      } else if (tab === 'team_live' && teamSub !== 'live_board') {
        sp.set('sv', teamSub);
      } else if (tab === 'floor') {
        if (svSection) sp.set('sv', svSection);
        if (svRack) sp.set('rack', svRack);
      }
      if (orderEditorOpen && workbenchOrderId) sp.set('order', workbenchOrderId);
      const nextSearch = sp.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // ignore URL sync errors
    }
  }, [canUseApp, activeStore?.id, tab, ordersSub, delaysSub, teamSub, svSection, svRack, range?.from, range?.to, b2cStage, b2cFilter, subscribersTabView, orderEditorOpen, workbenchOrderId]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const prefix = isPortalPreviewHost() ? '[Preview] ' : '';
    const subLabels = {
      all: 'All Orders',
      placed: 'Placed',
      pickedup: 'Picked Up (Transit)',
      delivered: 'Delivered',
      walkins: 'Walk-Ins',
      collected: 'Collected',
      sub_orders: 'Subscriptions',
      subscribers: subscribersTabView === 'andes_pass' ? 'Andes Pass' : 'Subscribers',
    };
    const teamLabels = {
      live_board: 'Live Activity',
      ops: 'Workers & Shifts',
      riders: 'Riders',
      live_map: 'Live Team Map',
    };
    const floorLabels = {
      floor: 'Floor Map',
      priority: 'Priority Queue',
      bags: 'Jute Bags',
      scan: 'Scan Bag',
      footwear: 'Footwear & Bags',
    };
    const pageName = settingsModalOpen
      ? 'Settings'
      : (canSeeDeletionReports && (deletionModalOpen || Boolean(activeDeletionReport)))
        ? 'Deletion Reports'
        : tab === 'overview'
          ? 'Home'
          : tab === 'orders'
            ? `Orders · ${subLabels[ordersSub] || 'All'}`
            : tab === 'dispatch'
              ? 'Dispatch'
              : tab === 'floor'
                ? `Floor & Bags · ${floorLabels[svSection] || 'Map'}`
                : tab === 'delays_issues'
                  ? `Delays & Issues · ${delaysSub === 'issues' ? 'Issues' : 'Delays'}`
                  : tab === 'team_live'
                    ? `Team & Live · ${teamLabels[teamSub] || 'Activity'}`
                    : tab === 'b2b'
                      ? 'B2B'
                      : (DARK_STORE_TABS.find((t) => t.id === tab)?.label || OUTLET_TABS.find((t) => t.id === tab)?.label || 'Operations');
    document.title = `${prefix}${pageName} · Andes Manager`;
  }, [tab, ordersSub, subscribersTabView, svSection, delaysSub, teamSub, canSeeDeletionReports, deletionModalOpen, activeDeletionReport, settingsModalOpen]);

  useEffect(() => {
    const onPopState = () => {
      const next = parseUrlState();
      closeAllDrawers();
      if (canSwitchStores && next.storeParam) setSelectedStoreId(next.storeParam);
      setTab(next.tab);
      setOrdersSub(next.ordersSub);
      setSubscribersTabView(next.subscribersView || 'subscriptions');
      setDelaysSub(next.delaysSub);
      setTeamSub(next.teamSub);
      setSvSection(next.sv);
      setSvRack(next.rack);
      setRange(next.range);
      setB2cStage(next.stage);
      setB2cFilter(next.filter);
      if (next.orderId) {
        setWorkbenchOrderId(next.orderId);
        setOrderEditorOpen(true);
      } else {
        setOrderEditorOpen(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [canSwitchStores]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        if (isScreenLocked()) return;
        e.preventDefault();
        setGlobalSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSignIn = async (e) => {
    e.preventDefault();
    setAuthError('');
    setMgrForcedLogoutNotice('');
    setForcedNotice('');
    if (!loginEmail.trim() || !loginPassword) {
      setAuthError('Enter email and password.');
      return;
    }
    setLoginLoading(true);
    try {
      await signIn(loginEmail.trim(), loginPassword);
    } catch (err) {
      console.error('Firebase Auth error details:', err);
      const msg = err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password'
        ? 'Wrong email or password.'
        : err.code === 'auth/user-not-found'
          ? 'No account with this email.'
          : `Sign-in failed (${err.code || 'unknown'}).`;
      setAuthError(msg);
    }
    setLoginLoading(false);
  };

  const handleSignOut = () => {
    resetAppUiState();
    setMgrForcedLogoutNotice('');
    setForcedNotice('');
    clearUserLockedFlag(user?.uid || auth.currentUser?.uid);
    signOut();
    clearLocalDashboardCaches();
    setLoginEmail('');
    setLoginPassword('');
  };

  useOverlayEscape(mobileMoreOpen, () => setMobileMoreOpen(false));
  const moreSheet = useAnimatedMount(mobileMoreOpen, 200);
  const orderBannerTimerRef = useRef(null);
  const closeGlobalOrderDetails = useCallback(() => setGlobalOrderDetails(null), []);
  const closeSettingsModal = useCallback(() => {
    setSettingsModalOpen(false);
    setSettingsInitialTab('print');
  }, []);
  const closeCameraScanner = useCallback(() => setCameraScannerOpen(false), []);
  useEffect(() => () => {
    if (orderBannerTimerRef.current) window.clearTimeout(orderBannerTimerRef.current);
  }, []);

  const toVerify = useMemo(
    () => data.b2cRows.filter((r) => !r.isDelivered && r.status !== 'cancelled' && (r.status === 'pending' || r.status === 'changed')).length
      + data.b2bEntries.filter((e) => e.status === 'pending').length,
    [data.b2cRows, data.b2bEntries],
  );
  const activeOpsDelayCount = liveDelays.counts.opsTotal;

  const { riderRows, walkInRows, subRows, stageCounts, walkInActiveCount, subActiveCount, subStageCounts } = data.partition;

  const subsList = useMemo(() => (Array.isArray(subsLight?.subscribers) ? subsLight.subscribers : []), [subsLight]);
  const passList = useMemo(() => (Array.isArray(subsLight?.passHolders) ? subsLight.passHolders : []), [subsLight]);

  const subscriptionRevenue = useMemo(() => {
    const isPerks = (x) => {
      const kind = String(x?.planKind || '').trim().toLowerCase();
      const pid = String(x?.planId || '').trim().toLowerCase();
      const lbl = String(x?.planLabel || '').trim().toLowerCase();
      if (kind === 'perks') return true;
      if (pid.includes('premium_pass')) return false;
      return pid.includes('andes_pass') || lbl.includes('andes pass') || lbl.includes('andes_pass');
    };
    const inRange = subsList.filter((s) => !s.isInternal && !isPerks(s) && s.startMs && istDay(s.startMs) >= range.from && istDay(s.startMs) <= range.to);
    return { amount: Math.round(inRange.reduce((t, s) => t + (Number(s.amount) || 0), 0)), count: inRange.length, loaded: subsLight !== null };
  }, [subsList, subsLight, range.from, range.to]);

  const andesPassRevenue = useMemo(() => {
    const inRange = passList.filter((p) => !p.isInternal && !p.inheritedFromEmployeeBenefit && !p.revoked && p.startMs && istDay(p.startMs) >= range.from && istDay(p.startMs) <= range.to);
    return { amount: Math.round(inRange.reduce((t, p) => t + (Number(p.amount) || 0), 0)), count: inRange.length, loaded: subsLight !== null };
  }, [passList, subsLight, range.from, range.to]);

  const hasOrderCounts = needsRangeData || data.allMappedRows.length > 0;
  const ordersTabs = useMemo(() => [
    { id: 'all', label: 'All Orders' },
    { id: 'placed', label: 'Placed & Pickup', count: hasOrderCounts ? stageCounts.placed : undefined },
    { id: 'pickedup', label: 'In Progress', count: hasOrderCounts ? stageCounts.pickedup : undefined },
    { id: 'delivered', label: 'Delivered', count: hasOrderCounts ? stageCounts.delivered : undefined },
    { id: 'walkins', label: 'Walk-Ins', count: hasOrderCounts ? walkInActiveCount : undefined },
    { id: 'sub_orders', label: 'Subscriptions', count: hasOrderCounts ? subActiveCount : undefined },
    { id: 'subscribers', label: 'Subscribers & Pass', count: subsLight ? subsList.filter((s) => !s.isInternal).length + passList.filter((p) => !p.isInternal).length : undefined },
  ], [hasOrderCounts, stageCounts.placed, stageCounts.pickedup, stageCounts.delivered, walkInActiveCount, subActiveCount, subsLight, subsList, passList]);

  if (user === undefined || (user && !accessState.checked)) {
    return (
      <div className="ck-auth-screen">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--ck-text-dim)', fontSize: 13 }}>
          <Loader2 size={22} className="spin" style={{ color: 'var(--ck-accent-2)' }} />
          <span>Loading Andes Manager…</span>
        </div>
      </div>
    );
  }

  if (!canUseApp) {
    return (
      <ConsoleNoticeProvider>
        <div className="ck-auth-screen">
          <ConsoleNoticeHost />
          <PwaStatusHost />
          <DeployUpdateBanner />
          <PreviewEnvBadge />
          <div className="ck-auth-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 11, marginBottom: 20 }}>
              <AndesLogo size={38} stopPropagation />
              <div>
                <div style={{ fontSize: 17.5, fontWeight: 700, color: 'var(--ck-text)', letterSpacing: '-0.025em', lineHeight: 1.15 }}>Andes Manager</div>
                <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ck-text-muted)', marginTop: 2 }}>Store Operations</div>
              </div>
            </div>

          {forcedNotice && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                background: 'var(--ck-warn-soft)',
                border: '1px solid var(--ck-warn-border)',
                borderRadius: 11,
                padding: '10px 12px',
                marginBottom: 14,
                color: 'var(--ck-warn)',
                fontSize: 12,
                lineHeight: 1.45,
              }}
            >
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 700, marginBottom: 2 }}>Session signed out</div>
                <div>{forcedNotice}</div>
              </div>
            </div>
          )}

          <form onSubmit={handleSignIn} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ck-text-dim)', marginBottom: 5 }}>
                EMAIL
              </label>
              <input
                className="ck-input"
                type="email"
                placeholder="you@andes.co.in"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', color: 'var(--ck-text-dim)', marginBottom: 5 }}>
                PASSWORD
              </label>
              <input
                className="ck-input"
                type="password"
                placeholder="••••••••"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
              />
            </div>
            {authError && (
              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 10,
                  background: 'var(--ck-danger-soft)',
                  border: '1px solid var(--ck-danger-border)',
                  color: 'var(--ck-danger)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {authError}
              </div>
            )}
            <button className="ck-btn-primary" type="submit" style={{ width: '100%', padding: '10px 14px', marginTop: 4 }} disabled={loginLoading}>
              {loginLoading ? <><Loader2 size={15} className="spin" /> Signing in…</> : 'Sign in'}
            </button>
          </form>
        </div>
        </div>
      </ConsoleNoticeProvider>
    );
  }

  const navTabs = isOutlet ? OUTLET_TABS : DARK_STORE_TABS;
  const current = navTabs.find((t) => t.id === tab) || navTabs[0];
  const isDayTab = !isOutlet && (tab === 'overview' || tab === 'b2b' || (tab === 'orders' && ordersSub !== 'all' && ordersSub !== 'subscribers'));
  const showStoreViewHub = !isOutlet && (tab === 'floor' || (tab === 'team_live' && teamSub !== 'riders' && teamSub !== 'live_map'));
  const activeStoreViewSection = tab === 'floor'
    ? (FLOOR_SECTION_IDS.has(svSection) ? svSection : 'floor')
    : (teamSub === 'ops' ? 'ops' : 'live_board');

  const handleOrdersSubChange = (nextSub) => {
    setOrdersSub(nextSub);
    setFocusId(null);
    setB2cFilter('all');
    if (nextSub === 'placed' || nextSub === 'pickedup' || nextSub === 'delivered') {
      setB2cStage(nextSub);
    } else if (nextSub === 'sub_orders') {
      setB2cStage((prev) => (prev.startsWith('sub-') ? prev : 'sub-placed'));
    }
  };

  const sharedOutletProps = {
    activeStore,
    permissions: effectivePerms,
    isAdmin,
    isDeveloper,
    isViewer,
    user,
    onNavigate: go,
    onOpenCreateOrder: isViewer
      ? undefined
      : (opts = {}) => setCreateOrderModal({ open: true, initialBag: opts.initialBag || null, bags: opts.bags || null, slots: opts.slots || null }),
    onOpenOrderEditor: openOrderEditor,
  };

  const subtitle = isOutlet
    ? `${activeStore.label} · Counter & inter-store operations`
    : tab === 'overview'
      ? `${rangeLabel(range)} · ${data.loading ? 'Loading…' : (toVerify ? `${toVerify} to verify in range` : 'all verified')}`
      : tab === 'orders'
        ? `${activeStore.shortLabel} orders · Search orders or press ${shortcuts.searchText} for everything`
        : tab === 'dispatch'
          ? 'Today, delayed & upcoming pickups and deliveries'
          : tab === 'floor'
            ? 'Ground-floor rack map, priority queue, jute bags & QR scanner'
            : tab === 'delays_issues'
              ? 'SLA delays, customer delayed & operational issue queue'
              : tab === 'team_live'
                ? 'Live activity board, store workers, riders & GPS map'
              : tab === 'b2b'
                ? `${rangeLabel(range)} · Hostel & commercial laundry batches`
                : tab === 'inventory'
                  ? 'Daily stock logs, chemicals & jute bag inventory'
                  : tab === 'archive'
                    ? 'Historical archived records'
                    : '';

  const headerAction = isViewer ? null : (!isOutlet && tab === 'b2b' ? (
    <button type="button" className="ck-btn-primary" onClick={() => setAdding(true)}>
      <Plus size={15} />
      <span>Add B2B Entry</span>
    </button>
  ) : (tab === 'overview' || tab === 'orders' || tab === 'floor' || tab === 'outlet_overview' || tab === 'outlet_orders') ? (
    <button
      type="button"
      className="ck-btn-primary"
      onClick={() => setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null })}
    >
      <Plus size={15} />
      <span>Create Order</span>
    </button>
  ) : null);

  const roleLabel = isAdmin ? 'ADMIN' : String(accessState.role || 'manager').toUpperCase();

  return (
    <ConsolePreferencesProvider>
      <ConsoleNoticeProvider actorRole={isAdmin ? 'admin' : accessState.role || 'manager'} actorEmail={user?.email || ''}>
        <ScreenLockProvider user={user} isDeveloper={isDeveloper} firebaseConfig={firebaseConfig}>
          <OpsNavigationProvider
            openCustomer={openGlobalCustomer}
            openOrderDetails={openGlobalOrderDetails}
            openOrderEditor={openOrderEditor}
            openBag={openGlobalBag}
            openRider={openGlobalRider}
            openOrderInAllOrders={openGlobalOrderInAllOrders}
            openDispatch={openDispatch}
          >
          <div className={`ck-shell ${railCollapsed ? 'is-rail-collapsed' : ''}`}>
            <ConsoleNoticeHost />
            <ScreenLockGate userEmail={user?.email || ''} userRole={roleLabel} onSignOut={handleSignOut} />
            <PwaStatusHost />
            <DeployUpdateBanner />
            <PreviewEnvBadge />

      {/* 1. DESKTOP SIDEBAR (collapsible 224px <-> 64px) */}
      <aside className="ck-sidebar">
        <div className="ck-brand-row" style={{ flexShrink: 0, width: '100%' }}>
          <div className="ck-brand">
            <AndesLogo size={railCollapsed ? 28 : 32} />
            <div className="ck-brand-text">
              <div className="ck-brand-title">Andes Ops</div>
              <div className="ck-brand-sub">Store Operations</div>
            </div>
          </div>
          <button
            type="button"
            className="ck-rail-toggle"
            onClick={toggleRail}
            title={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </div>
        <div className="ck-sidebar-scroll">

          {/* Store Switcher (Admin/Dev) OR Locked Store Badge (Manager/Ops) */}
          <div className="ck-store-box">
            {canSwitchStores ? (
              <>
                <button
                  ref={storeMenuRef}
                  type="button"
                  className="ck-store-btn"
                  onClick={() => setStoreMenuOpen((v) => !v)}
                  aria-expanded={storeMenuOpen}
                  aria-haspopup="listbox"
                  aria-label="Switch store location"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <span className="ck-store-icon">
                      {isOutlet ? <Store size={15} /> : <Grid3X3 size={15} />}
                    </span>
                    <div className="ck-store-text" style={{ minWidth: 0 }}>
                      <div className="ck-store-name">{activeStore.shortLabel || activeStore.name}</div>
                      <div className="ck-store-type">
                        <span>{isOutlet ? 'Outlet' : 'Dark Store'}</span>
                        {(activeStore.isComingSoon || activeStore.status === 'coming_soon') && (
                          <span className="ck-store-soon">15 Jan</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <ChevronDown
                    size={15}
                    className="ck-store-chevron"
                    style={{
                      color: 'var(--ck-text-muted)',
                      flexShrink: 0,
                      transform: storeMenuOpen ? 'rotate(180deg)' : 'none',
                      transition: 'transform 150ms ease',
                    }}
                  />
                </button>
                <ActionMenu
                  open={storeMenuOpen}
                  onClose={() => setStoreMenuOpen(false)}
                  anchorRef={storeMenuRef}
                  align="left"
                  minWidth={210}
                  zIndex={9860}
                  ariaLabel="Switch store"
                >
                  {stores.map((s) => {
                    const selected = s.id === activeStore.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`ck-store-opt ${selected ? 'is-active' : ''}`}
                        onClick={() => handleSelectStore(s.id)}
                      >
                        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                          <span style={{ color: 'inherit' }}>{s.shortLabel || s.name}</span>
                          <span style={{ fontSize: 10.5, fontWeight: 500, color: 'var(--ck-text-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            {s.storeType === 'outlet' ? 'Outlet' : 'Dark Store'}
                            {(s.isComingSoon || s.status === 'coming_soon') && (
                              <span className="ck-store-soon">15 Jan</span>
                            )}
                          </span>
                        </span>
                        {selected && <Check size={14} />}
                      </button>
                    );
                  })}
                </ActionMenu>
              </>
            ) : (
              <div className="ck-store-locked" title={`Assigned facility: ${activeStore.label}`}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                  <span className="ck-store-icon">
                    {isOutlet ? <Store size={15} /> : <Grid3X3 size={15} />}
                  </span>
                  <div className="ck-store-text" style={{ minWidth: 0 }}>
                    <div className="ck-store-name">{activeStore.shortLabel || activeStore.name}</div>
                    <div className="ck-store-type">{isOutlet ? 'Outlet' : 'Dark Store'}</div>
                  </div>
                </div>
                <Lock size={13} className="ck-store-chevron" style={{ color: 'var(--ck-text-muted)', flexShrink: 0 }} />
              </div>
            )}
          </div>

          <nav className="ck-nav" aria-label="Primary navigation">
            <div className="ck-nav-label">{isOutlet ? 'Outlet Operations' : 'Dark Store'}</div>
            {navTabs.map(({ id, label, icon: Icon }) => {
              const active = tab === id;
              const badge = id === 'delays_issues' && activeOpsDelayCount > 0 ? activeOpsDelayCount : null;
              return (
                <button
                  key={id}
                  type="button"
                  className={`ck-nav-item ${active ? 'is-active' : ''}`}
                  onClick={() => go(id)}
                  title={label}
                >
                  <span className="ck-nav-item-left">
                    <Icon size={17} />
                    <span className="ck-nav-text">{label}</span>
                  </span>
                  {badge !== null && <span className="ck-nav-badge">{badge}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="ck-sidebar-footer">
          {user?.email && (
            <div className="ck-user-chip" title={`${user.email} (${roleLabel})`}>
              <div className="ck-user-email">{user.email}</div>
              <div className="ck-user-meta">
                <span>{roleLabel}</span>
                {isDeveloper && <span style={{ color: 'var(--ck-text-dim)' }}>· DEV</span>}
              </div>
            </div>
          )}

          {canSeeDeletionReports && (
            <button
              type="button"
              className="ck-nav-item"
              onClick={() => { setActiveDeletionReport(null); setDeletionModalOpen(true); }}
              title="Deletion Reports (Admin only)"
            >
              <span className="ck-nav-item-left">
                <ShieldAlert size={16} />
                <span className="ck-nav-text">Deletion Reports</span>
              </span>
            </button>
          )}

          <button
            type="button"
            className="ck-nav-item"
            onClick={() => setSettingsModalOpen(true)}
            title="Settings"
          >
            <span className="ck-nav-item-left">
              <Settings size={16} />
              <span className="ck-nav-text">Settings</span>
            </span>
          </button>

          <button
            type="button"
            className="ck-nav-item"
            onClick={handleSignOut}
            title="Sign out"
          >
            <span className="ck-nav-item-left">
              <LogOut size={16} />
              <span className="ck-nav-text">Sign out</span>
            </span>
          </button>
        </div>
      </aside>

      {/* 2. MAIN WORKSPACE */}
      <main className="ck-main">
        {/* Desktop Header */}
        <header className="ck-topbar">
          <div className="ck-topbar-title">
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span className="ck-live-dot" aria-hidden="true" />
              <h1>{current.title}</h1>
              <StatusPill
                tone={activeStore.isComingSoon || activeStore.status === 'coming_soon' ? 'warn' : 'blue'}
                size="xs"
                label={
                  activeStore.isComingSoon || activeStore.status === 'coming_soon'
                    ? `${activeStore.shortLabel || activeStore.name} · 15 Jan`
                    : (activeStore.shortLabel || activeStore.name)
                }
              />
            </div>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <div className="ck-topbar-actions">
            <TopbarUtilityControls
              onOpenSearch={() => setGlobalSearchOpen(true)}
              onOpenScanner={openQrScanner}
              onOpenGuide={() => { setLogicGuideMode('guide'); setLogicGuideOpen(true); }}
              onToggleTheme={toggleTheme}
              theme={theme}
            />
            {headerAction}
          </div>
        </header>

        {/* Sticky Frosted Mobile Topbar (390px) */}
        <div className="ck-mobile-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <AndesLogo size={28} />
            {canSwitchStores ? (
              <select
                aria-label="Select store"
                value={activeStore.id}
                onChange={(e) => handleSelectStore(e.target.value)}
                style={{
                  background: 'var(--ck-surface-2)',
                  color: 'var(--ck-text)',
                  border: '1px solid var(--ck-border-strong)',
                  borderRadius: 9,
                  padding: '5px 8px',
                  fontSize: 12,
                  fontWeight: 700,
                  maxWidth: 165,
                }}
              >
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.shortLabel || s.name} · {s.storeType === 'outlet' ? 'Outlet' : 'DS'}
                  </option>
                ))}
              </select>
            ) : (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '5px 9px',
                  borderRadius: 9,
                  background: 'var(--ck-surface-2)',
                  border: '1px solid var(--ck-border)',
                  color: 'var(--ck-text)',
                  fontSize: 12,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                }}
              >
                <Lock size={11} style={{ color: 'var(--ck-text-muted)' }} />
                {activeStore.shortLabel || activeStore.name}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="ck-icon-btn"
              onClick={() => { setLogicGuideMode('guide'); setLogicGuideOpen(true); }}
              aria-label="Help, Shortcuts & Logic Guide"
              title="Help, Shortcuts & Logic Guide"
            >
              <HelpCircle size={15} />
            </button>
            <button
              type="button"
              className="ck-icon-btn"
              onClick={() => setGlobalSearchOpen(true)}
              aria-label="Global search"
              title={`Search (${shortcuts.searchText})`}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              className="ck-icon-btn"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              title="Toggle theme"
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            <button
              type="button"
              className="ck-icon-btn"
              onClick={() => setMobileMoreOpen(true)}
              aria-label="Open menu"
              title="More"
            >
              <Menu size={16} />
            </button>
          </div>
        </div>

        {/* Active View Panel */}
        <div className="tab-content-panel">
          <ErrorBoundary key={activeStore.id} resetKey={tab}>
            <Suspense fallback={<CockpitSkeleton variant="page" rows={6} />}>
              {/* ---- OUTLET ROUTES ---- */}
              {isOutlet ? (
                tab === 'outlet_overview' ? (
                  <OutletOverviewIntake {...sharedOutletProps} />
                ) : tab === 'outlet_orders' ? (
                  <OutletOrdersTab {...sharedOutletProps} focusId={focusId} />
                ) : tab === 'outlet_transfers' ? (
                  <OutletTransfersTab {...sharedOutletProps} />
                ) : tab === 'outlet_shelf' ? (
                  <OutletPickupShelfTab {...sharedOutletProps} />
                ) : (
                  <OutletIssuesTeamTab
                    {...sharedOutletProps}
                    section={tab === 'outlet_team' ? 'team' : 'issues'}
                  />
                )
              ) : (
                /* ---- DARK STORE UNIFIED ROUTES ---- */
                <>
                  {tab === 'orders' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <SlidingTabs
                          tabs={ordersTabs}
                          activeId={ordersSub}
                          onChange={handleOrdersSubChange}
                          layoutId="orders-sub-tabs"
                        />
                        {ordersSub === 'sub_orders' && (
                          <SlidingTabs
                            tabs={B2C_STAGES.map((s) => ({
                              id: `sub-${s.id}`,
                              label: s.label,
                              count: subStageCounts[s.id],
                            }))}
                            activeId={b2cStage.startsWith('sub-') ? b2cStage : 'sub-placed'}
                            onChange={(s) => { setB2cStage(s); setFocusId(null); }}
                            layoutId="orders-sub-stage-tabs"
                          />
                        )}
                      </div>
                      {ordersSub !== 'all' && ordersSub !== 'subscribers' && (
                        <B2cSearchBar
                          value={b2cSearch}
                          onChange={setB2cSearch}
                          loading={data.loading}
                          totalLoaded={data.b2cRows.length}
                          onOpenGlobalSearch={openGlobalSearch}
                        />
                      )}
                    </div>
                  )}

                  {tab === 'floor' && (
                    <div style={{ marginBottom: 14 }}>
                      <SlidingTabs
                        tabs={FLOOR_INNER_TABS}
                        activeId={FLOOR_SECTION_IDS.has(svSection) ? svSection : 'floor'}
                        onChange={(sec) => setSvSection(sec)}
                        layoutId="floor-inner-tabs"
                      />
                    </div>
                  )}

                  {tab === 'delays_issues' && (
                    <div style={{ marginBottom: 14 }}>
                      <SlidingTabs
                        tabs={DELAYS_INNER_TABS}
                        activeId={delaysSub}
                        onChange={setDelaysSub}
                        layoutId="delays-issues-tabs"
                      />
                    </div>
                  )}

                  {tab === 'team_live' && (
                    <div style={{ marginBottom: 14 }}>
                      <SlidingTabs
                        tabs={TEAM_INNER_TABS}
                        activeId={teamSub}
                        onChange={setTeamSub}
                        layoutId="team-live-tabs"
                      />
                    </div>
                  )}

                  <div>
                    {isDayTab && (
                      <RangeBar range={range} hideDates={false} onChange={(r) => { setRange(r); setFocusId(null); }} />
                    )}
                    {isDayTab && data.error && (
                      <div className="form-error" style={{ marginBottom: 12 }}>{data.error}</div>
                    )}

                    {isDayTab && data.loading ? (
                      <CockpitSkeleton variant="page" rows={6} />
                    ) : tab === 'overview' ? (
                      <OverviewTab
                        b2c={data.b2c}
                        b2bSum={data.b2bSum}
                        rows={data.b2cRows}
                        partition={data.partition}
                        receipt={data.receipt}
                        liveDelays={liveDelays}
                        range={range}
                        onGo={go}
                        subscriptions={subscriptionRevenue}
                        andesPass={andesPassRevenue}
                        activeStore={activeStore}
                        permissions={effectivePerms}
                        isAdmin={isAdmin}
                        isDeveloper={isDeveloper}
                      />
                    ) : tab === 'orders' ? (
                      ordersSub === 'all' ? (
                        <AllOrdersTab
                          focusId={focusId}
                          initialIntent={allOrdersIntent}
                          onManageBags={openOrderBagsModal}
                          onOpenGlobalSearch={openGlobalSearch}
                          onOpenOrderEditor={openOrderEditor}
                          onOpenDispatch={(bucket, rId) => openDispatch(bucket, rId)}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                          deepLinkOrderId={workbenchOrderId}
                        />
                      ) : ordersSub === 'subscribers' ? (
                        <SubscribersTab
                          initialView={subscribersTabView}
                          onViewChange={setSubscribersTabView}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                        />
                      ) : ordersSub === 'collected' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          <div
                            className="ck-bento"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: 10,
                              padding: '11px 14px',
                              borderRadius: 12,
                              borderColor: 'var(--ck-accent-border)',
                              background: 'var(--ck-accent-soft)',
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <div className="tabular" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ck-text)' }}>
                                Payments Collected · {rangeLabel(range)} · {data.collectedPaymentRows.length} paid order{data.collectedPaymentRows.length === 1 ? '' : 's'}
                              </div>
                              <div className="tabular" style={{ fontSize: 12, color: 'var(--ck-text-dim)' }}>
                                ₹{data.receipt.collected.toLocaleString('en-IN')} total UPI · Excludes pending, unweighed, cancelled &amp; test orders
                              </div>
                            </div>
                            <button
                              type="button"
                              className="ck-btn-secondary"
                              style={{ padding: '5px 10px', fontSize: 12 }}
                              onClick={() => handleOrdersSubChange('all')}
                            >
                              <X size={13} /> Clear
                            </button>
                          </div>
                          <B2CTab
                            rows={data.collectedPaymentRows}
                            allRows={data.collectedPaymentRows}
                            search={b2cSearch}
                            onClearSearch={() => setB2cSearch('')}
                            focusId={focusId}
                            range={range}
                            initialFilter="all"
                            stage="all"
                            onStageChange={() => {}}
                            onManageBags={openOrderBagsModal}
                            onOpenOrderEditor={openOrderEditor}
                            activeStore={activeStore}
                            permissions={effectivePerms}
                            isAdmin={isAdmin}
                            isDeveloper={isDeveloper}
                            isViewer={isViewer}
                            isCollectedView={true}
                          />
                        </div>
                      ) : ordersSub === 'walkins' ? (
                        <B2CTab
                          rows={walkInRows}
                          allRows={data.b2cRows}
                          search={b2cSearch}
                          onClearSearch={() => setB2cSearch('')}
                          focusId={focusId}
                          range={range}
                          initialFilter={b2cFilter}
                          stage="all"
                          onStageChange={() => {}}
                          onManageBags={openOrderBagsModal}
                          onOpenOrderEditor={openOrderEditor}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                          isWalkInView={true}
                        />
                      ) : (
                        <B2CTab
                          rows={ordersSub === 'sub_orders' ? subRows : riderRows}
                          allRows={data.b2cRows}
                          search={b2cSearch}
                          onClearSearch={() => setB2cSearch('')}
                          focusId={focusId}
                          range={range}
                          initialFilter={b2cFilter}
                          stage={ordersSub === 'sub_orders' ? (b2cStage.startsWith('sub-') ? b2cStage.slice(4) : 'placed') : ordersSub}
                          onStageChange={(s) => {
                            if (ordersSub === 'sub_orders') setB2cStage(`sub-${s}`);
                            else {
                              setB2cStage(s);
                              setOrdersSub(s);
                            }
                          }}
                          onManageBags={openOrderBagsModal}
                          onOpenOrderEditor={openOrderEditor}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                        />
                      )
                    ) : tab === 'dispatch' ? (
                      <DispatchBoardTab
                        initialBucket={dispatchIntent.bucket}
                        initialRiderId={dispatchIntent.riderId}
                        onInitialHandled={() => setDispatchIntent({ bucket: '', riderId: '' })}
                        onOpenOrder={(orderId) => {
                          setTab('orders');
                          setOrdersSub('all');
                          setFocusId(orderId);
                        }}
                        onOpenOrderEditor={openOrderEditor}
                        onManageBags={openOrderBagsModal}
                        activeStore={activeStore}
                        permissions={effectivePerms}
                        isAdmin={isAdmin}
                        isDeveloper={isDeveloper}
                        isViewer={isViewer}
                      />
                    ) : showStoreViewHub ? (
                      <StoreViewHub
                        isAdmin={isAdmin}
                        isViewer={isViewer}
                        user={user}
                        permissions={effectivePerms}
                        isDeveloper={isDeveloper}
                        activeStore={activeStore}
                        section={activeStoreViewSection}
                        storeModeSection={activeStoreViewSection}
                        onSectionChange={handleStoreSectionChange}
                        selectedRack={svRack}
                        onRackChange={setSvRack}
                        pendingOrderTarget={pendingBagOrder}
                        onPendingOrderHandled={() => setPendingBagOrder(null)}
                        initialBagSearch={pendingBagSearch}
                        onBagSearchHandled={() => setPendingBagSearch('')}
                        onOpenCreateOrder={isViewer ? undefined : (({ initialBag = null, bags = null, slots = null } = {}) =>
                          setCreateOrderModal({ open: true, initialBag, bags, slots })
                        )}
                        onOpenOrderEditor={openOrderEditor}
                        onOpenCameraScanner={() => setCameraScannerOpen(true)}
                      />
                    ) : tab === 'delays_issues' ? (
                      delaysSub === 'issues' ? (
                        <IssuesTab
                          clients={hostels}
                          canDelete={effectivePerms.canDelete}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                        />
                      ) : (
                        <DelayedOnHoldTab
                          staffUser={user}
                          liveDelays={liveDelays}
                          initialIntent={delaysIntent}
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                        />
                      )
                    ) : tab === 'team_live' ? (
                      teamSub === 'riders' ? (
                        <RidersTab
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                          activeStore={activeStore}
                          liveDelays={liveDelays}
                          initialRiderId={pendingRiderId}
                          onInitialRiderHandled={() => setPendingRiderId('')}
                          onOpenRiderDispatch={(riderId) => openDispatch('pickup_today', riderId)}
                          onOpenLiveMap={() => setTeamSub('live_map')}
                        />
                      ) : (
                        <LiveTeamMapTab
                          activeStore={activeStore}
                          permissions={effectivePerms}
                          isAdmin={isAdmin}
                          isDeveloper={isDeveloper}
                          isViewer={isViewer}
                        />
                      )
                    ) : tab === 'b2b' ? (
                      <B2BTab
                        range={range}
                        entries={data.b2bEntries}
                        clients={hostels}
                        properties={properties}
                        adding={adding}
                        onAddClose={() => setAdding(false)}
                        canDelete={effectivePerms.canDelete}
                        activeStore={activeStore}
                        permissions={effectivePerms}
                        isAdmin={isAdmin}
                        isDeveloper={isDeveloper}
                        isViewer={isViewer}
                      />
                    ) : tab === 'inventory' ? (
                      <InventoryTab activeStore={activeStore} permissions={effectivePerms} isAdmin={isAdmin} isViewer={isViewer} />
                    ) : (
                      <ArchiveTab activeStore={activeStore} permissions={effectivePerms} isViewer={isViewer} />
                    )}
                  </div>
                </>
              )}
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>

      {/* Slide-Over Order Editor (replaces full-page Order Editor route) */}
      <SlideOverDrawer
        open={orderEditorOpen}
        onClose={() => setOrderEditorOpen(false)}
        title={workbenchOrderId ? `Order Editor · ${workbenchOrderId}` : 'Order Editor'}
        subtitle="Edit services, bags, weights, details & payment reconciliation"
        widthClass="max-w-[920px]"
      >
        <ErrorBoundary key={`editor-${workbenchOrderId || 'none'}`} fallbackLabel="Order Editor" onReset={() => setOrderEditorOpen(false)}>
          <div>
            <Suspense fallback={<CockpitSkeleton variant="table" rows={6} />}>
              <OrderWorkbenchTab
                initialOrderId={workbenchOrderId}
                deepLinkOrderId={workbenchOrderId}
                onOrderLoaded={(id) => setWorkbenchOrderId(id)}
                isViewer={isViewer}
                user={user}
                activeStore={activeStore}
                permissions={effectivePerms}
                isAdmin={isAdmin}
                isDeveloper={isDeveloper}
              />
            </Suspense>
          </div>
        </ErrorBoundary>
      </SlideOverDrawer>

      {/* Mobile Near-Native Bottom Navigation Bar (4 core tabs + Floating Bluish QR Scan FAB) */}
      <nav className="ck-mobile-bnav" aria-label="Mobile navigation">
        {isOutlet ? (
          <>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'outlet_overview' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); setTab('outlet_overview'); }}
            >
              <LayoutDashboard size={18} />
              <span className="ck-bnav-label">Intake</span>
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'outlet_orders' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); setTab('outlet_orders'); }}
            >
              <ClipboardList size={18} />
              <span className="ck-bnav-label">Orders</span>
            </button>
            <button
              type="button"
              className="ck-scan-fab"
              onClick={openQrScanner}
              aria-label="Scan QR or Bag"
              title="Scan QR"
            >
              <QrCode size={22} />
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'outlet_transfers' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); setTab('outlet_transfers'); }}
            >
              <ArrowLeftRight size={18} />
              <span className="ck-bnav-label">Transfers</span>
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'outlet_shelf' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); setTab('outlet_shelf'); }}
            >
              <Package size={18} />
              <span className="ck-bnav-label">Shelf</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'overview' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); go('overview'); }}
            >
              <LayoutDashboard size={18} />
              <span className="ck-bnav-label">Overview</span>
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'orders' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); go('orders'); }}
            >
              <ClipboardList size={18} />
              <span className="ck-bnav-label">Orders</span>
            </button>
            <button
              type="button"
              className="ck-scan-fab"
              onClick={openQrScanner}
              aria-label="Scan Bag QR"
              title="Scan Bag QR"
            >
              <QrCode size={22} />
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'dispatch' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); openDispatch('pickup_today', 'all'); }}
            >
              <Truck size={18} />
              <span className="ck-bnav-label">Dispatch</span>
            </button>
            <button
              type="button"
              className={`ck-bnav-btn ${tab === 'floor' ? 'is-active' : ''}`}
              onClick={() => { setMobileMoreOpen(false); setTab('floor'); }}
            >
              <Grid3X3 size={18} />
              <span className="ck-bnav-label">Floor</span>
            </button>
          </>
        )}
      </nav>

      {/* Mobile More Sheet (CSS animated, zero framer-motion) */}
      {moreSheet.mounted && (
        <div
          key="ck-mobile-more-backdrop"
          onClick={() => setMobileMoreOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 8500,
            background: 'var(--ck-backdrop)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'flex-end',
            opacity: moreSheet.visible ? 1 : 0,
            transition: 'opacity 160ms ease',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More navigation options"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxHeight: '80vh',
              overflowY: 'auto',
              background: 'var(--ck-surface)',
              borderTop: '1px solid var(--ck-border-strong)',
              borderRadius: '20px 20px 0 0',
              padding: '16px 16px calc(22px + env(safe-area-inset-bottom, 0px))',
              boxShadow: 'var(--ck-shadow-lg)',
              transform: moreSheet.visible ? 'translate3d(0, 0, 0)' : 'translate3d(0, 100%, 0)',
              transition: 'transform 200ms cubic-bezier(0.22, 0.8, 0.2, 1)',
              willChange: 'transform',
            }}
          >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ck-text)' }}>
                    {activeStore.label}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ck-text-dim)' }}>{user?.email} · {roleLabel}</div>
                </div>
                <button type="button" className="ck-icon-btn" aria-label="Close menu" onClick={() => setMobileMoreOpen(false)}>
                  <X size={16} />
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                {navTabs.map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => { setMobileMoreOpen(false); go(t.id); }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '11px 12px',
                        borderRadius: 11,
                        border: `1px solid ${active ? 'var(--ck-accent-border)' : 'var(--ck-border)'}`,
                        background: active ? 'var(--ck-accent-soft)' : 'var(--ck-surface-2)',
                        color: active ? 'var(--ck-accent-2)' : 'var(--ck-text)',
                        fontWeight: 600,
                        fontSize: 12.5,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <Icon size={15} />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--ck-border)' }}>
                {!isViewer && (
                  <button
                    type="button"
                    className="ck-btn-primary"
                    style={{ flex: '1 1 100%' }}
                    onClick={() => {
                      setMobileMoreOpen(false);
                      setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null });
                    }}
                  >
                    <Plus size={15} /> Create Order
                  </button>
                )}
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ flex: '1 1 100%' }}
                  onClick={() => { setMobileMoreOpen(false); setLogicGuideMode('guide'); setLogicGuideOpen(true); }}
                >
                  <HelpCircle size={14} /> Help &amp; Logic Guide
                </button>
                <MobileMoreUtilityButtons onClose={() => setMobileMoreOpen(false)} />
                {canSeeDeletionReports && (
                  <button
                    type="button"
                    className="ck-btn-secondary"
                    style={{ flex: 1 }}
                    onClick={() => { setMobileMoreOpen(false); setActiveDeletionReport(null); setDeletionModalOpen(true); }}
                  >
                    <ShieldAlert size={14} /> Deletion Reports
                  </button>
                )}
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ flex: 1 }}
                  onClick={() => { setMobileMoreOpen(false); setSettingsModalOpen(true); }}
                >
                  <Settings size={14} /> Settings
                </button>
                <button
                  type="button"
                  className="ck-btn-secondary"
                  style={{ flex: '1 1 100%' }}
                  onClick={() => { setMobileMoreOpen(false); handleSignOut(); }}
                >
                  <LogOut size={14} /> Sign out
                </button>
              </div>
          </div>
        </div>
      )}

      {/* Created Order Banner */}
      {orderCreatedBanner && (
        <div
          className="ck-fixed-bottom-left"
          style={{
            position: 'fixed',
            zIndex: 9500,
            background: 'var(--ck-surface-2)',
            color: 'var(--ck-text)',
            border: '1px solid var(--ck-accent-border)',
            borderRadius: 12,
            padding: '10px 14px',
            boxShadow: 'var(--ck-shadow-md)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          <span>{orderCreatedBanner}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setOrderCreatedBanner(null)}
            style={{ background: 'transparent', border: 'none', color: 'var(--ck-accent-2)', cursor: 'pointer', padding: 2 }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {createOrderModal.open && (
        <ErrorBoundary
          fallbackLabel="Create Order sheet"
          onReset={() => setCreateOrderModal({ open: false, initialBag: null, bags: null, slots: null })}
        >
          <Suspense fallback={null}>
            <CreateWalkInOrderSheet
              initialBag={createOrderModal.initialBag}
              freeBags={createOrderModal.bags}
              slots={createOrderModal.slots}
              recentRows={data.b2cRows}
              activeStore={activeStore}
              onCreated={(created) => {
                const ordNum = created?.globalOrderNumber ? `#${created.globalOrderNumber}` : '';
                const bagTxt = created?.linkedBags?.length
                  ? ` · Linked ${created.linkedBags.map((b) => b.bagCode).join(', ')}`
                  : '';
                setOrderCreatedBanner(`Order ${ordNum} created${bagTxt}`);
                if (orderBannerTimerRef.current) window.clearTimeout(orderBannerTimerRef.current);
                orderBannerTimerRef.current = window.setTimeout(() => setOrderCreatedBanner(null), 5000);
                if (!isOutlet && created?.id) {
                  setFocusId(created.id);
                  setTab('orders');
                  setOrdersSub('all');
                }
              }}
              onClose={() => setCreateOrderModal({ open: false, initialBag: null, bags: null, slots: null })}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Post-deletion quick report banner (Admin only) */}
      {canSeeDeletionReports && deletionToast && (
        <div
          className="ck-fixed-bottom-right"
          style={{
            position: 'fixed',
            zIndex: 9500,
            background: 'var(--ck-surface-2)',
            border: '1px solid var(--ck-border-strong)',
            color: 'var(--ck-text)',
            borderRadius: 14,
            padding: '12px 16px',
            boxShadow: 'var(--ck-shadow-lg)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            maxWidth: 460,
            flexWrap: 'wrap',
          }}
        >
          <ShieldAlert size={18} style={{ color: 'var(--ck-accent-2)', flexShrink: 0 }} />
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>Deletion Report Saved</div>
            <div style={{ fontSize: 11, color: 'var(--ck-text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {deletionToast.actionLabel}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {effectivePerms.canExportData && (
              <button
                type="button"
                className="ck-btn-secondary"
                style={{ padding: '5px 10px', fontSize: 11 }}
                onClick={() => downloadDeletionReportCsv(deletionToast)}
              >
                <Download size={12} /> CSV
              </button>
            )}
            <button
              type="button"
              className="ck-btn-primary"
              style={{ padding: '5px 10px', fontSize: 11 }}
              onClick={() => {
                setActiveDeletionReport(deletionToast);
                setDeletionModalOpen(true);
                setDeletionToast(null);
              }}
            >
              View Report
            </button>
            <button
              type="button"
              onClick={() => setDeletionToast(null)}
              aria-label="Dismiss"
              style={{ background: 'transparent', color: 'var(--ck-text-muted)', border: 'none', padding: 4, cursor: 'pointer' }}
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Deletion Reports Modal (Strictly Admin-only) */}
      {canSeeDeletionReports && deletionModalOpen && (
        <ErrorBoundary
          fallbackLabel="Deletion Reports"
          onReset={() => { setDeletionModalOpen(false); setActiveDeletionReport(null); }}
        >
          <Suspense fallback={null}>
            <DeletionReportsModal
              initialReport={activeDeletionReport}
              canExportData={effectivePerms.canExportData}
              onClose={() => { setDeletionModalOpen(false); setActiveDeletionReport(null); }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Unified Global Search Modal (Cmd+K / Ctrl+K / /all) */}
      {globalSearchOpen && (
        <ErrorBoundary
          fallbackLabel="Global Search"
          onReset={() => { setGlobalSearchOpen(false); setGlobalSearchSeed(''); }}
        >
          <Suspense fallback={null}>
            <GlobalSearchModal
            open={globalSearchOpen}
            initialQuery={globalSearchSeed}
            onClose={() => {
              setGlobalSearchOpen(false);
              setGlobalSearchSeed('');
            }}
            b2cRows={data.b2cRows}
            b2bEntries={data.b2bEntries}
            onSelectOrder={(o) => {
              closeAllDrawers();
              openGlobalOrderDetails(o);
            }}
            onSelectB2b={(entry) => {
              closeAllDrawers();
              if (!isOutlet) {
                setTab('b2b');
                if (entry?.id) setFocusId(entry.id);
              }
            }}
            onSelectCustomer={(c) => {
              openGlobalCustomer(c);
            }}
            onSelectRider={(r) => {
              closeAllDrawers();
              if (!isOutlet) {
                setTab('team_live');
                setTeamSub('riders');
              }
              setPendingRiderId(String(r?.id || r?.riderId || r?.uid || '').trim());
            }}
            onSelectBag={(b) => {
              closeAllDrawers();
              if (isOutlet) {
                setTab('outlet_shelf');
              } else {
                setTab('floor');
                setSvSection('bags');
              }
              setPendingBagSearch(String(b?.short_code || b?.bagCode || b?.bag_code || b?.code || b?.id || '').trim());
            }}
            isOutlet={isOutlet}
            isAdmin={isAdmin}
            isDeveloper={isDeveloper}
            canSwitchStores={canSwitchStores}
            canSeeDeletionReports={canSeeDeletionReports}
            stores={stores}
            activeStore={activeStore}
            theme={theme}
            onNavigateTab={(nextTab, nextSub) => {
              if (nextTab === 'orders' && nextSub) {
                setTab('orders');
                if (nextSub.startsWith('subscribers:')) {
                  setOrdersSub('subscribers');
                  setSubscribersTabView(nextSub.split(':')[1] || 'subscriptions');
                } else {
                  handleOrdersSubChange(nextSub);
                }
                return;
              }
              if (nextTab === 'floor' && nextSub) {
                setTab('floor');
                setSvSection(nextSub);
                return;
              }
              if (nextTab === 'delays_issues' && nextSub) {
                setTab('delays_issues');
                setDelaysSub(nextSub);
                return;
              }
              if (nextTab === 'team_live' && nextSub) {
                setTab('team_live');
                setTeamSub(nextSub);
                return;
              }
              go(nextTab);
            }}
            onOpenSettings={(settingsTab = 'print') => {
              setSettingsInitialTab(settingsTab);
              setSettingsModalOpen(true);
            }}
            onToggleTheme={toggleTheme}
            onSelectStore={handleSelectStore}
            onOpenCreateOrder={() => setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null })}
            onOpenScanner={openQrScanner}
            onOpenDeletionReports={() => { setActiveDeletionReport(null); setDeletionModalOpen(true); }}
            onAddB2b={() => { setTab('b2b'); setAdding(true); }}
            onSignOut={handleSignOut}
          />
        </Suspense>
        </ErrorBoundary>
      )}

      {/* Camera QR Scanner Modal (Mobile FAB + Topbar + Floor/Scan) */}
      {cameraScannerOpen && (
        <ErrorBoundary fallbackLabel="QR Scanner" onReset={closeCameraScanner}>
          <Suspense fallback={null}>
            <CameraQrScannerModal
              open={cameraScannerOpen}
              onClose={closeCameraScanner}
              onScan={handleCameraScanResult}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Unified Settings Modal (Print/Prefs/Lock: all staff | Security: Admin-only | Maps API: Dev-only) */}
      {settingsModalOpen && (
        <ErrorBoundary fallbackLabel="Settings modal" onReset={closeSettingsModal}>
          <Suspense fallback={null}>
            <ManagerSettingsModal
              userUid={user?.uid || null}
              userEmail={user?.email || ''}
              isAdmin={isAdmin}
              isDeveloper={isDeveloper}
              theme={theme}
              initialTab={settingsInitialTab}
              onToggleTheme={toggleTheme}
              onClose={closeSettingsModal}
              onPasswordChanged={(msg) => {
                setSettingsModalOpen(false);
                handleForcedLogout(msg);
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {/* Help, Shortcuts & Logic Guide Drawer */}
      {logicGuideOpen && (
        <ErrorBoundary key={`guide-${logicGuideOpen ? 'open' : 'closed'}`} fallbackLabel="Help & Logic Guide" onReset={() => setLogicGuideOpen(false)}>
          <Suspense fallback={null}>
            <ManagerLogicGuideDrawer
              open={logicGuideOpen}
              onClose={() => setLogicGuideOpen(false)}
              initialGroup={tab === 'inventory' ? 'inventory' : tab}
              initialMode={logicGuideMode}
              isDeveloper={isDeveloper}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Global Uniform Order Details Drawer (portaled at z-index 9400) */}
      {globalOrderDetails && (
        <ErrorBoundary key={`details-${globalOrderDetails.id}`} fallbackLabel="Order Details drawer" onReset={closeGlobalOrderDetails}>
          <Suspense fallback={null}>
            <GlobalOrderDetailsHost
              target={globalOrderDetails}
              onClose={closeGlobalOrderDetails}
              onManageBags={openOrderBagsModal}
              onOpenCustomer={openGlobalCustomer}
              onOpenRider={openGlobalRider}
              onOpenBag={openGlobalBag}
              onOpenOrderEditor={openOrderEditor}
              showRawPhone={Boolean(isAdmin || isDeveloper)}
              isAdmin={isAdmin}
              isDeveloper={isDeveloper}
              isViewer={isViewer}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Global Interconnected Customer Dossier Drawer (portaled at z-index 9250) */}
      {globalCustomer && (
        <ErrorBoundary fallbackLabel="Customer Dossier drawer" onReset={() => setGlobalCustomer(null)}>
          <Suspense fallback={null}>
            <CustomerDrawer
              customer={globalCustomer}
              categories={data.categories}
              onClose={() => setGlobalCustomer(null)}
            />
          </Suspense>
        </ErrorBoundary>
      )}

          </div>
          </OpsNavigationProvider>
        </ScreenLockProvider>
      </ConsoleNoticeProvider>
    </ConsolePreferencesProvider>
  );
}
