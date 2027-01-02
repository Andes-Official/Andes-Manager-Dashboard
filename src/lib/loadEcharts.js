let _echartsPromise = null;

/** Lazily loads the tree-shaken ECharts core runtime once and caches the promise. */
export function loadEcharts() {
  if (!_echartsPromise) {
    _echartsPromise = import('./echartsCore').then((m) => m.default).catch((err) => {
      _echartsPromise = null;
      throw err;
    });
  }
  return _echartsPromise;
}
