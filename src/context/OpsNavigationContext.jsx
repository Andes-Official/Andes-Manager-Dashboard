import React, { createContext, useContext, useMemo } from 'react';

const NOOP = () => {};

const DEFAULT_VALUE = {
  openCustomer: NOOP,
  openOrderDetails: NOOP,
  openOrderEditor: NOOP,
  openBag: NOOP,
  openRider: NOOP,
  openOrderInAllOrders: NOOP,
  openDispatch: NOOP,
};

const OpsNavigationContext = createContext(DEFAULT_VALUE);

/**
 * Global entity interconnection bus for Andes Manager.
 * Allows any customer name, order row, order #, bag chip, or rider link on any screen
 * to open the right details drawer, dossier, editor, floor view, or rider drawer cleanly.
 */
export function OpsNavigationProvider({
  children,
  openCustomer = NOOP,
  openOrderDetails = NOOP,
  openOrderEditor = NOOP,
  openBag = NOOP,
  openRider = NOOP,
  openOrderInAllOrders = NOOP,
  openDispatch = NOOP,
}) {
  const value = useMemo(
    () => ({
      openCustomer,
      openOrderDetails,
      openOrderEditor,
      openBag,
      openRider,
      openOrderInAllOrders,
      openDispatch,
    }),
    [openCustomer, openOrderDetails, openOrderEditor, openBag, openRider, openOrderInAllOrders, openDispatch],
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
