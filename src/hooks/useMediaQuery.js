import { useEffect, useState } from 'react';

/** Subscribes to a CSS media query and re-renders only when the boolean match flips. */
export default function useMediaQuery(query, defaultValue = false) {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return defaultValue;
    try {
      return window.matchMedia(query).matches;
    } catch {
      return defaultValue;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(query);
    const sync = (e) => setMatches(Boolean(e ? e.matches : mql.matches));
    sync(mql);
    if (mql.addEventListener) {
      mql.addEventListener('change', sync);
      return () => mql.removeEventListener('change', sync);
    }
    if (mql.addListener) {
      mql.addListener(sync);
      return () => mql.removeListener(sync);
    }
    return undefined;
  }, [query]);

  return matches;
}
