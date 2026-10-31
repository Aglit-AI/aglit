import { memo } from 'react';

import { SearchListLayoutProps } from './types';

/**
 * Layout component that shows either list view OR detail view (full-page each)
 * When selectedId is provided, shows detail view with back button
 */
export const SearchListLayout = memo(function SearchListLayout({
  children,
  selectedId,
  onBack: _onBack,
  className = '',
}: SearchListLayoutProps) {
  const [listView, detailPanel] = children;

  // Show detail view if an item is selected
  if (selectedId && detailPanel) {
    return <div className={`h-full flex flex-col min-h-0 ${className}`}>{detailPanel}</div>;
  }

  // Show list view
  return <div className={`h-full flex flex-col min-h-0 ${className}`}>{listView}</div>;
});
