import { memo, type ReactNode } from 'react';

type ClassValue = string | false | null | undefined;

const joinClasses = (...values: ClassValue[]) => values.filter(Boolean).join(' ');

export const settingsCardButtonClass =
  'inline-flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60';

interface SettingsCardProps {
  icon: ReactNode;
  title: string;
  statusSlot?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  bodyClassName?: string;
}

export const SettingsCard = memo(function SettingsCard({
  icon,
  title,
  statusSlot,
  footer,
  children,
  className,
  contentClassName,
  bodyClassName,
}: SettingsCardProps) {
  return (
    <section className={className}>
      <div
        className={joinClasses(
          'flex h-full min-h-[208px] flex-col rounded-lg border border-blue-400/30 bg-slate-900/30 p-3',
          contentClassName
        )}
      >
        <div className="flex items-center gap-2 text-sm">
          {icon}
          <h4 className="text-md font-medium text-blue-100">{title}</h4>
          {statusSlot}
        </div>

        <div className={joinClasses('mt-2 flex-1', bodyClassName)}>{children}</div>

        {footer ? <div className="mt-4 border-t border-blue-400/20 pt-3">{footer}</div> : null}
      </div>
    </section>
  );
});
