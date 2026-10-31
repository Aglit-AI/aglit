import React from 'react';

import { DetailPanel } from './DetailPanel';
import { PageFooter } from './PageFooter';
import type { DetailPanelProps } from './types';
import type { FooterAction } from './types';

const DEFAULT_PADDING = 'px-6 md:px-16 lg:px-32 xl:px-48';

interface DetailViewProps<T> extends Omit<
  DetailPanelProps<T>,
  'headerPaddingClassName' | 'tabPaddingClassName' | 'contentPaddingClassName'
> {
  footerLeftActions?: FooterAction[];
  footerRightActions?: FooterAction[];
  footerClassName?: string;
  footerPaddingClassName?: string;
  afterPanel?: React.ReactNode;
  showFooter?: boolean;
  onBack?: () => void;
  activeTabId?: string;
  onActiveTabChange?: (tabId: string) => void;
}

export function DetailView<T>({
  item,
  tabs,
  actions,
  loading,
  title,
  titleIcon,
  subtitle,
  subtitleClassName,
  quickActions,
  renderHeader,
  emptyStateTitle,
  emptyStateDescription,
  emptyStateIcon,
  tabNavigationVariant,
  footerLeftActions = [],
  footerRightActions = [],
  footerClassName = '',
  footerPaddingClassName,
  afterPanel,
  showFooter = true,
  onBack,
  activeTabId,
  onActiveTabChange,
}: DetailViewProps<T>) {
  const footerHasContent =
    (footerLeftActions?.length ?? 0) > 0 || (footerRightActions?.length ?? 0) > 0;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <DetailPanel
        item={item}
        tabs={tabs}
        actions={actions}
        loading={loading}
        activeTabId={activeTabId}
        onTabChange={onActiveTabChange}
        title={title}
        titleIcon={titleIcon}
        subtitle={subtitle}
        subtitleClassName={subtitleClassName}
        quickActions={quickActions}
        renderHeader={renderHeader}
        emptyStateTitle={emptyStateTitle}
        emptyStateDescription={emptyStateDescription}
        emptyStateIcon={emptyStateIcon}
        tabNavigationVariant={tabNavigationVariant}
        headerPaddingClassName={DEFAULT_PADDING}
        tabPaddingClassName={DEFAULT_PADDING}
        contentPaddingClassName={DEFAULT_PADDING}
        onBack={onBack}
      />

      {afterPanel}

      {showFooter && footerHasContent && (
        <div
          className={`h-[70px] border-t border-slate-800/60 bg-slate-950 ${footerClassName}`.trim()}
        >
          <PageFooter
            leftActions={footerLeftActions}
            rightActions={footerRightActions}
            className="h-full"
            paddingClassName={footerPaddingClassName || DEFAULT_PADDING}
          />
        </div>
      )}
    </div>
  );
}
