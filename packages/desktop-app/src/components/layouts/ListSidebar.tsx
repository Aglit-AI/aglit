import React from 'react';

import { Plus, Search } from 'lucide-react';

import { VirtualizedContainer, useVirtualization } from '../../hooks/useVirtualization';
import { GradientButton } from '../GradientButton';
import { FilterPills } from './FilterPills';
import { BaseListItem, DefaultListItemProps, ListSidebarProps } from './types';

/**
 * Default list item renderer for basic items - Memoized for performance
 */
const DefaultListItem = React.memo(
  function DefaultListItem<T extends BaseListItem>({
    item,
    isSelected,
    onClick,
    icon,
    showTags = true,
  }: DefaultListItemProps<T>) {
    const displayLabel = (item as unknown as { displayName?: string })?.displayName || item.name;
    return (
      <div
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex items-start gap-3">
          {icon && (
            <div
              className={`p-2 rounded-lg ${
                isSelected
                  ? 'bg-white/15 text-white'
                  : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
              }`}
            >
              {icon}
            </div>
          )}
          <div className="flex-1 min-w-0 overflow-hidden">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {displayLabel}
            </div>
            <div
              className={`text-xs leading-relaxed line-clamp-2 ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {item.description || 'No description available'}
            </div>
            {showTags && item.tags && item.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-2">
                {item.tags.slice(0, 2).map((tag, index) => {
                  const tagId = typeof tag === 'string' ? tag : tag.id;
                  const tagLabel = typeof tag === 'string' ? tag : tag.name;

                  return (
                    <span
                      key={tagId ?? `tag-${index}`}
                      className={`text-xs px-2 py-0.5 rounded-full ${
                        isSelected
                          ? 'bg-white/20 text-white'
                          : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'
                      }`}
                    >
                      {tagLabel}
                    </span>
                  );
                })}
                {item.tags.length > 2 && (
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-slate-900/50 text-slate-100'
                    }`}
                  >
                    +{item.tags.length - 2}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  },
  (prevProps, nextProps) => {
    // Custom comparison for better performance
    return (
      prevProps.item.id === nextProps.item.id &&
      prevProps.isSelected === nextProps.isSelected &&
      prevProps.item.name === nextProps.item.name &&
      prevProps.item.description === nextProps.item.description &&
      prevProps.item.lastUsed === nextProps.item.lastUsed &&
      prevProps.item.isActive === nextProps.item.isActive &&
      prevProps.showTags === nextProps.showTags
    );
  }
);

/**
 * Standardized list sidebar component with search, filters, and item list
 */
export function ListSidebar<T extends BaseListItem>({
  title,
  description,
  items = [],
  sections,
  selectedId,
  onSelect,
  loading = false,
  error = null,

  searchQuery,
  onSearchChange,
  searchPlaceholder = 'Search...',

  filters,
  activeFilter,
  onFilterChange,

  onCreateAction,
  createButtonText = 'Create',
  headerPrimaryActions,

  headerActions,

  renderItem,

  emptyStateTitle = 'No items yet',
  emptyStateDescription = 'Create your first item to get started',
  noResultsTitle = 'No items match your search',
  noResultsDescription = 'Try adjusting your search or filters',
  footerActions = [],
}: ListSidebarProps<T>) {
  // Virtualization for large item lists - improves scroll performance
  const ITEM_HEIGHT = 92;
  const ITEM_GAP = 8; // matches space-y-2 spacing

  const [measuredHeight, setMeasuredHeight] = React.useState(ITEM_HEIGHT);
  const [hasMeasurements, setHasMeasurements] = React.useState(false); // prevents virtualization until row metrics are known

  const itemHeight = measuredHeight || ITEM_HEIGHT;
  const itemGap = ITEM_GAP;
  const sectionData = React.useMemo(() => {
    if (!sections || sections.length === 0) return [];
    return sections
      .map(section => ({
        ...section,
        items: section.items ?? [],
      }))
      .filter(section => section.items.length > 0);
  }, [sections]);

  const hasSections = sectionData.length > 0;
  const allItems = React.useMemo(() => {
    if (hasSections) {
      return sectionData.flatMap(section => section.items);
    }
    return items;
  }, [hasSections, sectionData, items]);

  const shouldVirtualize = !hasSections && allItems.length > 15;
  const virtualizationEnabled = shouldVirtualize && hasMeasurements;

  const { containerRef, virtualItems, beforeHeight, afterHeight, isVirtualized } =
    useVirtualization(allItems, {
      itemHeight,
      itemGap,
      overscan: 3, // Render 3 extra items above/below visible area for smoother scrolling
      enabled: virtualizationEnabled, // Enable virtualization once item metrics are measured for consistency
    });

  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const nodes = container.querySelectorAll<HTMLDivElement>('[data-virtualized-item]');
    if (nodes.length === 0) return;

    const firstWrapper = nodes[0];
    const firstChild = firstWrapper.firstElementChild as HTMLElement | null;
    const childRect = firstChild?.getBoundingClientRect();
    if (!childRect || childRect.height === 0) return;

    const measuredHeight = Math.max(1, Math.round(childRect.height));

    setMeasuredHeight(prev => {
      if (Math.abs(prev - measuredHeight) <= 0.5) {
        return prev;
      }
      return measuredHeight;
    });

    if (!hasMeasurements && shouldVirtualize) {
      // Batch state updates to avoid setState during render warnings
      queueMicrotask(() => setHasMeasurements(true));
    }
  }, [virtualItems, allItems, shouldVirtualize, hasMeasurements]);

  const defaultRenderItem = React.useCallback(
    (item: T, isSelected: boolean, onClick: () => void) => (
      <DefaultListItem key={item.id} item={item} isSelected={isSelected} onClick={onClick} />
    ),
    []
  );

  const emptyClick = React.useCallback(() => undefined, []);

  const itemRenderer = renderItem || defaultRenderItem;

  // Scroll to selected item when selectedId changes
  React.useEffect(() => {
    if (!selectedId || !containerRef.current) return;

    const container = containerRef.current;
    const selectedElement = container.querySelector(`[data-item-id="${selectedId}"]`);

    if (selectedElement) {
      selectedElement.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }, [selectedId]);

  return (
    <>
      {/* Header */}
      <div className="px-4 pt-6 pb-3 border-b border-primary-200/30 dark:border-primary-700/20">
        {/* Title and Button Row */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            {/* <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
              {title}
            </div> */}
            {headerActions}
          </div>
          {headerPrimaryActions ? (
            headerPrimaryActions
          ) : onCreateAction ? (
            <GradientButton onClick={onCreateAction} variant="primary-light" size="sm">
              <Plus size={14} /> {createButtonText}
            </GradientButton>
          ) : null}
        </div>

        {/* Description Row - Full Width */}
        {description && (
          <div className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
            {description}
          </div>
        )}
      </div>

      {/* Search */}
      <div className="px-4 pt-3 pb-2">
        <div className="relative">
          <Search
            size={16}
            className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
          />
          <input
            type="text"
            placeholder={searchPlaceholder}
            value={searchQuery}
            onChange={event => onSearchChange(event.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
          />
        </div>
      </div>

      {/* Filters */}
      {filters.length > 0 && (
        <div className="px-4 pb-4">
          <FilterPills
            filters={filters}
            activeFilter={activeFilter}
            onFilterChange={onFilterChange}
          />
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="mx-4 my-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <p className="text-red-800 dark:text-red-200 text-xs">{error}</p>
        </div>
      )}

      {/* List */}
      <div className="flex-1 min-h-0 flex flex-col">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
            <div className="w-4 h-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
            Loading...
          </div>
        ) : allItems.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-center px-6">
            <div>
              <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                {searchQuery.trim() ? noResultsTitle : emptyStateTitle}
              </div>
              <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                {searchQuery.trim() ? noResultsDescription : emptyStateDescription}
              </div>
              {onCreateAction && !searchQuery.trim() && (
                <GradientButton onClick={onCreateAction} variant="secondary" size="sm">
                  <Plus size={14} /> {createButtonText}
                </GradientButton>
              )}
            </div>
          </div>
        ) : (
          <div ref={containerRef} className="overflow-y-auto flex-1 min-h-0 px-4 pb-6">
            {isVirtualized ? (
              <VirtualizedContainer beforeHeight={beforeHeight} afterHeight={afterHeight}>
                <div className="flex flex-col gap-2">
                  {virtualItems.map(virtualItem => {
                    const item = allItems[virtualItem.index];
                    if (!item) {
                      return null;
                    }

                    const itemId = item.id;
                    const itemKey = itemId
                      ? `${virtualItem.index}-${itemId}`
                      : `virtual-item-${virtualItem.index}`;
                    const isSelected = itemId ? selectedId === itemId : false;
                    const clickHandler = itemId ? () => onSelect(itemId) : undefined;

                    return (
                      <div
                        key={itemKey}
                        data-virtualized-item
                        data-item-index={virtualItem.index}
                        data-item-id={itemId}
                        style={{
                          height: `${virtualItem.size}px`,
                          width: '100%',
                          display: 'flex',
                          alignItems: 'stretch',
                        }}
                      >
                        {itemRenderer(item, isSelected, clickHandler || emptyClick)}
                      </div>
                    );
                  })}
                </div>
              </VirtualizedContainer>
            ) : hasSections ? (
              <div className="space-y-4">
                {sectionData.map((section, sectionIndex) => {
                  const sectionKey = section.id ?? `${section.label ?? 'section'}-${sectionIndex}`;

                  return (
                    <div key={sectionKey}>
                      <div className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider mb-2 px-1">
                        {section.label}
                      </div>
                      {section.description && (
                        <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mb-2 px-1 leading-relaxed">
                          {section.description}
                        </div>
                      )}
                      <div className="flex flex-col gap-2" key={`section-items-${sectionKey}`}>
                        {section.items.map((item, index) => {
                          if (!item) {
                            return null;
                          }

                          const itemId = item.id;
                          const itemKey = itemId
                            ? `${sectionKey}-${itemId}`
                            : `${sectionKey}-item-${index}`;
                          const isSelected = itemId ? selectedId === itemId : false;
                          const clickHandler = itemId ? () => onSelect(itemId) : undefined;
                          return (
                            <div
                              key={itemKey}
                              data-virtualized-item
                              data-item-index={index}
                              data-item-id={itemId}
                              style={{ width: '100%' }}
                            >
                              {itemRenderer(item, isSelected, clickHandler || emptyClick)}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {allItems.map((item, index) => {
                  if (!item) {
                    return null;
                  }

                  const itemId = item.id;
                  const itemKey = itemId ? `flat-${itemId}` : `list-item-${index}`;
                  const isSelected = itemId ? selectedId === itemId : false;
                  const clickHandler = itemId ? () => onSelect(itemId) : undefined;
                  return (
                    <div
                      key={itemKey}
                      data-virtualized-item
                      data-item-index={index}
                      data-item-id={itemId}
                      style={{ width: '100%' }}
                    >
                      {itemRenderer(item, isSelected, clickHandler || emptyClick)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {footerActions.length > 0 && (
        <div className="px-4 pb-5 pt-3 border-t border-primary-200/30 dark:border-primary-700/20 flex flex-col gap-2">
          {footerActions.map(action => (
            <button
              key={action.id}
              type="button"
              disabled={action.disabled || action.loading}
              onClick={action.onClick}
              className={`w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-sky-500 disabled:opacity-60 disabled:cursor-not-allowed ${
                action.variant === 'primary'
                  ? 'bg-gradient-to-r from-sky-500 via-cyan-500 to-blue-500 text-white shadow-lg shadow-sky-500/30 hover:from-sky-400 hover:to-blue-400'
                  : action.variant === 'danger'
                    ? 'bg-red-500/10 text-red-400 border border-red-400/40 hover:bg-red-500/20'
                    : 'border border-white/10 text-neutral-200 hover:bg-white/10'
              }`}
            >
              {action.loading && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              {action.icon}
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
