import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';

export const RESPONSIVE_OVERLAY_PANEL_CLASS =
  'relative overflow-hidden rounded-[28px] border border-blue-100/90 bg-[linear-gradient(180deg,rgba(239,246,255,0.98)_0%,rgba(255,255,255,0.99)_18%,rgba(255,255,255,0.99)_100%)] text-slate-950 shadow-[0_28px_84px_-34px_rgba(30,64,175,0.38)] ring-1 ring-blue-500/5 backdrop-blur-2xl before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-20 before:h-1 before:bg-gradient-to-r before:from-blue-500 before:via-cyan-400 before:to-blue-600';

export const RESPONSIVE_OVERLAY_BACKDROP_CLASS = 'bg-slate-950/45 backdrop-blur-sm';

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
    <div
      className="flex h-5 flex-none items-center justify-center bg-gradient-to-b from-blue-50 to-white"
      aria-hidden="true"
    >
      <span className="h-1 w-10 rounded-full bg-blue-300/80" />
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
      className={`flex flex-none items-center gap-3 border-b border-blue-100 bg-white/80 ${compact ? 'px-4 py-3' : 'px-4 py-4 sm:px-5'}`}
      data-responsive-overlay-header="true"
    >
      <span className="h-8 w-1 flex-none rounded-full bg-gradient-to-b from-blue-500 to-cyan-400" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-950">{title}</div>
        {description ? (
          <div className="mt-0.5 truncate text-xs text-slate-500">{description}</div>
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
  onClick,
  danger = false,
}: {
  icon?: ReactNode;
  label: ReactNode;
  subtitle?: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70 ${
        danger
          ? 'text-rose-700 hover:bg-rose-50'
          : 'text-slate-700 hover:bg-blue-50 hover:text-blue-950'
      }`}
      data-responsive-overlay-menu-item="true"
    >
      {icon ? (
        <span
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-xl border ${
            danger
              ? 'border-rose-100 bg-rose-50 text-rose-600'
              : 'border-blue-100 bg-gradient-to-br from-blue-50 to-cyan-50 text-blue-700'
          }`}
        >
          {icon}
        </span>
      ) : null}
      <span className={`min-w-0 ${subtitle ? 'flex flex-1 flex-col' : 'block flex-1'}`}>
        <span className="truncate text-sm font-semibold">{label}</span>
        {subtitle ? <span className="truncate text-xs text-slate-500">{subtitle}</span> : null}
      </span>
    </button>
  );
}

export function ResponsiveOverlayDivider() {
  return <div className="my-1 border-t border-blue-100/80" />;
}
