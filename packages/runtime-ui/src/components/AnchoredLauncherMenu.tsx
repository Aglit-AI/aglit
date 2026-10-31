import type { ReactNode, RefObject } from 'react';

import { AnchoredMenu } from './AnchoredMenu';
import { ResponsiveOverlayDivider, ResponsiveOverlayMenuItem } from './ResponsiveOverlay';

interface AnchoredLauncherMenuProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  widthClassName?: string;
  title?: ReactNode;
  mobilePresentation?: 'page' | 'popover';
  children: ReactNode;
}

export function AnchoredLauncherMenu({
  isOpen,
  onClose,
  anchorRef,
  side = 'bottom',
  align = 'end',
  widthClassName = 'w-[280px]',
  title,
  mobilePresentation,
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
      bodyClassName="p-2"
      compact
      hideHeader={!title}
      title={title}
      mobilePresentation={mobilePresentation}
    >
      {children}
    </AnchoredMenu>
  );
}

export function LauncherMenuDivider() {
  return <ResponsiveOverlayDivider />;
}

export function LauncherMenuSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-blue-600">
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
    <ResponsiveOverlayMenuItem onClick={onClick} icon={icon} label={label} subtitle={subtitle} />
  );
}
