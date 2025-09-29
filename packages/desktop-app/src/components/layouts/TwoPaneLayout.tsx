import { TwoPaneLayoutProps } from './types';

/**
 * Base two-pane layout component for consistent list-detail page structure
 */
export function TwoPaneLayout({
  children,
  sidebarWidth = 260,
  className = ''
}: TwoPaneLayoutProps) {
  const [sidebar, detailPanel] = children;

  return (
    <div className={`h-full flex min-h-0 ${className}`}>
      {/* Left sidebar - responsive width */}
      <div
        className="w-60 sm:w-72 lg:w-80 border-r border-primary-200/30 dark:border-primary-700/30 glass-light transition-all duration-300 h-full flex flex-col min-h-0 shrink-0"
      >
        {sidebar}
      </div>

      {/* Right detail panel */}
      <div className="flex-1 flex flex-col min-h-0 min-w-0">
        {detailPanel}
      </div>
    </div>
  );
}
