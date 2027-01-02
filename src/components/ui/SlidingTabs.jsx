import React, { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';

function SlidingTabsInner({
  tabs = [],
  activeId,
  onChange,
  layoutId = 'mgr-tabs',
  className = '',
}) {
  const listRef = useRef(null);
  const tabRefs = useRef(new Map());
  const [indicator, setIndicator] = useState({ left: 0, width: 0, ready: false, animate: false });
  const hasMeasuredRef = useRef(false);

  const measure = useCallback((shouldAnimate) => {
    const btn = tabRefs.current.get(activeId);
    const list = listRef.current;
    if (!btn || !list) {
      setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = btn.offsetLeft;
    const width = btn.offsetWidth;
    setIndicator((prev) => {
      if (prev.ready && prev.left === left && prev.width === width) return prev;
      return { left, width, ready: true, animate: Boolean(shouldAnimate && hasMeasuredRef.current) };
    });
    hasMeasuredRef.current = true;
  }, [activeId]);

  useLayoutEffect(() => {
    measure(true);
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(list);
    return () => ro.disconnect();
  }, [measure, tabs]);

  return (
    <div ref={listRef} className={`ck-tabs ${className}`.trim()} role="tablist" data-layout-id={layoutId} style={{ position: 'relative' }}>
      {indicator.ready && (
        <span
          aria-hidden="true"
          className="ck-tab-indicator"
          style={{
            top: 4,
            bottom: 4,
            left: 0,
            right: 'auto',
            width: indicator.width,
            transform: `translate3d(${indicator.left}px, 0, 0)`,
            transition: indicator.animate
              ? 'transform 200ms cubic-bezier(0.22, 0.8, 0.2, 1), width 200ms cubic-bezier(0.22, 0.8, 0.2, 1)'
              : 'none',
            pointerEvents: 'none',
          }}
        />
      )}
      {tabs.map((tab) => {
        const isActive = tab.id === activeId;
        const Icon = tab.icon;
        const iconNode = !Icon
          ? null
          : React.isValidElement(Icon)
            ? Icon
            : <Icon size={14} />;

        return (
          <button
            key={tab.id}
            ref={(el) => {
              if (el) tabRefs.current.set(tab.id, el);
              else tabRefs.current.delete(tab.id);
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`ck-tab ${isActive ? 'is-active' : ''}`}
            onClick={() => onChange?.(tab.id)}
          >
            <span className="ck-tab-inner">
              {iconNode}
              <span>{tab.label}</span>
              {tab.count !== undefined && tab.count !== null && (
                <span className="ck-tab-count">{tab.count}</span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const SlidingTabs = memo(SlidingTabsInner);
export default SlidingTabs;
