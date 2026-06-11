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
    <div className="shrink-0 border-t border-neutral-200 bg-white px-4 py-4 sm:px-5 md:px-6">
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
    ? 'settings-section-shell relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-white text-neutral-950'
    : useSmallSidebarLayout
      ? 'settings-section-shell relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-[168px,minmax(0,1fr)] overflow-hidden bg-white text-neutral-950 sm:grid-cols-[220px,minmax(0,1fr)]'
      : `settings-section-shell relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-white text-neutral-950 ${desktopSidebarColumnsClassName}`;
  const asideClassName = compact
    ? 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-neutral-200 bg-neutral-50 p-2'
    : useSmallSidebarLayout
      ? 'min-h-0 overflow-x-hidden overflow-y-auto border-r border-neutral-200 bg-neutral-50 p-1 sm:p-2'
      : 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-neutral-200 bg-neutral-50 p-2 md:overflow-x-hidden md:overflow-y-auto md:border-b-0 md:border-r md:p-4';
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
        className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-950"
      >
        <X className="h-4 w-4" />
      </button>
      <aside className={asideClassName}>
        {sectionLabel ? (
          <p
            className={`pb-2 font-medium text-neutral-500 ${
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
                          ? 'bg-white text-neutral-950 shadow-sm ring-1 ring-neutral-200'
                          : 'text-neutral-600 hover:bg-white hover:text-neutral-950'
                      }`
                    : useSmallSidebarLayout
                      ? `flex w-full items-center gap-1 rounded-lg px-1 py-1 text-left transition-colors sm:gap-1.5 sm:px-1.5 sm:py-1.5 ${
                          selected
                            ? 'bg-white text-neutral-950 shadow-sm ring-1 ring-neutral-200'
                            : 'text-neutral-600 hover:bg-white hover:text-neutral-950'
                        }`
                      : `inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors md:flex md:w-full ${
                          selected
                            ? 'bg-white text-neutral-950 shadow-sm ring-1 ring-neutral-200'
                            : 'text-neutral-600 hover:bg-white hover:text-neutral-950'
                        }`
                }
              >
                <span
                  className={`flex shrink-0 items-center justify-center rounded-md border ${
                    useSmallSidebarLayout ? 'h-5 w-5' : 'h-6 w-6'
                  } ${
                    selected
                      ? 'border-neutral-900 bg-neutral-900 text-white'
                      : 'border-neutral-200 bg-white text-neutral-500'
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
                    <span className="shrink-0 text-[10px] text-neutral-500">{item.status}</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white">
        <div className={contentClassName}>{children}</div>
        {footer ? <SettingsSectionFooter>{footer}</SettingsSectionFooter> : null}
      </div>
    </div>
  );
}

export { SettingsSectionFooter };
export type { SettingsSectionShellItem };
