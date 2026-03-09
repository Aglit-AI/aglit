import type { ReactNode, RefObject } from 'react';

import { AnchoredMenu } from './AnchoredMenu';

interface AnchoredLauncherMenuProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  widthClassName?: string;
  children: ReactNode;
}

export function AnchoredLauncherMenu({
  isOpen,
  onClose,
  anchorRef,
  side = 'bottom',
  align = 'end',
  widthClassName = 'w-[220px]',
  children,
}: AnchoredLauncherMenuProps) {
  return (
    <AnchoredMenu
      isOpen={isOpen}
      onClose={onClose}
      anchorRef={anchorRef}
      side={side}
      align={align}
      widthClassName={widthClassName}
      bodyClassName="px-0 py-0.5"
      compact
      hideHeader
      className="border-slate-600/95 bg-slate-900 shadow-[0_28px_80px_-20px_rgba(0,0,0,0.92)] ring-1 ring-black/45"
    >
      {children}
    </AnchoredMenu>
  );
}

export function LauncherMenuDivider() {
  return <div className="my-1 border-t border-slate-700/70" />;
}

export function LauncherMenuSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-4 py-1 text-[9px] font-semibold uppercase tracking-[0.08em] text-slate-500">
      {children}
    </div>
  );
}

export function LauncherMenuItem({
  icon,
  label,
  subtitle,
  onClick,
}: {
  icon?: ReactNode;
  label: ReactNode;
  subtitle?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 bg-transparent px-3 py-2 text-left text-slate-300 transition hover:bg-slate-800/80 hover:text-white"
    >
      {icon ? (
        <span className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/95">
          {icon}
        </span>
      ) : null}
      <span className={`min-w-0 ${subtitle ? 'flex flex-1 flex-col' : 'block flex-1'}`}>
        <span className="truncate text-[10px] font-medium">{label}</span>
        {subtitle ? <span className="truncate text-[9px] text-slate-500">{subtitle}</span> : null}
      </span>
    </button>
  );
}
