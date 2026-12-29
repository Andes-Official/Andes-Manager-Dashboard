import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

const SESSION_KEY = 'andes_mgr_show_metric_formulas';
const ConsolePreferencesContext = createContext(null);

function readInitialShowFormulas() {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function ConsolePreferencesProvider({ children }) {
  const [showMetricFormulas, setShowMetricFormulasState] = useState(readInitialShowFormulas);

  const setShowMetricFormulas = useCallback((next) => {
    const resolved = Boolean(next);
    setShowMetricFormulasState(resolved);
    try {
      window.sessionStorage.setItem(SESSION_KEY, resolved ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleMetricFormulas = useCallback(() => {
    setShowMetricFormulasState((prev) => {
      const next = !prev;
      try {
        window.sessionStorage.setItem(SESSION_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ showMetricFormulas, setShowMetricFormulas, toggleMetricFormulas }),
    [showMetricFormulas, setShowMetricFormulas, toggleMetricFormulas],
  );

  return (
    <ConsolePreferencesContext.Provider value={value}>
      {children}
    </ConsolePreferencesContext.Provider>
  );
}

export function useConsolePreferences() {
  const ctx = useContext(ConsolePreferencesContext);
  if (!ctx) {
    return {
      showMetricFormulas: true,
      setShowMetricFormulas: () => {},
      toggleMetricFormulas: () => {},
    };
  }
  return ctx;
}
