import type { ReactNode } from 'react';

type SetupTone = 'neutral' | 'info' | 'success' | 'warning';

const toneClasses: Record<SetupTone, string> = {
  neutral: 'border-slate-700/70 bg-slate-900/50 text-slate-200',
  info: 'border-cyan-400/35 bg-cyan-500/10 text-cyan-50',
  success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100',
  warning: 'border-amber-500/40 bg-amber-500/10 text-amber-100',
};

type ClassValue = string | false | null | undefined;

const joinClasses = (...values: ClassValue[]) => values.filter(Boolean).join(' ');

export const setupPrimaryButtonClass =
  'inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-60';

export const setupSecondaryButtonClass =
  'inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-60';

export const setupSuccessButtonClass =
  'inline-flex items-center justify-center rounded-full border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-400/70 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60';

export const setupInlineLinkClass =
  'shrink-0 text-xs text-cyan-200 underline underline-offset-2 transition hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-60';

interface SetupStepLayoutProps {
  title: string;
  subtitle?: ReactNode;
  headerAction?: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}

export function SetupStepLayout({
  title,
  subtitle,
  headerAction,
  summary,
  children,
  footer,
}: SetupStepLayoutProps) {
  return (
    <div className="flex h-full flex-col gap-5 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-lg font-semibold text-slate-100">{title}</p>
          {subtitle ? <p className="mt-1 text-slate-300">{subtitle}</p> : null}
        </div>
        {headerAction}
      </div>

      {summary}

      <div className="flex-1 space-y-4">{children}</div>

      {footer ? <div className="flex flex-wrap items-center gap-2">{footer}</div> : null}
    </div>
  );
}

interface SetupStepBannerProps {
  tone?: SetupTone;
  children: ReactNode;
  className?: string;
}

export function SetupStepBanner({ tone = 'neutral', children, className }: SetupStepBannerProps) {
  return (
    <div
      className={joinClasses('rounded-xl border px-3 py-2 text-xs', toneClasses[tone], className)}
    >
      {children}
    </div>
  );
}

interface SetupStepCardProps {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function SetupStepCard({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: SetupStepCardProps) {
  return (
    <section
      className={joinClasses(
        'rounded-2xl border border-slate-700/70 bg-slate-900/35 p-4',
        className
      )}
    >
      <div
        className={joinClasses(
          actions ? 'flex flex-col gap-3 md:flex-row md:items-start md:justify-between' : ''
        )}
      >
        <div className={joinClasses(actions ? 'min-w-0 flex-1' : '')}>
          {title ? <p className="text-sm font-semibold text-slate-100">{title}</p> : null}
          {description ? <p className="mt-1 text-xs text-slate-300">{description}</p> : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap gap-2 md:max-w-[220px] md:justify-end">
            {actions}
          </div>
        ) : null}
      </div>
      {children ? (
        <div className={joinClasses(title || description || actions ? 'mt-3' : '', bodyClassName)}>
          {children}
        </div>
      ) : null}
    </section>
  );
}
