import { useEffect, useState } from 'react';

export function readConsoleTheme() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

const listeners = new Set();
let observer = null;
let currentTheme = readConsoleTheme();

function ensureObserver() {
  if (observer || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  currentTheme = readConsoleTheme();
  observer = new MutationObserver(() => {
    const next = readConsoleTheme();
    if (next === currentTheme) return;
    currentTheme = next;
    listeners.forEach((fn) => {
      try { fn(next); } catch { /* ignore */ }
    });
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

export function subscribeConsoleTheme(listener) {
  ensureObserver();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  };
}

/** Shared single-observer React hook returning 'dark' | 'light'. */
export function useConsoleTheme() {
  const [theme, setTheme] = useState(readConsoleTheme);
  useEffect(() => {
    const sync = readConsoleTheme();
    setTheme((prev) => (prev === sync ? prev : sync));
    return subscribeConsoleTheme(setTheme);
  }, []);
  return theme;
}
