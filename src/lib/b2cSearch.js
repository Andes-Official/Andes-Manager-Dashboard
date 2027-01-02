// Fast, in-memory, zero-DB-hit search index with typo-tolerant fuzzy matching
// and match highlighting for B2C orders.

const VERIFY_LABELS = {
  pending: 'To verify',
  verified: 'Verified',
  changed: 'Changed by rider',
  cancelled: 'Cancelled',
};

const STAGE_LABELS = {
  placed: 'Order placed',
  pickedup: 'Picked up',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export function tokenizeQuery(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return [];
  return [...new Set(s.split(/\s+/).filter(Boolean))];
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const isNumericToken = (t) => /^#?₹?\d+([.,]\d+)?$/.test(t);
const hasLetter = (t) => /[a-z]/i.test(t);

let _edPrev2 = new Int32Array(64);
let _edPrev1 = new Int32Array(64);
let _edCurr = new Int32Array(64);

function ensureEdRows(len) {
  if (_edCurr.length < len) {
    const nextCap = Math.max(len, _edCurr.length * 2);
    _edPrev2 = new Int32Array(nextCap);
    _edPrev1 = new Int32Array(nextCap);
    _edCurr = new Int32Array(nextCap);
  }
}

/**
 * Bounded Damerau-Levenshtein distance (supports insertions, deletions,
 * substitutions, and adjacent transpositions like "shrit" <-> "shirt").
 * Returns `maxDist + 1` early if exceeded. Uses 3 reusable Int32Array scratch rows.
 */
function editDistance(a, b, maxDist) {
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (al === 0) return bl;
  if (bl === 0) return al;

  ensureEdRows(bl + 1);
  let prev2 = _edPrev2;
  let prev1 = _edPrev1;
  let curr = _edCurr;
  for (let j = 0; j <= bl; j += 1) prev1[j] = j;

  for (let i = 1; i <= al; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const aChar = a.charCodeAt(i - 1);
    const aPrevChar = i > 1 ? a.charCodeAt(i - 2) : -1;
    for (let j = 1; j <= bl; j += 1) {
      const bChar = b.charCodeAt(j - 1);
      const cost = aChar === bChar ? 0 : 1;
      let val = prev1[j] + 1;
      const ins = curr[j - 1] + 1;
      if (ins < val) val = ins;
      const sub = prev1[j - 1] + cost;
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && aChar === b.charCodeAt(j - 2) && aPrevChar === bChar) {
        const trans = prev2[j - 2] + 1;
        if (trans < val) val = trans;
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }
  return prev1[bl];
}

function maxFuzzyDistance(token) {
  if (token.length < 3 || isNumericToken(token) || !hasLetter(token)) return 0;
  return token.length >= 6 ? 2 : 1;
}

/**
 * Scores how well `token` matches a single field (`{ lower, words }`).
 * Returns 0 for no match, 100-120 for exact substring/prefix matches, 50-75 for fuzzy matches.
 */
function scoreTokenInField(field, token) {
  if (field.lower.includes(token)) {
    // Boost exact word / word-prefix hits over mid-word substring hits
    for (let i = 0; i < field.words.length; i += 1) {
      const w = field.words[i];
      if (w === token) return 120;
      if (w.startsWith(token)) return 110;
    }
    return 100;
  }

  const maxDist = maxFuzzyDistance(token);
  if (maxDist === 0) return 0;

  let best = 0;
  for (let i = 0; i < field.words.length; i += 1) {
    const w = field.words[i];
    if (w.length < 3) continue;
    // Compare against the full word, or the word's prefix when user is mid-typing
    const distFull = editDistance(token, w, maxDist);
    let dist = distFull;
    if (dist > maxDist && w.length > token.length) {
      const prefixLen = Math.min(w.length, token.length + 1);
      dist = Math.min(
        editDistance(token, w.slice(0, token.length), maxDist),
        editDistance(token, w.slice(0, prefixLen), maxDist),
      );
    }
    if (dist <= maxDist) {
      const s = dist === 1 ? 75 : 55;
      if (s === 75) return 75;
      if (s > best) best = s;
    }
  }
  return best;
}

const EXACT_RX_CACHE = new Map();
const EXACT_RX_CACHE_MAX = 128;

function getExactHighlightMeta(tokens) {
  const key = tokens.join('\0');
  const hit = EXACT_RX_CACHE.get(key);
  if (hit) return hit;
  const sorted = [...tokens].sort((a, b) => b.length - a.length);
  const pattern = sorted.map(escapeRegExp).filter(Boolean).join('|');
  const meta = pattern ? { re: new RegExp(`(${pattern})`, 'gi'), termSet: new Set(sorted) } : null;
  if (EXACT_RX_CACHE.size >= EXACT_RX_CACHE_MAX) {
    EXACT_RX_CACHE.delete(EXACT_RX_CACHE.keys().next().value);
  }
  if (meta) EXACT_RX_CACHE.set(key, meta);
  return meta;
}

/** Splits `text` into plain / highlighted segments (supports both exact & fuzzy word hits). */
export function splitHighlightParts(text, tokens) {
  const str = String(text ?? '');
  if (!str || !tokens?.length) return [{ text: str, hit: false }];

  // Collect exact tokens + any fuzzy-matched words present in this text
  const highlightTerms = new Set();
  const strLower = str.toLowerCase();
  let words = null;
  let hasFuzzy = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (strLower.includes(t)) {
      highlightTerms.add(t);
    } else {
      const maxDist = maxFuzzyDistance(t);
      if (maxDist > 0) {
        if (words === null) words = str.match(/[a-z0-9]+/gi) || [];
        for (let j = 0; j < words.length; j += 1) {
          const wl = words[j].toLowerCase();
          if (wl.length < 3) continue;
          const dFull = editDistance(t, wl, maxDist);
          const dPre = wl.length > t.length ? editDistance(t, wl.slice(0, t.length), maxDist) : maxDist + 1;
          if (dFull <= maxDist || dPre <= maxDist) {
            highlightTerms.add(wl);
            hasFuzzy = true;
          }
        }
      }
    }
  }

  if (highlightTerms.size === 0) return [{ text: str, hit: false }];

  let re;
  let termSet;
  if (!hasFuzzy) {
    const cached = getExactHighlightMeta(tokens);
    if (!cached) return [{ text: str, hit: false }];
    re = cached.re;
    termSet = cached.termSet;
  } else {
    const sorted = [...highlightTerms].sort((a, b) => b.length - a.length);
    const pattern = sorted.map(escapeRegExp).filter(Boolean).join('|');
    if (!pattern) return [{ text: str, hit: false }];
    re = new RegExp(`(${pattern})`, 'gi');
    termSet = new Set(sorted);
  }

  return str
    .split(re)
    .filter((p) => p.length > 0)
    .map((p) => ({
      text: p,
      hit: termSet.has(p.toLowerCase()),
    }));
}

function extractAddress(order) {
  if (!order || typeof order !== 'object') return '';
  const candidates = [
    order.formattedAddress,
    order.pickupAddress,
    order.deliveryAddress,
    order.address,
    order.customerAddress,
    order.location?.address,
    order.location?.formattedAddress,
    order.addressDetails?.fullAddress,
    order.addressDetails?.address,
    order.addressDetails?.landmark,
    order.landmark,
    order.area,
  ];
  const parts = [];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      const t = c.trim();
      if (!parts.includes(t)) parts.push(t);
    }
  }
  return parts.join(', ');
}

