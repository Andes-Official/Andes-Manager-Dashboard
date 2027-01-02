let current = null; // { bag, slot, x, y }
const listeners = new Set();

function emit() {
  for (const cb of listeners) {
    try { cb(current); } catch { /* ignore */ }
  }
}

export function setBagHover(bag, slot, x, y) {
  if (!bag) {
    clearBagHover();
    return;
  }
  current = { bag, slot: slot || null, x: Number(x) || 0, y: Number(y) || 0 };
  emit();
}

export function moveBagHover(x, y) {
  if (!current) return;
  const nx = Number(x) || 0;
  const ny = Number(y) || 0;
  if (Math.abs(nx - current.x) < 2 && Math.abs(ny - current.y) < 2) return;
  current = { ...current, x: nx, y: ny };
  emit();
}

export function clearBagHover() {
  if (current === null) return;
  current = null;
  emit();
}

export function getBagHover() {
  return current;
}

export function subscribeBagHover(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
