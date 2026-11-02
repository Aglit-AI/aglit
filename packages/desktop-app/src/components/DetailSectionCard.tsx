import React, { memo } from 'react';

interface DetailSectionCardProps {
  title: string;
  titleIcon?: React.ReactNode;
  /** Badge or small element to show right after the title */
  titleBadge?: React.ReactNode;
  description?: string;
  children: React.ReactNode;
  className?: string;
  headerRight?: React.ReactNode;
}

export const DetailSectionCard = memo(function DetailSectionCard({
  title,
  titleIcon,
  titleBadge,
  description,
  children,
  className,
  headerRight,
}: DetailSectionCardProps) {
  return (
    <section
      className={`rounded-2xl bg-slate-900/70 p-6 shadow-sm ring-1 ring-slate-700/50 ${className || ''}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            {titleIcon}
            {title}
            {titleBadge}
          </h3>
          {description && <p className="mt-1 text-sm text-slate-400">{description}</p>}
        </div>
        {headerRight ? <div className="flex-shrink-0">{headerRight}</div> : null}
      </div>
      <div className="mt-4 sm:mt-6 space-y-4">{children}</div>
    </section>
  );
});
