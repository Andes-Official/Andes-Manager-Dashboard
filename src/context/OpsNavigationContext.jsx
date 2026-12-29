import React, { createContext, useContext, useMemo } from 'react';

const NOOP = () => {};

const DEFAULT_VALUE = {
  openCustomer: NOOP,
  openOrderEditor: NOOP,
  openBag: NOOP,
  openRider: NOOP,
  openOrderInAllOrders: NOOP,
  openDispatch: NOOP,
};

const OpsNavigationContext = createContext(DEFAULT_VALUE);

/**
 * Global entity interconnection bus for Andes Manager Cockpit.
 * Allows any customer name, order #, bag chip, or rider link on any screen
 * to open the right dossier, editor, floor view, or rider drawer cleanly.
 */
export function OpsNavigationProvider({
  children,
  openCustomer = NOOP,
  openOrderEditor = NOOP,
  openBag = NOOP,
  openRider = NOOP,
  openOrderInAllOrders = NOOP,
  openDispatch = NOOP,
}) {
  const value = useMemo(
    () => ({
      openCustomer,
      openOrderEditor,
      openBag,
      openRider,
      openOrderInAllOrders,
      openDispatch,
    }),
    [openCustomer, openOrderEditor, openBag, openRider, openOrderInAllOrders, openDispatch],
  );

  return (
    <OpsNavigationContext.Provider value={value}>
      {children}
    </OpsNavigationContext.Provider>
  );
}

export function useOpsNavigation() {
  return useContext(OpsNavigationContext) || DEFAULT_VALUE;
}
