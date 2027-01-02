const toNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round0 = (v) => Math.round(toNum(v));
const round1 = (v) => Math.round(toNum(v) * 10) / 10;

const normKey = (v) =>
  String(v || '')
    .replace(/_(regular|instant|premium|deal)$/i, '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase();

function lookupMapValue(map, ...keys) {
  if (!map || typeof map !== 'object') return undefined;
  const entries = Object.entries(map);
  for (const rawKey of keys) {
    if (!rawKey) continue;
    if (map[rawKey] !== undefined && map[rawKey] !== null && map[rawKey] !== '') {
      return map[rawKey];
    }
    const target = normKey(rawKey);
    if (!target) continue;
    const hit = entries.find(([k]) => normKey(k) === target);
    if (hit && hit[1] !== undefined && hit[1] !== null && hit[1] !== '') {
      return hit[1];
    }
  }
  return undefined;
}

function findBreakdownItem(items, name) {
  if (!Array.isArray(items)) return null;
  const target = normKey(name);
  if (!target) return null;
  return (
    items.find((it) => normKey(it?.name || it?.service || it?.serviceName) === target) ||
    null
  );
}

/**
 * Extracts editable service lines from an order + optional manager verification
 * document without dropping garment counts on single-kg orders (e.g. Wash & Fold
 * + Hanky where services list stores only names and counts live on clothesCount,
 * serviceClothesCount, service_breakdown, or breakdown).
 */
export function extractWorkbenchLines(
  order,
  ver,
  catalogByKey,
  { groupFromName, lookupCatalogRate },
) {
  const out = [];
  const scMap =
    order?.serviceClothesCount && typeof order.serviceClothesCount === 'object'
      ? order.serviceClothesCount
      : {};
  const sb =
    order?.service_breakdown && typeof order.service_breakdown === 'object'
      ? order.service_breakdown
      : {};
  const bdKgItems = Array.isArray(order?.breakdown?.perKg?.items)
    ? order.breakdown.perKg.items
    : [];
  const bdPcItems = Array.isArray(order?.breakdown?.perPiece?.items)
    ? order.breakdown.perPiece.items
    : [];

  if (Array.isArray(ver?.lines) && ver.lines.length > 0) {
    ver.lines.forEach((l, i) => {
      const name = String(l.name || l.label || l.service || '').trim();
      if (!name) return;
      const g = l.group || groupFromName(name);
      const isKg = g === 'wash_fold' || g === 'wash_iron';
      const rate =
        toNum(l.rate || l.unitRate) ||
        lookupCatalogRate(name, isKg, catalogByKey);
      out.push({
        uid: `ver_${i}_${Date.now()}`,
        name,
        group: g,
        isKg,
        kg: toNum(l.kg ?? l.weight),
        qty: Math.round(toNum(l.qty ?? l.quantity ?? l.pieces ?? (isKg ? 0 : 1))),
        rate,
      });
    });
    return out;
  }

  if (Array.isArray(order?.serviceBreakdown) && order.serviceBreakdown.length > 0) {
    order.serviceBreakdown.forEach((l, i) => {
      const name = String(l.name || l.serviceType || '').trim();
      if (!name) return;
      const g = groupFromName(name);
      const isKg = g === 'wash_fold' || g === 'wash_iron';
      const kg = toNum(l.weight ?? l.kg);
      const qty = Math.round(
        toNum(l.quantity ?? l.pieces ?? l.qty ?? (isKg ? 0 : 1)),
      );
      const inferred =
        isKg && kg > 0 && toNum(l.amount) > 0
          ? round0(toNum(l.amount) / kg)
          : !isKg && qty > 0 && toNum(l.amount) > 0
            ? round0(toNum(l.amount) / qty)
            : 0;
      const rate =
        toNum(l.rate || l.unitRate) ||
        inferred ||
        lookupCatalogRate(name, isKg, catalogByKey);
      out.push({
        uid: `sb_${i}_${Date.now()}`,
        name,
        group: g,
        isKg,
        kg,
        qty,
        rate,
      });
    });
    return enrichSingleKgAndCounts(out, order, { scMap, sb, bdKgItems });
  }

  const seenKeys = new Set();
  const pushItem = (nameRaw, qtyVal, kgVal, rateVal, rawKey = '') => {
    const clean = String(nameRaw || '')
      .replace(/_(regular|instant|premium|deal)$/i, '')
      .replace(/_/g, ' ')
      .trim();
    if (!clean) return;
    const lk = clean.toLowerCase();
    if (seenKeys.has(lk)) return;
    seenKeys.add(lk);
    const g = groupFromName(clean);
    const isKg = g === 'wash_fold' || g === 'wash_iron';
    const bdItem = findBreakdownItem(isKg ? bdKgItems : bdPcItems, clean);
    const scQty = toNum(lookupMapValue(scMap, rawKey, nameRaw, clean));
    const sbBucket = isKg
      ? sb[g === 'wash_iron' ? 'wash_and_iron' : 'wash_and_fold'] || {}
      : {};
    const bdQty = toNum(bdItem?.quantity ?? bdItem?.qty ?? bdItem?.pieces);
    const resolvedQty = isKg
      ? Math.round(
          toNum(qtyVal) ||
            scQty ||
            toNum(sbBucket.qty ?? sbBucket.pieces) ||
            bdQty ||
            0,
        )
      : Math.max(
          Math.round(toNum(qtyVal)),
          Math.round(scQty),
          Math.round(bdQty),
        ) || 1;
    const resolvedKg = isKg
      ? toNum(kgVal) ||
        toNum(bdItem?.weight ?? bdItem?.kg) ||
        toNum(sbBucket.kg ?? sbBucket.weight)
      : 0;
    const rate =
      toNum(rateVal) ||
      toNum(bdItem?.rate ?? bdItem?.unitRate) ||
      lookupCatalogRate(clean, isKg, catalogByKey);
    out.push({
      uid: `raw_${out.length}_${Date.now()}`,
      name: clean,
      group: g,
      isKg,
      kg: resolvedKg,
      qty: resolvedQty,
      rate,
    });
  };

  if (order?.perKgDetails && typeof order.perKgDetails === 'object') {
    Object.entries(order.perKgDetails).forEach(([k, v]) => {
      pushItem(
        k,
        v?.count ?? v?.qty ?? v?.quantity ?? 0,
        v?.weight ?? v?.kg ?? order.clothesWeightKg ?? order.weight ?? 0,
        v?.rate,
        k,
      );
    });
  }
  if (Array.isArray(order?.services)) {
    order.services.forEach((s) => {
      if (typeof s === 'string') {
        const g = groupFromName(s);
        const isKg = g === 'wash_fold' || g === 'wash_iron';
        pushItem(s, isKg ? 0 : 1, 0, 0, s);
      } else if (s && typeof s === 'object') {
        const raw = s.serviceName || s.service || s.name;
        const g = groupFromName(raw);
        const isKg = g === 'wash_fold' || g === 'wash_iron';
        pushItem(
          raw,
          s.pieces ?? s.quantity ?? s.qty ?? (isKg ? 0 : 1),
          s.weight ?? s.kg ?? 0,
          s.rate ?? s.unitRate ?? 0,
          raw,
        );
      }
    });
  } else if (order?.services && typeof order.services === 'object') {
    Object.entries(order.services).forEach(([k, v]) => {
      const g = groupFromName(k);
      const isKg = g === 'wash_fold' || g === 'wash_iron';
      const q =
        typeof v === 'number'
          ? (isKg && v <= 1 ? 0 : v)
          : toNum(v?.pieces ?? v?.quantity ?? v?.qty ?? (isKg ? 0 : 1));
      pushItem(k, q, typeof v === 'object' ? v?.weight ?? v?.kg ?? 0 : 0, typeof v === 'object' ? v?.rate : 0, k);
    });
  }
  if (Array.isArray(order?.extraServices)) {
    order.extraServices.forEach((s) => {
      if (s && typeof s === 'object') {
        const raw = s.name || s.service || s.serviceName;
        pushItem(
          raw,
          s.pieces ?? s.quantity ?? s.qty ?? 1,
          s.weightKg ?? s.weight ?? 0,
          s.rate ?? s.unitRate ?? 0,
          raw,
        );
      }
    });
  }
  if (
    out.length === 0 &&
    (order?.service || toNum(order?.clothesWeightKg ?? order?.weight) > 0)
  ) {
    const nm = order?.service || 'Wash & Fold';
    const itemsNum =
      typeof order?.items === 'number' || typeof order?.items === 'string'
        ? toNum(order.items)
        : 0;
    pushItem(
      nm,
      toNum(order?.clothesCount ?? order?.clothes ?? order?.totalPieces ?? itemsNum),
      toNum(order?.clothesWeightKg ?? order?.weight ?? 0),
      order?.ratePerKg,
      nm,
    );
  }

  return enrichSingleKgAndCounts(out, order, { scMap, sb, bdKgItems });
}

function enrichSingleKgAndCounts(lines, order, { scMap, sb, bdKgItems }) {
  const kgLines = lines.filter((l) => l.isKg);
  if (kgLines.length !== 1) return lines;

  const kgLine = kgLines[0];
  const nonKgPcs = lines
    .filter((l) => !l.isKg)
    .reduce((sum, l) => sum + Math.round(toNum(l.qty)), 0);
  const sbBucket =
    sb[kgLine.group === 'wash_iron' ? 'wash_and_iron' : 'wash_and_fold'] || {};
  const bdItem = findBreakdownItem(bdKgItems, kgLine.name);
  const scQty = toNum(lookupMapValue(scMap, kgLine.name));
  const clothesCount = toNum(order?.clothesCount ?? order?.clothes);
  const itemsNum =
    typeof order?.items === 'number' || typeof order?.items === 'string'
      ? toNum(order.items)
      : 0;
  const totalPieces = toNum(order?.totalPieces ?? order?.totalItems ?? itemsNum);

  if (toNum(kgLine.qty) <= 1) {
    const fallbackQty =
      Math.round(scQty) ||
      Math.round(toNum(sbBucket.qty ?? sbBucket.pieces)) ||
      Math.round(toNum(bdItem?.quantity ?? bdItem?.qty ?? bdItem?.pieces)) ||
      Math.round(clothesCount) ||
      (totalPieces > nonKgPcs ? Math.round(totalPieces - nonKgPcs) : 0);
    if (fallbackQty > toNum(kgLine.qty)) {
      kgLine.qty = fallbackQty;
    }
  }

  if (toNum(kgLine.kg) <= 0) {
    const fallbackKg =
      toNum(order?.clothesWeightKg ?? order?.weight) ||
      toNum(bdItem?.weight ?? bdItem?.kg) ||
      toNum(sbBucket.kg ?? sbBucket.weight);
    if (fallbackKg > 0) {
      kgLine.kg = fallbackKg;
    }
  }

  return lines;
}

export function serializeWorkbenchLines(lines = []) {
  if (!Array.isArray(lines)) return '[]';
  const canonical = lines
    .map((l) => [
      normKey(l?.name),
      String(l?.group || ''),
      Boolean(l?.isKg),
      round1(l?.kg),
      Math.round(toNum(l?.qty)),
      Math.round(toNum(l?.rate)),
    ])
    .sort((a, b) => {
      const ka = `${a[0]}|${a[1]}|${a[2]}`;
      const kb = `${b[0]}|${b[1]}|${b[2]}`;
      return ka.localeCompare(kb);
    });
  return JSON.stringify(canonical);
}
