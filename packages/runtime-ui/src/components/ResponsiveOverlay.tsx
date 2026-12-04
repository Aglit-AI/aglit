import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { uiText } from './layouts/typography';

export const RESPONSIVE_OVERLAY_PANEL_CLASS =
  'aglit-overlay-surface relative overflow-hidden rounded-[28px] border border-[var(--aglit-color-border)] bg-[rgb(var(--aglit-color-surface-rgb))] text-[var(--aglit-color-text)] [color-scheme:light] dark:[color-scheme:dark] shadow-[0_28px_84px_-34px_rgba(0,0,0,0.32)] ring-1 ring-black/5 backdrop-blur-2xl';

export const RESPONSIVE_OVERLAY_BACKDROP_CLASS = 'bg-black/45 backdrop-blur-sm';

type ResponsiveOverlaySurfaceProps = HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  mobileSheet?: boolean;
  unstyled?: boolean;
};

export function ResponsiveOverlaySurface({
  children,
  mobileSheet = false,
  unstyled = false,
  className = '',
  ...props
}: ResponsiveOverlaySurfaceProps) {
  return (
    <div
      {...props}
      data-responsive-overlay="true"
      data-responsive-overlay-layout={mobileSheet ? 'mobile-sheet' : 'desktop'}
      className={`${unstyled ? '' : RESPONSIVE_OVERLAY_PANEL_CLASS} ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function ResponsiveOverlayGrabber() {
  return (
    <div className="flex h-5 flex-none items-center justify-center bg-transparent" aria-hidden="true" data-responsive-overlay-grabber="true">
      <span className="h-1 w-10 rounded-full bg-neutral-300" />
    </div>
  );
}

export function ResponsiveOverlayHeader({
  title,
  description,
  trailing,
  compact = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-none items-center gap-3 border-b border-neutral-200 bg-white ${compact ? 'px-4 py-3' : 'px-4 py-4 sm:px-5'}`}
      data-responsive-overlay-header="true"
    >
      <div className="min-w-0 flex-1">
        <div className={`truncate ${uiText.body} font-semibold text-neutral-950`}>{title}</div>
        {description ? (
          <div className={`mt-0.5 truncate ${uiText.caption} text-neutral-500`}>{description}</div>
        ) : null}
      </div>
      {trailing}
    </div>
  );
}

export function ResponsiveOverlayBody({
  children,
  className = '',
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={`min-h-0 overflow-y-auto overscroll-contain ${className}`.trim()}
      style={style}
      data-responsive-overlay-body="true"
    >
      {children}
    </div>
  );
}

export function ResponsiveOverlayMenuItem({
  icon,
  label,
  subtitle,
  href,
  onClick,
  danger = false,
}: {
  icon?: ReactNode;
  label: ReactNode;
  subtitle?: ReactNode;
  href?: string;
  onClick: () => void;
  danger?: boolean;
}) {
  const className = `group flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-950/70 ${
    danger
      ? 'text-rose-700 hover:bg-rose-50'
      : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950'
  }`;
  const content = (
    <>
      {icon ? (
        <span
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-xl border ${
            danger
              ? 'border-rose-100 bg-rose-50 text-rose-600'
              : 'border-neutral-200 bg-neutral-50 text-neutral-700'
          }`}
        >
          {icon}
        </span>
      ) : null}
      <span className={`min-w-0 ${subtitle ? 'flex flex-1 flex-col' : 'block flex-1'}`}>
        <span className={`truncate ${uiText.control} font-semibold`}>{label}</span>
        {subtitle ? <span className={`truncate ${uiText.caption} text-neutral-500`}>{subtitle}</span> : null}
      </span>
    </>
  );
  if (href) {
    return (
      <a
        href={href}
        role="menuitem"
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          onClick();
        }}
        className={className}
        data-responsive-overlay-menu-item="true"
      >
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={className}
      data-responsive-overlay-menu-item="true"
    >
      {content}
    </button>
  );
}

export function ResponsiveOverlayDivider() {
  return <div className="my-1 border-t border-neutral-200" />;
}
