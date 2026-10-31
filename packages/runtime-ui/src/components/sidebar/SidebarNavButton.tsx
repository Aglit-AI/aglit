import React, { memo } from 'react';

export type SidebarIcon = React.ComponentType<{
  size?: number | string;
  className?: string;
}>;

interface SidebarNavButtonProps {
  collapsed: boolean;
  icon: SidebarIcon;
  label?: React.ReactNode;
  title?: string;
  href?: string;
  active?: boolean;
  nested?: boolean;
  onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  trailing?: React.ReactNode;
  badge?: React.ReactNode;
  className?: string;
}

const baseClassNames =
  'group relative w-full flex items-center rounded-2xl font-semibold tracking-tight transition-all duration-300 no-underline';

const isModifiedClick = (event: React.MouseEvent<HTMLElement>): boolean =>
  event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.button !== 0;

export const SidebarNavButton = memo(function SidebarNavButton({
  collapsed,
  icon: Icon,
  label,
  title,
  href,
  active = false,
  nested = false,
  onClick,
  trailing,
  badge,
  className = '',
}: SidebarNavButtonProps) {
  const typographyClass = nested ? 'text-[13px]' : 'text-sm';
  const spacingClass = collapsed
    ? 'mx-auto h-9 w-9 justify-center p-0'
    : nested
      ? 'gap-2 pl-7 pr-2 py-2'
      : 'gap-2 px-1.5 py-2.5';
  const colorClass = active
    ? 'bg-slate-800/90 text-white shadow-[0_4px_12px_rgba(2,6,23,0.4)] border border-slate-700/50'
    : nested
      ? 'text-slate-300/90 hover:text-white hover:bg-slate-900/50 border border-transparent'
      : 'text-slate-300 hover:text-white hover:bg-slate-900/60 border border-transparent';

  const classes = [baseClassNames, typographyClass, spacingClass, colorClass, className]
    .filter(Boolean)
    .join(' ');

  const iconSize = nested ? 14 : 16;
  const content = (
    <>
      <span className="relative">
        <Icon size={iconSize} className="transition-transform duration-300 group-hover:scale-110" />
        {badge}
      </span>
      {!collapsed && label && (
        <>
          <span className="flex-1 text-left">{label}</span>
          {trailing}
        </>
      )}
    </>
  );

  if (href) {
    return (
      <a
        className={classes}
        title={title}
        href={href}
        onClick={event => {
          if (!onClick || isModifiedClick(event)) {
            return;
          }
          event.preventDefault();
          onClick(event);
        }}
      >
        {content}
      </a>
    );
  }

  return (
    <button className={classes} title={title} onClick={onClick}>
      {content}
    </button>
  );
});
