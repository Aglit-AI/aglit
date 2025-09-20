import React from 'react';
import { TwoPaneLayoutProps } from './types';

/**
 * Base two-pane layout component for consistent list-detail page structure
 */
export function TwoPaneLayout({
  children,
  sidebarWidth = 320,
  className = ''
}: TwoPaneLayoutProps) {
  const [sidebar, detailPanel] = children;

  return (
    <div className={`h-full flex min-h-0 ${className}`}>
      {/* Left sidebar */}
      <div
        className="border-r border-primary-200/30 dark:border-primary-700/30 glass-light transition-all duration-300 h-full flex flex-col min-h-0"
        style={{ width: sidebarWidth }}
      >
        {sidebar}
      </div>

      {/* Right detail panel */}
      <div className="flex-1 flex flex-col min-h-0">
        {detailPanel}
      </div>
    </div>
  );
}