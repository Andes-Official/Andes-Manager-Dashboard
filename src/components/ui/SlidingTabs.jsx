import React from 'react';
import { motion } from 'framer-motion';

export default function SlidingTabs({
  tabs = [],
  activeId,
  onChange,
  layoutId = 'mgr-tabs',
  className = '',
}) {
  return (
    <div className={`ck-tabs ${className}`.trim()} role="tablist">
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
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`ck-tab ${isActive ? 'is-active' : ''}`}
            onClick={() => onChange?.(tab.id)}
          >
            {isActive && (
              <motion.span
                layoutId={layoutId}
                className="ck-tab-indicator"
                transition={{ duration: 0.2, ease: [0.22, 0.8, 0.2, 1] }}
              />
            )}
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
