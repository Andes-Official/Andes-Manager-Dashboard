import React, { Suspense, useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus, Loader2, Users, LogOut, Boxes, LayoutDashboard, Building2, Archive, AlertCircle, AlertTriangle, Search, X, Clock, ShieldAlert, Settings, Download, Store,
  Grid3X3, Star, Layers, QrCode, Package, Footprints, WashingMachine, Columns3, Navigation, ClipboardList, MapPin, FileEdit, Truck,
} from 'lucide-react';
import OverviewTab from './components/Ops/OverviewTab';
import { stageOf, isSubscriptionRow } from './lib/orders';
import DeletionReportsModal from './components/Ops/DeletionReportsModal';
import ManagerSettingsModal from './components/ManagerSettingsModal';
import DeployUpdateBanner from './components/DeployUpdateBanner';
import PreviewEnvBadge from './components/PreviewEnvBadge';
import { downloadDeletionReportCsv } from './lib/deletionReports';
import ErrorBoundary from './components/ErrorBoundary';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { RangeBar, todayStr, rangeLabel } from './components/Ops/shared';
import useRangeData, { clearRangeCache } from './hooks/useDayData';
import {
  fetchSubscribers, subscribeHostels, subscribeB2bProperties, subscribeAuth, subscribeStaffSession, signIn, signOut,
  isAllowedUser, isManagerUser, resolveManagerAccess, auth,
  readMgrForcedLogoutNotice, setMgrForcedLogoutNotice, mgrRevokeReasonMessage,
} from './firebase';

// Lazy-load heavy tabs & Store View so initial load stays tiny and switching stays fast.
const StoreViewHub = lazyWithRetry(() => import('./components/StoreView/StoreViewHub'));
const CreateWalkInOrderSheet = lazyWithRetry(() => import('./components/Ops/CreateWalkInOrderSheet'));
const InventoryTab = lazyWithRetry(() => import('./components/Inventory/InventoryTab'));
const B2CTab = lazyWithRetry(() => import('./components/Ops/B2CTab'));
const AllOrdersTab = lazyWithRetry(() => import('./components/Ops/AllOrdersTab'));
const DispatchBoardTab = lazyWithRetry(() => import('./components/Ops/DispatchBoardTab'));
const OrderWorkbenchTab = lazyWithRetry(() => import('./components/Ops/OrderWorkbenchTab'));
const DelayedOnHoldTab = lazyWithRetry(() => import('./components/Ops/DelayedOnHoldTab'));
const SubscribersTab = lazyWithRetry(() => import('./components/Ops/SubscribersTab'));
const B2BTab = lazyWithRetry(() => import('./components/Ops/B2BTab'));
const IssuesTab = lazyWithRetry(() => import('./components/Issues/IssuesTab'));
const RidersTab = lazyWithRetry(() => import('./components/Ops/RidersTab'));
const LiveTeamMapTab = lazyWithRetry(() => import('./components/Ops/LiveTeamMapTab'));
const ArchiveTab = lazyWithRetry(() => import('./components/Ops/ArchiveTab'));
const GlobalSearchModal = lazyWithRetry(() => import('./components/Ops/GlobalSearchModal'));

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, title: 'Dashboard Overview' },
  { id: 'dispatch', label: 'Pickup & Delivery', icon: Truck, title: 'Pickups & Deliveries' },
  { id: 'all_orders', label: 'All Orders', icon: ClipboardList, title: 'All Orders' },
  { id: 'order_editor', label: 'Order Editor', icon: FileEdit, title: 'Order Editor & Reconciliation' },
  { id: 'b2b', label: 'B2B', icon: Building2, title: 'B2B Entries' },
  { id: 'b2c', label: 'B2C', icon: Users, title: 'B2C Orders' },
  { id: 'delayed_hold', label: 'Delayed & On Hold', icon: AlertTriangle, title: 'Delayed & On Hold' },
  { id: 'riders', label: 'Riders', icon: Navigation, title: 'Riders & Auto-Assign' },
  { id: 'live_map', label: 'Live Map', icon: MapPin, title: 'Live Team Map (Riders & Workers)' },
  { id: 'issues', label: 'Issues', icon: AlertCircle, title: 'Operations Issues' },
  // Hidden from the menu (the pages and their code are kept). To show them again,
  // add these two entries back to this list:
  //   { id: 'inventory', label: 'Inventory', icon: Boxes, title: 'Inventory' },
  //   { id: 'archive', label: 'Archive', icon: Archive, title: 'Archive' },
];
const DAY_TABS = ['overview', 'b2b', 'b2c'];
// B2C has two sections, chosen from the sidebar: regular orders (three lists by stage)
// and subscription (the subscribers, and the orders placed on plans).
const B2C_STAGES = [
  { id: 'placed', label: 'Order placed' },
  { id: 'pickedup', label: 'Picked up' },
  { id: 'delivered', label: 'Delivered' },
];
// The subscription orders have the same three lists as regular orders (ids start with "sub-").
const SUB_VIEWS = [
  { id: 'subscribers', label: 'Subscribers' },
  { id: 'sub-placed', label: 'Order placed' },
  { id: 'sub-pickedup', label: 'Picked up' },
  { id: 'sub-delivered', label: 'Delivered' },
];
const STORE_SIDEBAR_SECTIONS = [
  { id: 'floor', label: 'Floor Map & Racks', icon: Grid3X3 },
  { id: 'priority', label: 'Priority Queue', icon: Star },
  { id: 'orders', label: 'Store Orders (B2C)', icon: Layers },
  { id: 'scan', label: 'Scan / Lookup Bag', icon: QrCode },
  { id: 'bags', label: 'Jute Bags & Stickers', icon: Package },
  { id: 'footwear', label: 'Footwear & Bags', icon: Footprints },
  { id: 'live_board', label: 'Live Activity Board', icon: Columns3 },
  { id: 'live_map', label: 'Live Team Map', icon: MapPin },
  { id: 'ops', label: 'Workers & Shifts', icon: WashingMachine },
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
};

