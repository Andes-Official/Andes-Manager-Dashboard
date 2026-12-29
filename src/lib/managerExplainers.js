/**
 * Single source of truth for Manager Dashboard formulas, algorithms, and operational rules.
 * Every rule mirrors the exact implementation in src/lib/*.js.
 */

export const MANAGER_EXPLAINERS = {
  overview: {
    tabLabel: 'Overview',
    summary: 'Live shift pipeline, pickup/receipt reconciliation, channel throughput, and floor telemetry.',
    items: [
      {
        id: 'shift_pipeline',
        title: 'Shift Pipeline & Stage Parity',
        formula: 'Placed -> Picked Up -> At Store -> Ready -> Out for Delivery -> Delivered',
        algorithm: 'Partitions non-test rider orders strictly by stage date (pickupDay for Placed/Picked Up, actualDeliveredDay for Delivered). Partially delivered orders stay active (never treated as terminal) and part-ready orders appear in Ready once any active bag finishes.',
        rules: [
          'Cancelled, rewash, test, and walk-in orders are excluded from rider pipeline counts.',
          'Confirmed and out-for-pickup orders remain in Placed until actually picked up.',
          'Part-delivered orders track each trip in partialDeliveries[] while remaining bags stay in flight.',
          'Tomorrow / future date filters never pull in yesterday\'s orders via dropDay.',
        ],
        source: 'orders.js · classifyPipelineStage(), isRowInDateRange(), partitionRangeOrders(), partialDelivery.js',
      },
      {
        id: 'bag_mismatch',
        title: 'Store Receipt & Bag Mismatch',
        formula: 'mismatch = (storeReceipt.bags !== riderPickedBags)',
        algorithm: 'Compares bags recorded by the rider during pickup against physical bags verified at the store intake counter.',
        rules: [
          'Orders without storeReceipt stay in "Awaiting Store Receipt".',
          'Each non-rewash order is counted once regardless of multiple pickup retries.',
        ],
        source: 'orders.js · receiptTotals()',
      },
      {
        id: 'rack_occupancy',
        title: 'Rack Occupancy & Bag Circulation',
        formula: 'Occupancy % = occupiedSlots / totalActiveSlots * 100',
        algorithm: 'Counts non-excluded floor racks A-J (crates CR1/CR2 are tracked separately so unassigned bags never inflate rack usage).',
        rules: [
          'A bag counts as "In Circulation" only when linked to an active order and status is not free/unassigned/returned/retired.',
          'Conflict flags are tracked separately for immediate resolution.',
        ],
        source: 'darkStore.js · bagIsInCirculation()',
      },
      {
        id: 'payments_split',
        title: 'Payments Collected (UPI vs Cash)',
        formula: 'sum(paymentEvent.amount) where event.day in range; Due = sum(amountDue) for unpaid/part-paid orders',
        algorithm: 'Credits each part-delivery payment event on the day it was actually collected (for example Day 1 partial payment + Day 2 remaining balance) and keeps orders with amountDue > 0 marked Part-Paid instead of Paid. Excludes pending, unweighed (without verified online proof), cancelled, rewash, test, and ₹0 plan-covered orders.',
        rules: [
          'Clicking Payments Collected opens settled and Day-range part-paid orders included in the tile.',
          'Orders with amountDue > 0 show "Paid ₹X · Due ₹Y" until the remaining balance is settled.',
        ],
        source: 'orders.js · getOrderPaymentEvents(), getCollectedPaymentRows(), receiptTotals(), partialDelivery.js',
      },
    ],
  },
  orders: {
    tabLabel: 'Orders',
    summary: 'Unified lifecycle order views, walk-in vs rider routing, verification, and Order Editor.',
    items: [
      {
        id: 'walkin_detection',
        title: 'Walk-In vs Rider Detection',
        formula: 'isPureStoreWalkIn = isStorePickup || deliverySelected === false || store address match',
        algorithm: 'Prevents counter self-pickup orders from appearing on rider pickup/delivery dispatch routes.',
        source: 'dispatchTracker.js · isPureStoreWalkIn()',
      },
      {
        id: 'sub_vs_pass',
        title: 'Subscriptions vs Andes Pass',
        formula: 'planKind === "perks" || planId starts with "andes_pass" -> Andes Pass',
        algorithm: 'Separates monthly laundry kg plans (Subscriptions) from perks memberships (Andes Pass) by purchase date so revenue and redemptions never double-count.',
        source: 'App.jsx & orders.js',
      },
      {
        id: 'global_search',
        title: 'Global Search (/all)',
        formula: 'Matches order #, document ID, phone, customer name, or bag code across database',
        algorithm: 'Type /all anywhere in the Orders search bar (or press Ctrl/Cmd + K) to search historical records beyond the active date window.',
        source: 'firebase.js · searchEverythingInManager()',
      },
    ],
  },
  dispatch: {
    tabLabel: 'Dispatch',
    summary: 'Pickup and delivery leg routing, active-leg rider counts, and manual lock rules.',
    items: [
      {
        id: 'dispatch_buckets',
        title: 'Dispatch Bucket Routing',
        formula: 'Pickup buckets use pickupDay · Delivery buckets use dropDay',
        algorithm: 'Splits live non-cancelled orders into Today, Delayed, Upcoming, and Store Walk-Ins using IST dates so tomorrow pickups never pollute delayed queues. Part-ready orders route to the delivery leg so riders can deliver finished bags while remaining bags finish in store.',
        rules: [
          'Future stops with pickupDay/dropDay > today IST are never flagged delayed.',
          'Part-ready and rest-of-part-delivery orders surface remaining balance banners before rider dispatch.',
          'Pure store walk-ins stay in the Store Walk-Ins bucket.',
        ],
        source: 'dispatchTracker.js · DISPATCH_BUCKETS, partialDelivery.js',
      },
      {
        id: 'active_leg_load',
        title: 'Active-Leg Rider Load Count',
        formula: 'Active Load = active pickup-leg orders + active delivery-leg orders',
        algorithm: 'Counts only the rider currently responsible for the order\'s active leg (not a union of historical pickup and delivery riders) so completed pickups stop inflating load.',
        rules: [
          'Orders locked manually (autoAssignLocked) are skipped during global re-auto-assign.',
        ],
        source: 'dispatchTracker.js & RidersTab.jsx',
      },
    ],
  },
  floor: {
    tabLabel: 'Floor & Bags',
    summary: 'Clarity Q priority scoring, 5-lane service routing, delivery racks G-J, 24h stale alerts, and conflict handling.',
    items: [
      {
        id: 'clarity_q_score',
        title: 'Clarity Q Priority Score',
        formula: 'score = Pinned(+10000) + AutoSLA(+10000) + OverdueStart(+6000) + Delayed(+5000) + Express(+3000) + StartToday(+2500) + ageHours',
        algorithm: 'Ranks every bag currently in circulation so urgent, SLA-breached, and same-day-start orders (including Shoes) surface at the top automatically.',
        rules: [
          'Multi-bag readiness checks ALL active sibling bags on the same order (e.g., 1/2 Ready vs 2/2 All Ready).',
          'Start Today explicitly includes Shoes & Bags so footwear does not lag into Day 2 (also triggers at ageHours >= 2; Overdue Start triggers at ageHours > 12).',
          'Age in hours breaks ties cleanly (oldest bag first).',
        ],
        source: 'darkStore.js · computeBagPriorityMeta()',
      },
      {
        id: 'five_lane_routing',
        title: '5-Lane Service Routing & Rack Map',
        formula: 'Service/Item -> Lane (5 lanes) -> Recommended Rack (A-F Intake/Finish, G-J Delivery)',
        algorithm: 'Maps every item or override from dark_store_config/lane_rules onto one of five workflow lanes with distinct SLAs and target shelves.',
        rules: [
          'Wash & Fold (24h SLA): Rack A intake -> Rack E folding.',
          'Wash & Iron (24h SLA): Rack A intake -> Rack D iron finishing.',
          'Iron Only (24h SLA): Rack D iron finishing.',
          'Dry Clean (24h SLA): Rack B intake/pre-treat -> Rack F finish.',
          'Shoes & Bags (48h SLA): Upper intake/ready shelves.',
          'Rack C acts as overflow when Rack A or B is full.',
        ],
        source: 'darkStore.js · WORKFLOW_LANES & resolveLaneForItem()',
      },
      {
        id: 'delivery_rack_match',
        title: 'Area-Wise Delivery Rack Assignment',
        formula: 'GPS / areaKey / address -> Pune canonical area -> Racks G-J (max 3 bags/slot)',
        algorithm: 'Assigns ready bags strictly to the Pune area rack mapped to their delivery zone. Unassigned free bags belong in Crate 1 (CR1) or Crate 2 (CR2).',
        rules: [
          'Non-crate slots enforce a hard 3-bag maximum capacity.',
          'Sun Drying and Out for Delivery bags occupy zero store shelves.',
        ],
        source: 'darkStore.js · recommendBagPlacement() & matchDeliveryRackForArea()',
      },
      {
        id: 'stale_24h',
        title: '24-Hour Stale Rack Dwell Rule',
        formula: 'isStale = dwellHours >= 24 (exempt on G-J if hold/rescheduled/future drop)',
        algorithm: 'Flags bags sitting idle on a rack slot for 24 hours or longer based on slot placement or last scan timestamp.',
        rules: [
          'Delivery racks (G-J) are exempt when the customer rescheduled, is on hold, or dropDate is in the future.',
          'Crates CR1 and CR2 are always exempt from stale alerts.',
        ],
        source: 'delayClassification.js · evaluateStaleRackBag()',
      },
      {
        id: 'bag_conflicts',
        title: 'Bag Conflict Detection & Resolution',
        formula: 'conflict_flag = true when a bag is scanned onto a new active order before freeing the previous order',
        algorithm: 'Reassigning a conflicted bag clears the conflict flags, removes it from previous rack slots, and marks the prior order Delivered only after confirmation.',
        source: 'ManagerManualBagOrderModal.jsx',
      },
    ],
  },
  delays_issues: {
    tabLabel: 'Delays & Issues',
    summary: 'Live SLA delay priority tree, walk-in isolation, Customer Delayed tracking, and issue queue.',
    items: [
      {
        id: 'delay_tree',
        title: 'Order Delay Priority Tree',
        formula: 'P0/P1/P2 Pickup (1) > P0/P1/P2 Processing (2) > P0/P1 Delivery (3) > Customer Delayed (4) > Walk-In (separate tab)',
        algorithm: 'One shared live snapshot powers the sidebar badge, Overview alert bar, and Delays & Issues tab so counts are always identical. Walk-in orders never appear in Delivery Delayed or Ops Delays.',
        rules: [
          'P0 (Critical): Pickup delayed 48h+ (2+ days), Delivery delayed 2+ days, or any Stuck order (3+ days / 72h+). Always sorted first.',
          'P1 (High): Pickup delayed 24 to 48h (1 day), Processing in-store delayed 1 to 2 days (24 to 72h), or Delivery delayed under 2 days.',
          'P2 (Early Warning): Pickup or Processing just past SLA (under 24h overdue).',
          'HOLD (Customer Delayed): Rescheduled, Not Available, Unreachable, Customer Denied, Rider Denied, or Rewash, isolated from operational delays.',
          'SLA baseline: 24h for Ultra-Fast orders, 48h for Standard orders when no explicit drop date is set.',
          'Walk-In orders sit in their own dedicated Walk-Ins tab in both Orders and Delays & Issues.',
          'Terminal orders (delivered/cancelled via status, rawStatus, or zoneStatus) and test orders are excluded immediately.',
          'Orders with pickupDay or dropDay in the future are never marked overdue.',
        ],
        source: 'delayClassification.js · classifyOrderDelay() & summarizeLiveDelays()',
      },
      {
        id: 'issues_queue',
        title: 'Operational Issues Queue',
        formula: 'Issues sorted newest-first, filtered by status/severity/channel',
        algorithm: 'Tracks B2B and B2C complaints, damage/missing-item reports, and rewash flags in manager_issues with linked order and photo evidence.',
        source: 'IssuesTab.jsx',
      },
    ],
  },
  team_live: {
    tabLabel: 'Team & Live',
    summary: 'Worker shift tracking, live activity board, rack override logs, and rider telemetry.',
    items: [
      {
        id: 'worker_shifts',
        title: 'Worker On-Floor & Shift Status',
        formula: 'On Floor = checked in today with no check-out and not on break',
        algorithm: 'Groups store workers into On Floor, On Break, and Off Shift from live store_shifts records and flags shifts past scheduled end without check-out.',
        source: 'LiveActivityBoard.jsx',
      },
      {
        id: 'rider_live_status',
        title: '12-Minute Rider Live Status',
        formula: 'Live GPS = last telemetry ping within 12 minutes',
        algorithm: 'Shows riders online/on-duty status, active-leg load count, and distance from Kothrud HQ. Riders with stale pings >12m transition out of live state.',
        source: 'RidersTab.jsx',
      },
      {
        id: 'rack_override_audit',
        title: 'Rack Override & Bag Audit Feed',
        formula: 'Logs every manual slot move, full-rack override, undo, and swap',
        algorithm: 'Captures actor, timestamp, old/new slot, and order number in bag_assignment_history for full floor accountability.',
        source: 'LiveActivityBoard.jsx',
      },
    ],
  },
  b2b: {
    tabLabel: 'B2B',
    summary: 'Hostel and commercial laundry batches with separate weight/piece verification.',
    items: [
      {
        id: 'b2b_batches',
        title: 'B2B Batch Reconciliation',
        formula: 'Total kg, pieces & revenue aggregated across verified managerB2bEntries in date range',
        algorithm: 'Groups institutional hostel and commercial batches separately from B2C retail orders so bulk weights never distort consumer AOV.',
        source: 'B2BTab.jsx',
      },
    ],
  },
  workbench: {
    tabLabel: 'Order Editor',
    summary: 'Bill math, bag-to-service sync, bagless progression, and protected server fields.',
    items: [
      {
        id: 'bill_formula',
        title: 'Order Bill & Balance Due Formula',
        formula: 'Total = perKg + perPiece + deliveryFee + convenienceFee + riderTip - discounts; amountDue = max(0, Total - walletUsed - amountPaid)',
        algorithm: 'Recomputes subtotals live when editing lines or overriding fees, keeps canonical amountDue and partialBill synced with already-paid part-delivery trips, flags refund-due if an edited total drops below paid, and blocks cancel/delete after a part delivery.',
        source: 'OrderWorkbenchTab.jsx · partialDelivery.js',
      },
      {
        id: 'bagless_and_release',
        title: 'Bagless Progression & Safe Release',
        formula: '0 attached bags allowed at any stage · Auto-release frees slots & keeps deliveredJuteBagIds',
        algorithm: 'Orders can progress and complete with or without jute bags. Deleting an order atomically frees every linked bag and decrements dark_store_slots occupancy.',
        source: 'OrderWorkbenchTab.jsx & orderBagWorkflow.js',
      },
    ],
  },
  inventory: {
    tabLabel: 'Inventory',
    summary: 'Daily chemical/consumable tracking and jute bag circulation counts.',
    items: [
      {
        id: 'inventory_override',
        title: 'Closing Stock Override',
        formula: 'Expected Closing = Opening + Received - Used (manual physical count overrides auto)',
        algorithm: 'Tracks daily consumption per item while allowing managers to record audited physical counts cleanly.',
        source: 'InventoryTab.jsx',
      },
    ],
  },
};

export const MANAGER_EXPLAINER_GROUPS = Object.entries(MANAGER_EXPLAINERS).map(([id, group]) => ({
  id,
  ...group,
}));

export function getExplainerItem(groupId, itemId) {
  const group = MANAGER_EXPLAINERS[groupId];
  if (!group) return null;
  return group.items.find((x) => x.id === itemId) || null;
}
