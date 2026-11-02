import { useTypedTranslation } from '@/i18n';

import React from 'react';

import { Plus, Search, X } from 'lucide-react';

import { ListCard } from '../ListCard';
import { isScopeBadgeLabel } from '../ScopeBadge';
import { FilterPills } from './FilterPills';
import { BaseListItem, SearchListProps } from './types';

/**
 * List sidebar - matches HomePage design with black background and sky blue accents
 */
export function SearchList<T extends BaseListItem>({
  items = [],
  sections,
  selectedId,
  onSelect,
  loading = false,
  error = null,
  pageTitle,
  pageDescription,
  titleAction,
  searchQuery,
  onSearchChange,
  searchPlaceholder,
  filters,
  activeFilter = 'all',
  onFilterChange,
  onCreateAction,
  createButtonText,
  headerPrimaryActions,
  headerActions,
  renderItem,
  emptyStateTitle,
  emptyStateDescription,
  noResultsTitle,
  noResultsDescription,
  footerActions = [],
}: SearchListProps<T>) {
  const { t } = useTypedTranslation();
  const [isFocused, setIsFocused] = React.useState(false);
  const resolvedSearchPlaceholder = searchPlaceholder ?? t('common.searchList.searchPlaceholder');
  const resolvedCreateButtonText = createButtonText ?? t('common.searchList.createButtonText');
  const resolvedEmptyStateTitle = emptyStateTitle ?? t('common.searchList.emptyStateTitle');
  const resolvedEmptyStateDescription =
    emptyStateDescription ?? t('common.searchList.emptyStateDescription');
  const resolvedNoResultsTitle = noResultsTitle ?? t('common.searchList.noResultsTitle');
  const resolvedNoResultsDescription =
    noResultsDescription ?? t('common.searchList.noResultsDescription');

  const sectionData = React.useMemo(() => {
    if (!sections || sections.length === 0) return [];
    return sections
      .map(section => ({ ...section, items: section.items ?? [] }))
      .filter(section => section.items.length > 0);
  }, [sections]);

  const hasSections = sectionData.length > 0;
  const allItems = React.useMemo(() => {
    if (hasSections) return sectionData.flatMap(section => section.items);
    return items;
  }, [hasSections, sectionData, items]);

  const handleClearSearch = React.useCallback(() => {
    onSearchChange('');
  }, [onSearchChange]);

  // Default renderer using ListCard
  const defaultRenderItem = (item: T, _isSelected: boolean, onClick: () => void) => (
    <ListCard
      key={item.id}
      id={item.id}
      title={item.name}
      description={item.description}
      icon={item.icon}
      onClick={onClick}
      actionLabel={t('common.searchList.configureActionLabel')}
      isActive={item.isActive}
      badges={(item.tags || [])
        .map(tag => (typeof tag?.name === 'string' ? tag.name.trim() : ''))
        .filter(isScopeBadgeLabel)}
    />
  );

  const itemRenderer = renderItem || defaultRenderItem;

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex-shrink-0 px-6 md:px-16 lg:px-32 xl:px-48 pt-6 pb-4">
        {/* Page title and description with actions on right */}
        <div className="flex items-start justify-between mb-4 gap-4">
          {/* Left: Title and description */}
          {pageTitle ? (
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-semibold text-slate-100">{pageTitle}</h1>
                {titleAction}
              </div>
              {pageDescription && (
                <p className="text-sm text-slate-400 mt-0.5">{pageDescription}</p>
              )}
            </div>
          ) : (
            <div className="flex-1" />
          )}

          {/* Right: Actions */}
          <div className="flex items-center gap-3">
            {headerActions}
            {headerPrimaryActions ? (
              headerPrimaryActions
            ) : onCreateAction ? (
              <button
                type="button"
                onClick={onCreateAction}
                className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
              >
                <Plus size={16} /> {resolvedCreateButtonText}
              </button>
            ) : null}
          </div>
        </div>

        {/* Search box - black with sky blue focus */}
        <div
          className={`relative flex items-center rounded-xl border transition-all duration-200 ${
            isFocused
              ? 'border-sky-400/50 bg-slate-950 shadow-[0_4px_20px_rgba(56,189,248,0.15)]'
              : 'border-slate-700/60 bg-slate-950/80 hover:border-slate-600/70'
          }`}
        >
          <Search
            size={18}
            className={`ml-4 flex-shrink-0 transition-colors duration-200 ${
              isFocused ? 'text-sky-400' : 'text-slate-500'
            }`}
          />
          <input
            type="text"
            placeholder={resolvedSearchPlaceholder}
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            className="flex-1 bg-transparent px-3 py-3 text-sm text-slate-200 placeholder-slate-500 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={handleClearSearch}
              className="mr-3 p-1.5 rounded-lg text-slate-500 hover:text-slate-300 hover:bg-slate-800 transition-colors"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Filters */}
        {filters && filters.length > 0 && onFilterChange && (
          <div className="mt-4">
            <FilterPills
              filters={filters}
              activeFilter={activeFilter}
              onFilterChange={onFilterChange}
            />
          </div>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="px-6 md:px-16 lg:px-32 xl:px-48 mb-4">
          <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-xl">
            <p className="text-red-300 text-sm">{error}</p>
          </div>
        </div>
      )}

      {/* Results - 2 column grid */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 md:px-16 lg:px-32 xl:px-48 pb-8">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="flex items-center gap-3 text-slate-500">
              <div className="w-5 h-5 border-2 border-slate-700 border-t-sky-400 rounded-full animate-spin" />
              <span className="text-sm">{t('common.searchList.loading')}</span>
            </div>
          </div>
        ) : allItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="text-slate-400 text-base mb-2">
              {searchQuery.trim() ? resolvedNoResultsTitle : resolvedEmptyStateTitle}
            </div>
            <div className="text-sm text-slate-500 mb-6 max-w-sm">
              {searchQuery.trim() ? resolvedNoResultsDescription : resolvedEmptyStateDescription}
            </div>
            {searchQuery.trim() ? (
              <button
                type="button"
                onClick={handleClearSearch}
                className="text-sm text-sky-400 hover:text-sky-300 transition-colors"
              >
                {t('common.searchList.clearSearch')}
              </button>
            ) : onCreateAction ? (
              <button
                type="button"
                onClick={onCreateAction}
                className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30"
              >
                <Plus size={16} /> {resolvedCreateButtonText}
              </button>
            ) : null}
          </div>
        ) : hasSections ? (
          <div className="space-y-6">
            {sectionData.map((section, idx) => {
              const key = section.id ?? `section-${idx}`;
              return (
                <div key={key}>
                  <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">
                    {section.label}
                  </div>
                  {section.description && (
                    <div className="text-sm text-slate-600 mb-3">{section.description}</div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {section.items.map((item, index) => {
                      if (!item) return null;
                      const isSelected = selectedId === item.id;
                      return (
                        <div key={item.id ?? `item-${index}`} className="h-full">
                          {itemRenderer(item, isSelected, () => onSelect(item.id))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {allItems.map((item, index) => {
              if (!item) return null;
              const isSelected = selectedId === item.id;
              return (
                <div key={item.id ?? `item-${index}`} className="h-full">
                  {itemRenderer(item, isSelected, () => onSelect(item.id))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      {footerActions.length > 0 && (
        <div className="flex-shrink-0 px-6 md:px-16 lg:px-32 xl:px-48 pb-8 pt-4 border-t border-slate-800/50">
          <div className="flex items-center justify-end gap-3">
            {footerActions.map(action => (
              <button
                key={action.id}
                type="button"
                disabled={action.disabled || action.loading}
                onClick={action.onClick}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition focus:outline-none disabled:opacity-50 ${
                  action.variant === 'primary'
                    ? 'border border-sky-400/30 bg-sky-500/20 text-sky-100 hover:border-sky-400/50 hover:bg-sky-500/30'
                    : action.variant === 'danger'
                      ? 'bg-red-500/10 text-red-400 border border-red-500/30 hover:bg-red-500/20'
                      : 'text-slate-300 border border-slate-700/60 bg-slate-800/50 hover:border-slate-600/80 hover:bg-slate-800/80'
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
        </div>
      )}
    </div>
  );
}
