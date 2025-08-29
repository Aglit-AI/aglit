import React from 'react';

interface PageLayoutProps {
  title: string;
  Icon?: React.ComponentType<any>;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

export function PageLayout({ title, Icon, actions, children }: PageLayoutProps) {
  return (
    <div className="flex flex-col h-full p-6 overflow-auto relative">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          {Icon && <Icon className="text-accent-yellow" size={24} />}
          <h1 className="text-2xl font-semibold text-warm-900 dark:text-dark-bg-800">{title}</h1>
        </div>
        {actions}
      </div>
      <div className="max-w-5xl w-full">{children}</div>
    </div>
  );
}

export default PageLayout;
