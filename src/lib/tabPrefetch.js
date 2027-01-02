// Shared lazy tab importers so App.jsx, initial t=0ms prefetch, and idle prefetch
// always warm the exact same Vite dynamic import chunks.
export const MANAGER_TAB_IMPORTERS = {
  overview: () => import('../components/Ops/OverviewTab'),
  all_orders: () => import('../components/Ops/AllOrdersTab'),
  b2c: () => import('../components/Ops/B2CTab'),
  dispatch: () => import('../components/Ops/DispatchBoardTab'),
  floor: () => import('../components/StoreView/StoreViewHub'),
  delays: () => import('../components/Ops/DelayedOnHoldTab'),
  issues: () => import('../components/Issues/IssuesTab'),
  live_board: () => import('../components/StoreView/StoreViewHub'),
  live_map: () => import('../components/Ops/LiveTeamMapTab'),
  b2b: () => import('../components/Ops/B2BTab'),
  outlet_overview: () => import('../components/Outlet/OutletOverviewIntake'),
};

const prefetched = new Set();
let idleScheduled = false;

function isSaveDataEnabled() {
  return typeof navigator !== 'undefined' && Boolean(navigator.connection?.saveData);
}

export function prefetchManagerTab(key) {
  if (!key || prefetched.has(key)) return;
  const loader = MANAGER_TAB_IMPORTERS[key];
  if (!loader || isSaveDataEnabled()) return;
  prefetched.add(key);
  try {
    Promise.resolve(loader()).catch(() => {
      prefetched.delete(key);
    });
  } catch {
    prefetched.delete(key);
  }
}

export function prefetchInitialManagerTab() {
  if (typeof window === 'undefined' || isSaveDataEnabled()) return;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    const rawTab = sp.get('tab') || '';
    const rawSub = sp.get('sub') || '';
    const rawSv = sp.get('sv') || '';

    let key = 'overview';
    if (rawTab === 'outlet_overview' || rawTab === 'outlet_orders' || rawTab === 'outlet_transfers' || rawTab === 'outlet_pickup' || rawTab === 'outlet_issues') {
      key = 'outlet_overview';
    } else if (rawTab === 'orders' || rawTab === 'all_orders') {
      key = rawSub && rawSub !== 'all' && rawSub !== 'subscribers' ? 'b2c' : 'all_orders';
    } else if (rawTab === 'b2c') {
      key = 'b2c';
    } else if (rawTab === 'dispatch') {
      key = 'dispatch';
    } else if (rawTab === 'floor' || rawTab === 'store_view') {
      key = rawSv === 'orders' ? 'all_orders' : 'floor';
    } else if (rawTab === 'delays_issues' || rawTab === 'delayed_hold') {
      key = rawSub === 'issues' ? 'issues' : 'delays';
    } else if (rawTab === 'team_live') {
      key = rawSv === 'live_map' ? 'live_map' : 'live_board';
    } else if (rawTab === 'b2b') {
      key = 'b2b';
    }
    prefetchManagerTab(key);
  } catch {
    prefetchManagerTab('overview');
  }
}

export function scheduleIdleManagerPrefetch(activeTab = 'overview') {
  if (typeof window === 'undefined' || idleScheduled || isSaveDataEnabled()) return;
  idleScheduled = true;
  const queue = ['overview', 'all_orders', 'floor'].filter((k) => k !== activeTab);
  const runNext = () => {
    if (!queue.length) return;
    const next = queue.shift();
    prefetchManagerTab(next);
    if (queue.length) {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(runNext, { timeout: 3000 });
      } else {
        window.setTimeout(runNext, 1200);
      }
    }
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(runNext, { timeout: 2500 });
  } else {
    window.setTimeout(runNext, 1500);
  }
}