const FULL_PERMISSIONS = {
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
};
const istDay = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

const SEARCH_HISTORY_KEY = 'andes_mgr_b2c_search_history_v1';
const MAX_SEARCH_HISTORY = 12;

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

/** Persistent, top-level B2C search bar with per-device search history and /all slash command. */
function B2cSearchBar({ value, onChange, loading, totalLoaded, onOpenGlobalSearch }) {
  const inputRef = useRef(null);
  const wrapRef = useRef(null);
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

  // Auto-save settled queries (after 1.2s pause) so normal typing builds device history automatically.
  useEffect(() => {
    const q = String(value || '').trim();
    if (q.length < 2 || q.startsWith('/')) return undefined;
    const t = setTimeout(() => saveQuery(q), 1200);
    return () => clearTimeout(t);
  }, [value]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = String(document.activeElement?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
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
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <div className={`b2c-search-bar ${value ? 'has-query' : ''}`}>
        <Search size={17} className="b2c-search-icon" />
        <input
          ref={inputRef}
          type="text"
          className="b2c-search-input"
          placeholder="Search B2C orders… or type /all to search everything"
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
          {loading ? (
            <span className="b2c-search-pill">
              <Loader2 size={12} className="spin" /> Loading…
            </span>
          ) : (
            !value && onOpenGlobalSearch ? (
              <button
                type="button"
                className="b2c-search-kbd"
                style={{ cursor: 'pointer', border: '1px solid #cbd5e1', background: '#f8fafc', padding: '2px 7px' }}
                title="Type /all or press Ctrl+K to search everything"
                onClick={() => triggerGlobal('')}
              >
                /all
              </button>
            ) : (
              !value && totalLoaded > 0 && (
                <span className="b2c-search-kbd" title="Press / to search">/</span>
              )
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
            position: 'absolute', left: 0, right: 0, top: 'calc(100% + 6px)', zIndex: 40,
            background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12,
            boxShadow: '0 10px 25px rgba(15,23,42,0.12)', overflow: 'hidden',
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
                borderBottom: filteredHistory.length > 0 && !isSlashInput ? '1px solid #f1f5f9' : 'none',
                background: isSlashInput ? '#eff6ff' : '#f8fafc',
                color: '#0f172a',
                fontSize: 12.5,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 800, fontSize: 11.5, color: '#1d4ed8', background: '#dbeafe', padding: '1px 6px', borderRadius: 5 }}>/all</span>
                <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {slashRemainder
                    ? `Search everything for “${slashRemainder}”`
                    : 'Search everything (Orders, B2B, Customers, Riders & Bags)'}
                </span>
              </span>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b', flexShrink: 0 }}>Enter</span>
            </button>
          )}
          {!isSlashInput && filteredHistory.length > 0 && (
            <>
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '6px 12px', borderBottom: '1px solid #f1f5f9', fontSize: 11, color: '#64748b', fontWeight: 700,
              }}>
                <span>Recent searches (this device)</span>
                <button
                  type="button"
                  onClick={clearHistory}
                  style={{ border: 'none', background: 'transparent', color: '#dc2626', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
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
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                      padding: '8px 12px', cursor: 'pointer', fontSize: 13, color: '#0f172a',
                      borderBottom: '1px solid #f8fafc',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <Clock size={13} style={{ color: '#94a3b8', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item}</span>
                    </span>
                    <button
                      type="button"
                      onClick={(e) => removeHistoryItem(item, e)}
                      title="Remove from history"
                      style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', padding: 2 }}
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

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = checking
  const [authError, setAuthError] = useState('');
  const readUrlState = () => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const modeParam = sp.get('mode') === 'store' ? 'store' : 'manager';
      const tabParam = sp.get('tab');
      const validTab = TABS.some((t) => t.id === tabParam) ? tabParam : 'overview';
      const fromParam = sp.get('from');
      const toParam = sp.get('to');
      const isoRe = /^\d{4}-\d{2}-\d{2}$/;
      const today = todayStr();
      const stageParam = sp.get('stage') || 'placed';
      const validStages = new Set([...B2C_STAGES.map((s) => s.id), 'placed', 'pickedup', 'delivered']);
      const filterParam = sp.get('filter') || 'all';
      return {
        mode: modeParam,
        tab: validTab,
        range: {
          from: isoRe.test(fromParam || '') ? fromParam : today,
          to: isoRe.test(toParam || '') ? (toParam >= (isoRe.test(fromParam || '') ? fromParam : today) ? toParam : today) : today,
        },
        stage: validStages.has(stageParam) ? stageParam : 'placed',
        filter: filterParam,
        sv: sp.get('sv') || 'floor',
        rack: sp.get('rack') || '',
      };
    } catch {
      const today = todayStr();
      return { mode: 'manager', tab: 'overview', range: { from: today, to: today }, stage: 'placed', filter: 'all', sv: 'floor', rack: '' };
    }
  };
  const initialUrl = useMemo(() => readUrlState(), []);
  const pendingAuthErrorRef = useRef('');
  const [tab, setTab] = useState(initialUrl.tab);
  const [workspaceMode, setWorkspaceMode] = useState(initialUrl.mode); // 'manager' | 'store'
  const [range, setRange] = useState(initialUrl.range);
  const [focusId, setFocusId] = useState(null);
  const [workbenchOrderId, setWorkbenchOrderId] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('order') || ''; } catch { return ''; }
  });
  const [b2cFilter, setB2cFilter] = useState(initialUrl.filter);
  const [b2cStage, setB2cStage] = useState(initialUrl.stage);
  const [svSection, setSvSection] = useState(initialUrl.sv);
  const [svRack, setSvRack] = useState(initialUrl.rack);
  const [b2cSearch, setB2cSearch] = useState('');
  const [subsLight, setSubsLight] = useState(null); // everyone who bought a plan (amounts only)
  const [adding, setAdding] = useState(false);
  const [createOrderModal, setCreateOrderModal] = useState({ open: false, initialBag: null, bags: null, slots: null });
  const [pendingBagOrder, setPendingBagOrder] = useState(null);
  const [pendingRiderId, setPendingRiderId] = useState('');
  const [dispatchIntent, setDispatchIntent] = useState({ bucket: '', riderId: '' });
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
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchSeed, setGlobalSearchSeed] = useState('');
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const openGlobalSearch = (seed = '') => {
    setGlobalSearchSeed(String(seed || ''));
    setGlobalSearchOpen(true);
  };
  const [forcedNotice, setForcedNotice] = useState(() => readMgrForcedLogoutNotice());
  const forcingLogoutRef = useRef(false);
  const lastTokenCheckRef = useRef(0);

  const clearLocalDashboardCaches = () => {
    clearRangeCache();
    import('./components/Ops/SubscribersTab').then((m) => m.clearSubscribersCache?.()).catch(() => {});
    import('./components/Ops/CustomerDrawer').then((m) => m.clearCustomerDrawerCaches?.()).catch(() => {});
    try {
      window.sessionStorage.removeItem('andes_mgr_subs_light_v1');
      window.localStorage.removeItem('andes_mgr_subscribers_cache_v1');
    } catch {
      // ignore storage clear failures
    }
    setSubsLight(null);
  };

  const handleForcedLogout = (message) => {
    if (forcingLogoutRef.current) return;
    forcingLogoutRef.current = true;
    const msg = String(message || mgrRevokeReasonMessage('password_changed'));
    try {
      setSettingsModalOpen(false);
      setMgrForcedLogoutNotice(msg);
      setForcedNotice(msg);
      pendingAuthErrorRef.current = '';
      setAuthError('');
      clearLocalDashboardCaches();
      setLoginPassword('');
      signOut({ forced: true });
    } finally {
      window.setTimeout(() => { forcingLogoutRef.current = false; }, 1000);
    }
  };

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
    permissions: { ...EMPTY_PERMISSIONS },
  });
  const isViewer = accessState.role === 'admin_viewer';
  const isAdmin = Boolean(user && (isAllowedUser(user) || accessState.isAdmin));
  const permissions = useMemo(() => {
    if (user && isAllowedUser(user)) {
      return { ...FULL_PERMISSIONS };
    }
    return accessState.permissions || { ...EMPTY_PERMISSIONS };
  }, [user, accessState.permissions]);
  const canUseApp = Boolean(user && (isAllowedUser(user) || isManagerUser(user) || accessState.allowed));
  const data = useRangeData(range, canUseApp && workspaceMode === 'manager');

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
        setAccessState({
          checked: true,
          allowed: false,
          isAdmin: false,
          isDeveloper: false,
          role: '',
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
  }, []);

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
  }, []);

  /* B2B client names (only load when on B2B, Overview, Issues, or Add modal) */
  const needB2bProps = canUseApp && workspaceMode === 'manager' && (tab === 'b2b' || tab === 'overview' || tab === 'issues' || adding);
  useEffect(() => (needB2bProps ? subscribeHostels(setHostels) : undefined), [needB2bProps]);
  useEffect(() => (needB2bProps ? subscribeB2bProperties(setProperties) : undefined), [needB2bProps]);

  /* subscription purchases, cached 5 mins in sessionStorage for instant load */
  useEffect(() => {
    if (!canUseApp || workspaceMode !== 'manager') return;
    const cacheKey = 'andes_mgr_subs_light_v1';
    try {
      const raw = window.sessionStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.data)) {
          setSubsLight(parsed.data);
          if (Date.now() - (parsed.at || 0) < 5 * 60 * 1000) return;
        }
      }
    } catch {
      // ignore cache errors
    }
    fetchSubscribers({ light: true })
      .then((rows) => {
        setSubsLight(rows);
        try {
          window.sessionStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data: rows }));
        } catch {
          // ignore
        }
      })
      .catch((err) => {
        console.error(err);
        setSubsLight((prev) => prev ?? []);
      });
  }, [canUseApp, workspaceMode]);

  const go = (t, id = null, filter = 'all') => {
    setTab(t); setFocusId(id);
    // Opening B2C from the menu starts on Order placed; jumping to one order opens its own list.
    if (t === 'b2c') {
      const target = id && data.b2cRows.find((r) => r.id === id);
      const st = target ? stageOf(target) : null;
      const filterStageMap = {
        pickedup: 'pickedup',
        awaiting: 'pickedup',
        bagdiff: 'pickedup',
        delivered: 'delivered',
      };
      const base = (st && st !== 'cancelled')
        ? st
        : (filterStageMap[filter] || 'placed');
      const nextFilter = filter === 'pickedup' || filter === 'delivered' ? 'all' : filter;
      setB2cFilter(nextFilter);
      setB2cStage(target && isSubscriptionRow(target) ? `sub-${base}` : base);
    } else {
      setB2cFilter(filter);
    }
  };

  useEffect(() => {
    try {
      const sp = new URLSearchParams();
      if (workspaceMode === 'store') sp.set('mode', 'store');
      if (tab && tab !== 'overview') sp.set('tab', tab);
      const today = todayStr();
      if (range?.from && range.from !== today) sp.set('from', range.from);
      if (range?.to && range.to !== today) sp.set('to', range.to);
      if (tab === 'b2c') {
        if (b2cStage && b2cStage !== 'placed') sp.set('stage', b2cStage);
        if (b2cFilter && b2cFilter !== 'all') sp.set('filter', b2cFilter);
      }
      if (workspaceMode === 'store') {
        if (svSection) sp.set('sv', svSection);
        if (svRack) sp.set('rack', svRack);
      }
      const nextSearch = sp.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // ignore URL sync errors
    }
  }, [workspaceMode, tab, range?.from, range?.to, b2cStage, b2cFilter, svSection, svRack]);

  useEffect(() => {
    const onPopState = () => {
      const next = readUrlState();
      setWorkspaceMode(next.mode);
      setTab(next.tab);
      setRange(next.range);
      setB2cStage(next.stage);
      setB2cFilter(next.filter);
      setSvSection(next.sv);
      setSvRack(next.rack);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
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
    setMgrForcedLogoutNotice('');
    setForcedNotice('');
    signOut();
    clearLocalDashboardCaches();
    setLoginEmail('');
    setLoginPassword('');
  };

  if (user === undefined || (user && !accessState.checked)) {
    return (
      <div className="layout-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <div className="loading-state"><Loader2 size={22} className="spin" /><span>Checking auth…</span></div>
      </div>
    );
  }

  if (!canUseApp) {
    return (
      <div className="layout-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', padding: 16 }}>
        <DeployUpdateBanner />
        <PreviewEnvBadge />
        <div style={{ width: '100%', maxWidth: 380, background: '#fff', borderRadius: 16, padding: 24, boxShadow: '0 10px 30px rgba(15,23,42,0.08)' }}>
          <div className="sidebar-title" style={{ color: '#0f172a', marginBottom: 4 }}>Andes Manager Portal</div>
          <p style={{ fontSize: 13, color: '#64748b', marginBottom: 16 }}>Sign in with the manager or admin account.</p>
          {forcedNotice && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                background: '#fffbeb',
                border: '1px solid #f59e0b',
                borderRadius: 12,
                padding: '10px 12px',
                marginBottom: 14,
                color: '#78350f',
                fontSize: 12,
                lineHeight: 1.45,
              }}
            >
              <AlertTriangle size={16} style={{ color: '#d97706', flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 700, color: '#92400e', marginBottom: 2 }}>Session signed out</div>
                <div>{forcedNotice}</div>
              </div>
            </div>
          )}
          <form onSubmit={handleSignIn} style={{ width: '100%' }}>
            <div className="form-row">
              <label className="form-label">Email</label>
              <input className="form-input" type="email" placeholder="you@andes.co.in"
                value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} autoFocus />
            </div>
            <div className="form-row">
              <label className="form-label">Password</label>
              <input className="form-input" type="password" placeholder="••••••••"
                value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
            </div>
            {authError && <div className="form-error" style={{ textAlign: 'center', marginBottom: 10 }}>{authError}</div>}
            <button className="btn-primary" type="submit" style={{ width: '100%' }} disabled={loginLoading}>
              {loginLoading ? <><Loader2 size={16} className="spin" /> Signing in…</> : 'Sign in'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const current = TABS.find((t) => t.id === tab) || TABS[0];
  const isDayTab = DAY_TABS.includes(tab);
  const toVerify = data.b2cRows.filter((r) => r.status === 'pending' || r.status === 'changed').length
    + data.b2bEntries.filter((e) => e.status === 'pending').length;
  const regularRows = data.b2cRows.filter((r) => !isSubscriptionRow(r));
  const subRows = data.b2cRows.filter((r) => isSubscriptionRow(r));
  const stageCounts = { placed: 0, pickedup: 0, delivered: 0 };
  regularRows.forEach((r) => { const st = stageOf(r); if (stageCounts[st] !== undefined) stageCounts[st] += 1; });
  const subStageCounts = { placed: 0, pickedup: 0, delivered: 0 };
  subRows.forEach((r) => { const st = stageOf(r); if (subStageCounts[st] !== undefined) subStageCounts[st] += 1; });
  const isSubOrdersView = b2cStage.startsWith('sub-');
  const subscriptionRevenue = (() => {
    const inRange = (subsLight || []).filter((s) => s.startMs && istDay(s.startMs) >= range.from && istDay(s.startMs) <= range.to);
    return { amount: inRange.reduce((t, s) => t + (s.amount || 0), 0), count: inRange.length, loaded: subsLight !== null };
  })();
  const isRegularView = b2cStage !== 'subscribers';
  const openStoreSection = (sec) => {
    setWorkspaceMode('store');
    setSvSection(sec);
  };
  const openOrderBagsModal = (row) => {
    if (!row?.id) return;
    setPendingBagOrder({ order: { id: row.id, ...(row.order || {}) }, nonce: Date.now() });
    setWorkspaceMode('store');
    setSvSection('bags');
  };
  const openOrderEditor = (orderId) => {
    const id = String(orderId?.id || orderId || '').trim();
    if (!id) return;
    setWorkbenchOrderId(id);
    setWorkspaceMode('manager');
    setTab('order_editor');
  };
  const openDispatch = (bucket = 'pickup_today', riderId = 'all') => {
    setDispatchIntent({ bucket: bucket || 'pickup_today', riderId: riderId || 'all' });
    setWorkspaceMode('manager');
    setTab('dispatch');
  };
  const addButton = tab === 'b2b' ? (
    <button className="btn-action-primary" onClick={() => setAdding(true)}>
      <Plus size={16} /><span>Add B2B entry</span>
    </button>
  ) : (tab === 'b2c' || tab === 'all_orders' || tab === 'overview') ? (
    <button
      className="btn-action-primary"
      onClick={() => setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null })}
    >
      <Plus size={16} /><span>Create Order</span>
    </button>
  ) : null;

  return (
    <div className="layout-container">
      <DeployUpdateBanner />
      <PreviewEnvBadge />

      {/* 1. WIDESCREEN SIDEBAR */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <img className="sidebar-logo-img" src="/andes-logo.png" alt="Andes" />
          </div>

          <div className="sidebar-mode-wrap">
            <div className="sidebar-mode-switch">
              <button
                type="button"
                className={`sidebar-mode-btn ${workspaceMode === 'manager' ? 'active' : ''}`}
                onClick={() => setWorkspaceMode('manager')}
                title="Manager View"
              >
                <LayoutDashboard size={13} />
                <span>Manager</span>
              </button>
              <button
                type="button"
                className={`sidebar-mode-btn ${workspaceMode === 'store' ? 'active' : ''}`}
                onClick={() => setWorkspaceMode('store')}
                title="Store View"
              >
                <Store size={13} />
                <span>Store</span>
              </button>
            </div>
          </div>

          {workspaceMode === 'manager' && (
          <nav className="sidebar-menu">
            {TABS.map(({ id, label, icon: Icon }) => (
              <React.Fragment key={id}>
                <button className={`menu-item ${tab === id ? 'active' : ''}`} onClick={() => go(id)}>
                  <Icon size={18} />
                  <span>{label}</span>
                </button>
                {id === 'b2c' && tab === 'b2c' && (
                  <div className="menu-sub">
                    <div className="menu-sub-head">Regular orders</div>
                    {B2C_STAGES.map((s) => (
                      <button key={s.id} className={`menu-sub-item ${b2cStage === s.id ? 'active' : ''}`} onClick={() => { setB2cStage(s.id); setFocusId(null); }}>
                        <span>{s.label}</span>
                        <span className="menu-sub-count">{stageCounts[s.id]}</span>
                      </button>
                    ))}
                    <div className="menu-sub-head">Subscription</div>
                    {SUB_VIEWS.map((s) => (
                      <button key={s.id} className={`menu-sub-item ${b2cStage === s.id ? 'active' : ''}`} onClick={() => { setB2cStage(s.id); setFocusId(null); }}>
                        <span>{s.label}</span>
                        <span className="menu-sub-count">{s.id === 'subscribers' ? (subsLight ? subsLight.length : '…') : subStageCounts[s.id.slice(4)]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </React.Fragment>
            ))}
            <div style={{ padding: '12px 12px 4px', fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#93c5fd' }}>
              Bags &amp; Store
            </div>
            <button type="button" className="menu-item" onClick={() => openStoreSection('bags')}>
              <Package size={18} />
              <span>Jute Bags &amp; QR</span>
            </button>
            <button type="button" className="menu-item" onClick={() => openStoreSection('scan')}>
              <QrCode size={18} />
              <span>Scan / Lookup Bag</span>
            </button>
            <button type="button" className="menu-item" onClick={() => openStoreSection('floor')}>
              <Grid3X3 size={18} />
              <span>Floor Map &amp; Racks</span>
            </button>
          </nav>
          )}
          {workspaceMode === 'store' && (
            <nav className="sidebar-menu">
              <div style={{ padding: '4px 12px 8px', fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#93c5fd' }}>
                Store Operations
              </div>
              {STORE_SIDEBAR_SECTIONS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  className={`menu-item ${svSection === id ? 'active' : ''}`}
                  onClick={() => setSvSection(id)}
                >
                  <Icon size={17} />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          )}
        </div>

        <div className="sidebar-profile">
          {user?.email && (
            <div className="sidebar-user-card" title={`${user.email} (${isAdmin ? 'Admin' : (accessState.role || 'manager')})`}>
              <div className="sidebar-user-email">{user.email}</div>
              <div className="sidebar-user-role">
                {(isAdmin ? 'ADMIN' : String(accessState.role || 'manager').toUpperCase())}
                {accessState.isDeveloper && isAdmin ? ' · DEV' : ''}
              </div>
            </div>
          )}
          <button
            className="menu-item"
            onClick={() => { setActiveDeletionReport(null); setDeletionModalOpen(true); }}
            title="View saved deletion audit reports"
          >
            <ShieldAlert size={18} />
            <span>Deletion Reports</span>
          </button>
          <button
            className="menu-item"
            onClick={() => setSettingsModalOpen(true)}
            title="Print settings, security & password"
          >
            <Settings size={18} />
            <span>Settings</span>
          </button>
          <button className="menu-item" onClick={handleSignOut} title="Sign out">
            <LogOut size={18} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* 2. MAIN AREA */}
      <main className="main-area">

        {/* Desktop Header */}
        {workspaceMode === 'store' ? (
        <header className="main-header">
          <div className="main-title-wrap">
            <h1>Andes Now Store · Live Floor Cockpit</h1>
            <p>Everything from the Store app + interactive ground-floor B2C rack map</p>
          </div>
          <div className="header-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-action-primary"
              style={{ background: '#1e3a8a', borderColor: '#1e3a8a' }}
              onClick={() => setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null })}
            >
              <Plus size={16} /><span>Create Order</span>
            </button>
            <button type="button" className="btn-action-primary" onClick={() => setWorkspaceMode('manager')}>
              Switch to Manager View
            </button>
          </div>
        </header>
        ) : (
        <header className="main-header">
          <div className="main-title-wrap">
            <h1>{current.title}</h1>
            <p>{isDayTab
              ? `${rangeLabel(range)} · ${toVerify ? `${toVerify} to verify` : 'all verified'}`
              : tab === 'dispatch' ? 'Today, delayed & upcoming pickups and deliveries · live counts & per-rider breakdown'
              : tab === 'all_orders' ? 'Live incoming orders & complete history · click any order for controls'
              : tab === 'order_editor' ? 'Enter any order number to edit services, bags, weights, details & payment reconciliation'
              : tab === 'delayed_hold' ? 'Delayed deliveries & customer-denied holds · WhatsApp/call logging & disposition actions'
              : tab === 'live_map' ? 'Live GPS positions & daily trails for all riders and store workers'
              : tab === 'issues' ? 'Report & monitor B2B and B2C operational issues'
              : tab === 'inventory' ? 'Daily stock, cleanliness, vehicle & utility log' : 'Old hand-typed records'}</p>
          </div>
          <div className="header-actions">{addButton}</div>
        </header>
        )}

        {/* Mobile Header (Hidden on Desktop) */}
        <div className="mobile-topbar">
          <div className="brand" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <img className="sidebar-logo-img" src="/andes-logo.png" alt="Andes" style={{ width: 36, height: 36 }} />
            <div style={{ display: 'inline-flex', background: '#f1f5f9', padding: 3, borderRadius: 10 }}>
              <button type="button" onClick={() => setWorkspaceMode('manager')} style={{ border: 'none', borderRadius: 7, padding: '4px 9px', fontSize: 11, fontWeight: 800, background: workspaceMode === 'manager' ? '#2563eb' : 'transparent', color: workspaceMode === 'manager' ? '#fff' : '#475569' }}>Manager</button>
              <button type="button" onClick={() => setWorkspaceMode('store')} style={{ border: 'none', borderRadius: 7, padding: '4px 9px', fontSize: 11, fontWeight: 800, background: workspaceMode === 'store' ? '#2563eb' : 'transparent', color: workspaceMode === 'store' ? '#fff' : '#475569' }}>Store</button>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="icon-btn"
              onClick={() => setGlobalSearchOpen(true)}
              title="Search everything"
              aria-label="Search everything"
            >
              <Search size={16} />
            </button>
            <button
              className="icon-btn"
              onClick={() => { setActiveDeletionReport(null); setDeletionModalOpen(true); }}
              title="Deletion Reports"
            >
              <ShieldAlert size={16} />
            </button>
            <button
              className="icon-btn"
              onClick={() => setSettingsModalOpen(true)}
              title="Settings"
            >
              <Settings size={16} />
            </button>
            <button className="icon-btn" onClick={handleSignOut} title="Sign out"><LogOut size={16} /></button>
          </div>
        </div>

        {/* Mobile Navigation Tabs (Hidden on Desktop) */}
        {workspaceMode === 'manager' && (
        <nav className="mobile-tabs">
          {TABS.map((t) => (
            <button key={t.id} className={`mobile-tab-btn ${tab === t.id ? 'active' : ''}`} onClick={() => go(t.id)}>{t.label}</button>
          ))}
          <button type="button" className="mobile-tab-btn" onClick={() => openStoreSection('bags')}>Jute Bags</button>
        </nav>
        )}
        {workspaceMode === 'manager' && tab === 'b2c' && (
          <nav className="mobile-tabs mobile-subtabs" style={{ overflowX: 'auto' }}>
            {[...B2C_STAGES, ...SUB_VIEWS].map((s) => (
              <button key={s.id} className={`mobile-tab-btn ${b2cStage === s.id ? 'active' : ''}`} style={{ whiteSpace: 'nowrap', padding: '8px 10px' }} onClick={() => { setB2cStage(s.id); setFocusId(null); }}>
                {s.id.startsWith('sub-') ? `Sub: ${s.label}` : s.label}
              </button>
            ))}
          </nav>
        )}
        {workspaceMode === 'store' && (
          <nav className="mobile-tabs mobile-subtabs" style={{ overflowX: 'auto' }}>
            {STORE_SIDEBAR_SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`mobile-tab-btn ${svSection === s.id ? 'active' : ''}`}
                style={{ whiteSpace: 'nowrap', padding: '8px 10px' }}
                onClick={() => setSvSection(s.id)}
              >
                {s.label}
              </button>
            ))}
          </nav>
        )}

        {/* Active Tab Panel */}
        <div className="tab-content-panel">
          <ErrorBoundary key={`${workspaceMode}-${tab}`}>
            <Suspense fallback={<div className="loading-state"><Loader2 size={20} className="spin" /><span>Loading view…</span></div>}>
            {workspaceMode === 'store' ? (
              <StoreViewHub
                isAdmin={isAdmin}
                isViewer={isViewer}
                user={user}
                permissions={permissions}
                section={svSection}
                onSectionChange={setSvSection}
                selectedRack={svRack}
                onRackChange={setSvRack}
                pendingOrderTarget={pendingBagOrder}
                onPendingOrderHandled={() => setPendingBagOrder(null)}
                initialBagSearch={pendingBagSearch}
                onBagSearchHandled={() => setPendingBagSearch('')}
                onOpenCreateOrder={({ initialBag = null, bags = null, slots = null } = {}) =>
                  setCreateOrderModal({ open: true, initialBag, bags, slots })
                }
                onOpenOrderEditor={openOrderEditor}
              />
            ) : (
            <>
            {tab === 'b2c' && b2cStage !== 'subscribers' && (
              <B2cSearchBar
                value={b2cSearch}
                onChange={setB2cSearch}
                loading={data.loading}
                totalLoaded={data.b2cRows.length}
                onOpenGlobalSearch={openGlobalSearch}
              />
            )}
            {isDayTab && <RangeBar range={range} hideDates={false} onChange={(r) => { setRange(r); setFocusId(null); }} />}
            {isDayTab && data.error && <div className="form-error" style={{ marginBottom: 12 }}>{data.error}</div>}
            {isDayTab && data.loading ? (
              <div className="loading-state"><Loader2 size={22} className="spin" /><span>Loading {rangeLabel(range)}…</span></div>
            ) : tab === 'overview' ? (
              <OverviewTab b2c={data.b2c} b2bSum={data.b2bSum} rows={data.b2cRows} range={range} onGo={go} subscriptions={subscriptionRevenue} />
            ) : tab === 'dispatch' ? (
              <DispatchBoardTab
                initialBucket={dispatchIntent.bucket}
                initialRiderId={dispatchIntent.riderId}
                onInitialHandled={() => setDispatchIntent({ bucket: '', riderId: '' })}
                onOpenOrder={(orderId) => {
                  setWorkspaceMode('manager');
                  setTab('all_orders');
                  setFocusId(orderId);
                }}
                onOpenOrderEditor={openOrderEditor}
                onManageBags={openOrderBagsModal}
              />
            ) : tab === 'all_orders' ? (
              <AllOrdersTab focusId={focusId} onManageBags={openOrderBagsModal} onOpenGlobalSearch={openGlobalSearch} onOpenOrderEditor={openOrderEditor} onOpenDispatch={(bucket, rId) => openDispatch(bucket, rId)} />
            ) : tab === 'order_editor' ? (
              <OrderWorkbenchTab
                initialOrderId={workbenchOrderId}
                onOrderLoaded={(id) => setWorkbenchOrderId(id)}
                isViewer={isViewer}
                user={user}
              />
            ) : tab === 'delayed_hold' ? (
              <DelayedOnHoldTab staffUser={user} />
            ) : tab === 'b2b' ? (
              <B2BTab range={range} entries={data.b2bEntries} clients={hostels} properties={properties} adding={adding} onAddClose={() => setAdding(false)} canDelete={permissions.canDelete} />
            ) : tab === 'b2c' && b2cStage === 'subscribers' ? (
              <SubscribersTab />
            ) : tab === 'b2c' ? (
              <B2CTab
                rows={isSubOrdersView ? subRows : regularRows}
                allRows={data.b2cRows}
                search={b2cSearch}
                onClearSearch={() => setB2cSearch('')}
                focusId={focusId}
                range={range}
                initialFilter={b2cFilter}
                stage={isSubOrdersView ? b2cStage.slice(4) : b2cStage}
                onStageChange={(s) => setB2cStage(isSubOrdersView ? `sub-${s}` : s)}
                onManageBags={openOrderBagsModal}
                onOpenOrderEditor={openOrderEditor}
              />
            ) : tab === 'riders' ? (
              <RidersTab
                permissions={permissions}
                isAdmin={isAdmin}
                isDeveloper={accessState.isDeveloper}
                isViewer={isViewer}
                initialRiderId={pendingRiderId}
                onInitialRiderHandled={() => setPendingRiderId('')}
                onOpenRiderDispatch={(riderId) => openDispatch('pickup_today', riderId)}
              />
            ) : tab === 'live_map' ? (
              <LiveTeamMapTab />
            ) : tab === 'issues' ? (
              <IssuesTab clients={hostels} canDelete={permissions.canDelete} />
            ) : tab === 'inventory' ? (
              <InventoryTab />
            ) : (
              <ArchiveTab />
            )}
            </>
            )}
            </Suspense>
          </ErrorBoundary>
        </div>

      </main>

      {/* Mobile Floating Action Button (FAB) */}
      {(workspaceMode === 'store' || tab === 'all_orders' || (!data.loading && (tab === 'b2b' || tab === 'b2c' || tab === 'overview'))) && (
        <button
          className="fab"
          onClick={() => {
            if (workspaceMode === 'manager' && tab === 'b2b') setAdding(true);
            else setCreateOrderModal({ open: true, initialBag: null, bags: null, slots: null });
          }}
        >
          <Plus size={20} /> <span>{workspaceMode === 'manager' && tab === 'b2b' ? 'Add B2B entry' : 'Create Order'}</span>
        </button>
      )}

      {orderCreatedBanner && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            left: 20,
            zIndex: 9500,
            background: '#0b1329',
            color: '#fff',
            borderRadius: 12,
            padding: '10px 14px',
            boxShadow: '0 14px 32px rgba(15, 23, 42, 0.3)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 12.5,
            fontWeight: 700,
          }}
        >
          <span>{orderCreatedBanner}</span>
          <button
            type="button"
            onClick={() => setOrderCreatedBanner(null)}
            style={{ background: 'transparent', border: 'none', color: '#93c5fd', cursor: 'pointer', padding: 2 }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {createOrderModal.open && (
        <Suspense fallback={null}>
          <CreateWalkInOrderSheet
            initialBag={createOrderModal.initialBag}
            freeBags={createOrderModal.bags}
            slots={createOrderModal.slots}
            recentRows={data.b2cRows}
            onCreated={(created) => {
              const ordNum = created?.globalOrderNumber ? `#${created.globalOrderNumber}` : '';
              const bagTxt = created?.linkedBags?.length
                ? ` · Linked ${created.linkedBags.map((b) => b.bagCode).join(', ')}`
                : '';
              setOrderCreatedBanner(`Order ${ordNum} created${bagTxt}`);
              window.setTimeout(() => setOrderCreatedBanner(null), 5000);
              if (workspaceMode === 'manager' && created?.id) {
                setFocusId(created.id);
                if (tab !== 'all_orders') setTab('b2c');
                setB2cFilter('all');
              }
            }}
            onClose={() => setCreateOrderModal({ open: false, initialBag: null, bags: null, slots: null })}
          />
        </Suspense>
      )}

      {/* Post-deletion quick report banner */}
      {deletionToast && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 20,
            zIndex: 9500,
            background: '#0f172a',
            color: '#fff',
            borderRadius: 14,
            padding: '12px 16px',
            boxShadow: '0 18px 40px rgba(15, 23, 42, 0.35)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            maxWidth: 460,
            flexWrap: 'wrap',
          }}
        >
          <ShieldAlert size={18} style={{ color: '#60a5fa', flexShrink: 0 }} />
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 800 }}>Deletion Report Saved</div>
            <div style={{ fontSize: 11, color: '#cbd5e1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {deletionToast.actionLabel}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {permissions.canExportData && (
              <button
                type="button"
                onClick={() => downloadDeletionReportCsv(deletionToast)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(255,255,255,0.12)', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
              >
                <Download size={12} /> CSV
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveDeletionReport(deletionToast);
                setDeletionModalOpen(true);
                setDeletionToast(null);
              }}
              style={{ background: '#2563eb', color: '#ffffff', border: 'none', borderRadius: 8, padding: '6px 10px', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
            >
              View Report
            </button>
            <button
              type="button"
              onClick={() => setDeletionToast(null)}
              aria-label="Dismiss"
              style={{ background: 'transparent', color: '#94a3b8', border: 'none', padding: 4, cursor: 'pointer' }}
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Deletion Reports Modal */}
      {deletionModalOpen && (
        <DeletionReportsModal
          initialReport={activeDeletionReport}
          canExportData={permissions.canExportData}
          onClose={() => { setDeletionModalOpen(false); setActiveDeletionReport(null); }}
        />
      )}

      {/* Mobile-only native bottom navigation bar (hidden on desktop) */}
      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {workspaceMode === 'manager' ? (
          <>
            <button type="button" className={`mobile-bnav-btn ${tab === 'overview' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); go('overview'); }}>
              <LayoutDashboard size={17} />
              <span>Overview</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${tab === 'dispatch' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); openDispatch('pickup_today', 'all'); }}>
              <Truck size={17} />
              <span>Dispatch</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${tab === 'all_orders' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); go('all_orders'); }}>
              <ClipboardList size={17} />
              <span>Orders</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${tab === 'riders' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); go('riders'); }}>
              <Navigation size={17} />
              <span>Riders</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${mobileMoreOpen ? 'active' : ''}`} onClick={() => setMobileMoreOpen((v) => !v)}>
              <Grid3X3 size={17} />
              <span>More</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" className={`mobile-bnav-btn ${svSection === 'floor' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); setSvSection('floor'); }}>
              <Grid3X3 size={17} />
              <span>Floor</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${svSection === 'priority' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); setSvSection('priority'); }}>
              <Star size={17} />
              <span>Priority</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${svSection === 'orders' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); setSvSection('orders'); }}>
              <Layers size={17} />
              <span>Orders</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${svSection === 'bags' ? 'active' : ''}`} onClick={() => { setMobileMoreOpen(false); setSvSection('bags'); }}>
              <Package size={17} />
              <span>Bags</span>
            </button>
            <button type="button" className={`mobile-bnav-btn ${mobileMoreOpen ? 'active' : ''}`} onClick={() => setMobileMoreOpen((v) => !v)}>
              <Store size={17} />
              <span>More</span>
            </button>
          </>
        )}
      </nav>

      {/* Mobile More Sheet (strictly bluish) */}
      {mobileMoreOpen && (
        <div
          onClick={() => setMobileMoreOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(11, 19, 41, 0.55)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'flex-end',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxHeight: '78vh',
              overflowY: 'auto',
              background: '#ffffff',
              borderRadius: '20px 20px 0 0',
              padding: '16px 16px calc(20px + env(safe-area-inset-bottom, 0px))',
              boxShadow: '0 -12px 36px rgba(11, 19, 41, 0.25)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: 15, color: '#0b1329' }}>
                {workspaceMode === 'manager' ? 'All Manager Sections' : 'All Store Sections'}
              </strong>
              <button type="button" onClick={() => setMobileMoreOpen(false)} style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, padding: 6, color: '#334155', cursor: 'pointer' }}>
                <X size={16} />
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
              {workspaceMode === 'manager' ? (
                <>
                  {TABS.map((t) => {
                    const Icon = t.icon;
                    const active = tab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => { setMobileMoreOpen(false); go(t.id); }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '11px 12px', borderRadius: 12,
                          border: `1px solid ${active ? '#2563eb' : '#e2e8f0'}`,
                          background: active ? '#eff6ff' : '#f8fafc',
                          color: active ? '#1d4ed8' : '#0f172a',
                          fontWeight: 800, fontSize: 12.5, cursor: 'pointer', textAlign: 'left',
                        }}
                      >
                        <Icon size={15} /><span>{t.label}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => { setMobileMoreOpen(false); openStoreSection('bags'); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 12px', borderRadius: 12, border: '1px solid #e2e8f0', background: '#f8fafc', color: '#0f172a', fontWeight: 800, fontSize: 12.5, cursor: 'pointer' }}
                  >
                    <QrCode size={15} /><span>Jute Bags &amp; QR</span>
                  </button>
                </>
              ) : (
                STORE_SIDEBAR_SECTIONS.map((s) => {
                  const Icon = s.icon;
                  const active = svSection === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => { setMobileMoreOpen(false); setSvSection(s.id); }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8, padding: '11px 12px', borderRadius: 12,
                        border: `1px solid ${active ? '#2563eb' : '#e2e8f0'}`,
                        background: active ? '#eff6ff' : '#f8fafc',
                        color: active ? '#1d4ed8' : '#0f172a',
                        fontWeight: 800, fontSize: 12.5, cursor: 'pointer', textAlign: 'left',
                      }}
                    >
                      <Icon size={15} /><span>{s.label}</span>
                    </button>
                  );
                })
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid #e2e8f0' }}>
              <button
                type="button"
                onClick={() => { setMobileMoreOpen(false); setActiveDeletionReport(null); setDeletionModalOpen(true); }}
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 12px', borderRadius: 10, border: '1px solid #cbd5e1', background: '#ffffff', color: '#334155', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
              >
                <ShieldAlert size={14} /> Deletion Reports
              </button>
              <button
                type="button"
                onClick={() => { setMobileMoreOpen(false); setSettingsModalOpen(true); }}
                style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 12px', borderRadius: 10, border: '1px solid #2563eb', background: '#eff6ff', color: '#1d4ed8', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
              >
                <Settings size={14} /> Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified Global Search Modal (Ctrl+K / Search everything) */}
      {globalSearchOpen && (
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
              setWorkspaceMode('manager');
              setTab('all_orders');
              setFocusId(o.id);
            }}
            onSelectB2b={() => {
              setWorkspaceMode('manager');
              setTab('b2b');
            }}
            onSelectCustomer={(c) => {
              setWorkspaceMode('manager');
              setTab('b2c');
              setB2cStage('placed');
              setB2cSearch(c.phone || c.name || '');
            }}
            onSelectRider={(r) => {
              setWorkspaceMode('manager');
              setTab('riders');
              setPendingRiderId(String(r?.id || r?.riderId || r?.uid || '').trim());
            }}
            onSelectBag={(b) => {
              setWorkspaceMode('store');
              setSvSection('bags');
              setPendingBagSearch(String(b?.short_code || b?.bagCode || b?.id || '').trim());
            }}
          />
        </Suspense>
      )}

      {/* Unified Settings Modal (Print Settings, Security & Password, Maps) */}
      {settingsModalOpen && (
        <ManagerSettingsModal
          userUid={user?.uid || null}
          userEmail={user?.email || ''}
          isAdmin={Boolean(accessState.isAdmin)}
          isDeveloper={Boolean(accessState.isDeveloper)}
          onClose={() => setSettingsModalOpen(false)}
          onPasswordChanged={(msg) => {
            setSettingsModalOpen(false);
            handleForcedLogout(msg);
          }}
        />
      )}

    </div>
  );
}
