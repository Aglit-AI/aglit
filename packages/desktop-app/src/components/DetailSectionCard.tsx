import React from 'react';

interface DetailSectionCardProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
  headerRight?: React.ReactNode;
}

export function DetailSectionCard({
  title,
  description,
  children,
  className,
  headerRight,
}: DetailSectionCardProps) {
  return (
    <section
      className={`rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700 ${className || ''}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">{title}</h3>
          {description && (
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{description}</p>
          )}
        </div>
        {headerRight ? <div className="flex-shrink-0">{headerRight}</div> : null}
      </div>
      <div className="mt-4 sm:mt-6 space-y-4">{children}</div>
    </section>
  );
}
