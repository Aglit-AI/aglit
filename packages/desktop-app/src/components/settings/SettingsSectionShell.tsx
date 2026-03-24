import type { ReactNode } from 'react';

import { type LucideIcon, X } from 'lucide-react';

import { useDialogLayout } from '../Dialog';

interface SettingsSectionShellItem {
  id: string;
  label: string;
  description: string;
  Icon: LucideIcon;
  status?: string;
}

interface SettingsSectionShellProps {
  sectionLabel?: string;
  activeItemId: string;
  items: SettingsSectionShellItem[];
  onItemSelect: (itemId: string) => void;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  compact?: boolean;
  desktopSidebarColumnsClassName?: string;
}

function SettingsSectionFooter({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 border-t border-slate-800/80 bg-slate-950/95 px-4 py-4 sm:px-5 md:px-6">
      {children}
    </div>
  );
}

export function SettingsSectionShell({
  sectionLabel,
  activeItemId,
  items,
  onItemSelect,
  onClose,
  children,
  footer,
  compact = false,
  desktopSidebarColumnsClassName = 'md:grid-cols-[280px,minmax(0,1fr)]',
}: SettingsSectionShellProps) {
  const { isCompact } = useDialogLayout();
  const useSmallSidebarLayout = !compact && isCompact;
  const rootClassName = compact
    ? 'relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-slate-950'
    : useSmallSidebarLayout
      ? 'relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-[168px,minmax(0,1fr)] overflow-hidden bg-slate-950 sm:grid-cols-[220px,minmax(0,1fr)]'
      : `relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-slate-950 ${desktopSidebarColumnsClassName}`;
  const asideClassName = compact
    ? 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-slate-800/90 bg-slate-900/95 p-2'
    : useSmallSidebarLayout
      ? 'min-h-0 overflow-x-hidden overflow-y-auto border-r border-slate-800/90 bg-slate-900/95 p-1 sm:p-2'
      : 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-slate-800/90 bg-slate-900/95 p-2 md:overflow-x-hidden md:overflow-y-auto md:border-b-0 md:border-r md:p-4';
  const itemListClassName = compact
    ? 'flex min-w-max gap-1'
    : useSmallSidebarLayout
      ? 'block min-w-0 space-y-1'
      : 'flex min-w-max gap-1 md:block md:min-w-0 md:space-y-1';
  const contentClassName = compact
    ? 'min-h-0 flex-1 overflow-y-auto px-4 py-5'
    : useSmallSidebarLayout
      ? 'min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-4 sm:py-4'
      : 'min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5 sm:py-6 md:px-7';

  return (
    <div className={rootClassName}>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900 text-slate-300 transition hover:border-slate-500 hover:text-white"
      >
        <X className="h-4 w-4" />
      </button>
      <aside className={asideClassName}>
        {sectionLabel ? (
          <p
            className={`pb-2 font-medium text-slate-500 ${
              useSmallSidebarLayout ? 'px-1.5 text-[10px]' : 'px-3 text-[11px]'
            }`}
          >
            {sectionLabel}
          </p>
        ) : null}

        <div className={itemListClassName}>
          {items.map(item => {
            const selected = item.id === activeItemId;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onItemSelect(item.id)}
                className={
                  compact
                    ? `inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                        selected
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                      }`
                    : useSmallSidebarLayout
                      ? `flex w-full items-center gap-1 rounded-lg px-1 py-1 text-left transition-colors sm:gap-1.5 sm:px-1.5 sm:py-1.5 ${
                          selected
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                        }`
                      : `inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors md:flex md:w-full ${
                          selected
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                        }`
                }
              >
                <span
                  className={`flex shrink-0 items-center justify-center rounded-md border ${
                    useSmallSidebarLayout ? 'h-5 w-5' : 'h-6 w-6'
                  } ${
                    selected
                      ? 'border-slate-700 bg-slate-800 text-white'
                      : 'border-slate-800 bg-slate-900 text-slate-400'
                  }`}
                >
                  <item.Icon className="h-[11px] w-[11px]" />
                </span>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span
                    className={`font-medium ${
                      useSmallSidebarLayout
                        ? 'whitespace-normal break-words text-[11px] leading-4'
                        : 'whitespace-normal break-words text-[12px] leading-5'
                    }`}
                  >
                    {item.label}
                  </span>
                  {item.status ? (
                    <span className="shrink-0 text-[10px] text-slate-500">{item.status}</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-slate-950/92">
        <div className={contentClassName}>{children}</div>
        {footer ? <SettingsSectionFooter>{footer}</SettingsSectionFooter> : null}
      </div>
    </div>
  );
}

export { SettingsSectionFooter };
export type { SettingsSectionShellItem };
