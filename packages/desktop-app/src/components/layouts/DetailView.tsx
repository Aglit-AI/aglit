import React from 'react';

import { DetailPanel } from './DetailPanel';
import { PageFooter } from './PageFooter';
import type { DetailPanelProps } from './types';
import type { FooterAction } from './types';

const DEFAULT_PADDING = 'px-8';

interface DetailViewProps<T>
  extends Omit<
    DetailPanelProps<T>,
    'headerPaddingClassName' | 'tabPaddingClassName' | 'contentPaddingClassName'
  > {
  footerLeftActions?: FooterAction[];
  footerRightActions?: FooterAction[];
  footerClassName?: string;
  footerPaddingClassName?: string;
  afterPanel?: React.ReactNode;
  showFooter?: boolean;
}

export function DetailView<T>({
  item,
  tabs,
  actions,
  loading,
  title,
  subtitle,
  subtitleClassName,
  quickActions,
  renderHeader,
  emptyStateTitle,
  emptyStateDescription,
  emptyStateIcon,
  footerLeftActions = [],
  footerRightActions = [],
  footerClassName = '',
  footerPaddingClassName,
  afterPanel,
  showFooter = true,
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
        title={title}
        subtitle={subtitle}
        subtitleClassName={subtitleClassName}
        quickActions={quickActions}
        renderHeader={renderHeader}
        emptyStateTitle={emptyStateTitle}
        emptyStateDescription={emptyStateDescription}
        emptyStateIcon={emptyStateIcon}
        headerPaddingClassName={DEFAULT_PADDING}
        tabPaddingClassName={DEFAULT_PADDING}
        contentPaddingClassName={DEFAULT_PADDING}
      />

      {afterPanel}

      {showFooter && footerHasContent && (
        <div
          className={`h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 ${footerClassName}`.trim()}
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
