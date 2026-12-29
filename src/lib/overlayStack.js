import { useEffect, useRef } from 'react';

const entries = [];
let nextId = 1;
let listenerAttached = false;
let screenLocked = false;

function handleGlobalKeyDown(e) {
  if (e.key !== 'Escape') return;
  if (screenLocked) return;
  if (entries.length === 0) return;
  const top = entries[entries.length - 1];
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') {
    e.stopImmediatePropagation();
  }
  top.onEscape?.(e);
}

function syncListener() {
  if (typeof window === 'undefined') return;
  if (entries.length > 0 && !listenerAttached) {
    window.addEventListener('keydown', handleGlobalKeyDown, true);
    listenerAttached = true;
  } else if (entries.length === 0 && listenerAttached) {
    window.removeEventListener('keydown', handleGlobalKeyDown, true);
    listenerAttached = false;
  }
}

export function registerOverlay(onEscape) {
  const id = nextId++;
  entries.push({ id, onEscape });
  syncListener();
  return () => {
    const idx = entries.findIndex((item) => item.id === id);
    if (idx >= 0) entries.splice(idx, 1);
    syncListener();
  };
}

export function setScreenLockedFlag(locked) {
  screenLocked = Boolean(locked);
}

export function isScreenLocked() {
  return screenLocked;
}

export function hasOpenOverlays() {
  return screenLocked || entries.length > 0;
}

export function getOverlayCount() {
  return entries.length;
}

export function _resetOverlayStackForTest() {
  entries.length = 0;
  screenLocked = false;
  syncListener();
}

export function useOverlayEscape(active, onEscape) {
  const cbRef = useRef(onEscape);

  useEffect(() => {
    cbRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!active) return undefined;
    return registerOverlay((e) => cbRef.current?.(e));
  }, [active]);
}