/**
 * Pre-indexes every searchable field of each B2C row once in memory so
 * subsequent keystrokes run in <1ms with zero Firestore reads.
 */
export function buildB2cSearchIndex(rows, { fmtDay, groupLabel, leadLabels, stageOf, isSubscriptionRow }) {
  const map = new Map();
  for (const r of rows || []) {
    const fields = [];
    const add = (label, value, extraSearch = '') => {
      const s = String(value ?? '').trim();
      if (!s) return;
      const lower = extraSearch ? `${s.toLowerCase()} ${String(extraSearch).toLowerCase()}` : s.toLowerCase();
      const words = lower.match(/[a-z0-9]+/g) || [];
      fields.push({ label, value: s, lower, words });
    };

    const shortId = `#${String(r.id || '').slice(-6).toUpperCase()}`;
    const orderNum = r.globalOrderNumber ? `#${r.globalOrderNumber}` : '';
    add('Order ID', [orderNum, shortId, r.id].filter(Boolean).join(' · '));
    add('Customer', r.customer);
    add('Phone', r.phone, String(r.phone || '').replace(/\D/g, ''));

    const riderNames = [
      r.pickupRider,
      r.deliveryRider,
      r.riderName,
      r.order?.riderName,
      r.order?.pickupRiderName,
      r.order?.deliveryRiderName,
    ].filter((x) => typeof x === 'string' && x.trim()).join(' · ');
    if (riderNames) add('Rider', riderNames);
    if (typeof r.riderPhone === 'string' && r.riderPhone) {
      add('Rider Phone', r.riderPhone, String(r.riderPhone).replace(/\D/g, ''));
    }
    const bagCodes = new Set();
    if (Array.isArray(r.order?.juteBagIds)) r.order.juteBagIds.forEach((b) => bagCodes.add(String(b || '').trim().toUpperCase()));
    if (Array.isArray(r.order?.receivedJuteBagIds)) r.order.receivedJuteBagIds.forEach((b) => bagCodes.add(String(b || '').trim().toUpperCase()));
    if (Array.isArray(r.order?.bags)) {
      r.order.bags.forEach((b) => bagCodes.add(String(b?.bagCode || b?.short_code || b?.bagId || b?.bag_id || (typeof b === 'string' ? b : '')).trim().toUpperCase()));
    }
    const bagList = [...bagCodes].filter(Boolean);
    if (bagList.length) add('Bags', bagList.join(', '));
    if (r.order?.areaKey || r.order?.area) add('Area', [r.order.areaKey, r.order.area].filter(Boolean).join(' · '));
    if (r.order?.orderSource || r.order?.orderChannel) add('Source', [r.order.orderSource, r.order.orderChannel].filter(Boolean).join(' · '));
    if (r.isDelayed || r.delayedDays > 0) add('Overdue', 'overdue delayed late');
    if (r.order?.passApplied || r.order?.andesPass) add('Andes Pass', 'andes pass vip');
    if (r.order?.subscriptionOrder || r.order?.usesSubscription) add('Subscription', 'subscription sub monthly');

    add('Order Status', r.orderStatus);
    add('Verification', VERIFY_LABELS[r.status] || r.status);

    if (r.leadSource) {
      const chLabel = leadLabels[r.leadSource] || r.leadSource;
      add('Channel', chLabel !== r.leadSource ? `${chLabel} (${r.leadSource})` : chLabel);
    }

    if (r.pickupDay) {
      add('Pickup', [fmtDay(r.pickupDay), r.pickupDay, typeof r.pickupSlot === 'string' ? r.pickupSlot : ''].filter(Boolean).join(' · '));
    }
    if (r.dropDay) {
      add('Drop', [fmtDay(r.dropDay), r.dropDay, typeof r.dropSlot === 'string' ? r.dropSlot : ''].filter(Boolean).join(' · '));
    }

    if (Array.isArray(r.lines) && r.lines.length > 0) {
      const svcText = r.lines
        .map((l) => `${l.name}${groupLabel[l.group] ? ` (${groupLabel[l.group]})` : ''}`)
        .join(', ');
      add('Services', svcText);
    }
    if (Array.isArray(r.removedServices) && r.removedServices.length > 0) {
      add('Removed Services', r.removedServices.join(', '));
    }
    if (Array.isArray(r.order?.upgrades) && r.order.upgrades.length > 0) {
      const upgText = r.order.upgrades
        .map((u) => [u.fromService, u.toService, u.itemType, u.note].filter(Boolean).join(' '))
        .join(', ');
      add('Upgrades', upgText);
    }

    if (r.payment) {
      const paySt = r.payment.status === 'paid' ? 'Paid' : r.payment.status === 'failed' ? 'Failed' : 'Unpaid';
      add('Payment', `${paySt} · ${r.payment.methodLabel || ''}`.trim());
      if (r.payment.paymentId) add('Payment ID', r.payment.paymentId);
      if (r.payment.amount != null) add('Amount', `₹${r.payment.amount}`);
      if (r.payment.notes) add('Payment Note', r.payment.notes);
    }
    if (r.order?.userId) add('Customer UID', r.order.userId);
    if (r.kg > 0) add('Weight', `${r.kg} kg`);
    if (r.clothes > 0) add('Clothes', `${r.clothes} pcs`);

    const addr = extractAddress(r.order);
    if (addr) add('Address', addr);

    if (r.rewash?.isRewash) {
      add('Rewash', [r.rewash.reason, r.rewash.note, r.rewash.parent ? `of #${r.rewash.parent}` : ''].filter(Boolean).join(' · '));
    }
    if (r.managerDelay) {
      add('Delay', [r.managerDelay.deliveryDate, r.managerDelay.reason].filter(Boolean).join(' · '));
    }
    if (Array.isArray(r.verification?.history) && r.verification.history.length > 0) {
      const reasons = r.verification.history.map((h) => h?.reason).filter(Boolean).join(' · ');
      if (reasons) add('History', reasons);
    }

    const st = stageOf(r);
    const section = isSubscriptionRow(r) ? 'Subscription' : 'Regular';
    const sectionLabel = st === 'cancelled' ? `${section} · Cancelled` : `${section} · ${STAGE_LABELS[st] || st}`;

    map.set(r.id, {
      fields,
      sectionLabel,
    });
  }
  return map;
}

/**
 * Checks whether an indexed row matches every search token (exact or fuzzy)
 * and returns a relevance score + the matching fields.
 */
export function matchB2cRow(indexed, tokens) {
  if (!indexed || !tokens?.length) return null;

  let totalScore = 0;
  let isFuzzy = false;
  const matchedFieldSet = new Set();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    let bestTokenScore = 0;

    for (let j = 0; j < indexed.fields.length; j += 1) {
      const field = indexed.fields[j];
      const s = scoreTokenInField(field, token);
      if (s > 0) {
        matchedFieldSet.add(field);
        if (s > bestTokenScore) bestTokenScore = s;
      }
    }

    if (bestTokenScore === 0) return null;
    if (bestTokenScore < 100) isFuzzy = true;
    totalScore += bestTokenScore;
  }

  return {
    score: totalScore,
    isFuzzy,
    sectionLabel: indexed.sectionLabel,
    matches: indexed.fields.filter((f) => matchedFieldSet.has(f)),
  };
}
