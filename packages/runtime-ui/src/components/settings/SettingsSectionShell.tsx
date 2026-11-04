import { type ReactNode, useState } from 'react';

import { ArrowLeft, ChevronRight, type LucideIcon, X } from 'lucide-react';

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
  const { isCompact, isMobilePage } = useDialogLayout();
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const useCompactLayout = compact || isCompact;
  const rootClassName = useCompactLayout
    ? 'settings-section-shell relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-white text-neutral-950'
    : `settings-section-shell relative grid h-[80vh] max-h-[80vh] min-h-0 grid-cols-1 overflow-hidden bg-white text-neutral-950 ${desktopSidebarColumnsClassName}`;
  const asideClassName = useCompactLayout
    ? 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-neutral-200 bg-neutral-50 p-2'
    : 'min-h-0 overflow-x-auto overflow-y-hidden border-b border-neutral-200 bg-neutral-50 p-2 md:overflow-x-hidden md:overflow-y-auto md:border-b-0 md:border-r md:p-4';
  const itemListClassName = useCompactLayout
    ? 'flex min-w-max snap-x snap-mandatory gap-1'
    : 'flex min-w-max gap-1 md:block md:min-w-0 md:space-y-1';
  const contentClassName = useCompactLayout
    ? 'min-h-0 flex-1 overflow-y-auto px-4 py-5'
    : 'min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5 sm:py-6 md:px-7';

  if (isMobilePage) {
    const activeItem = items.find(item => item.id === activeItemId);
    return (
      <div className="settings-section-shell flex h-full min-h-0 flex-col bg-white text-neutral-950">
        {mobileDetailOpen ? (
          <>
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              aria-label="Back to settings sections"
              className="flex min-h-12 shrink-0 items-center gap-3 border-b border-neutral-200 px-4 py-3 text-left text-sm font-semibold"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{activeItem?.label ?? sectionLabel}</span>
            </button>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5">
              {children}
            </div>
            {footer ? <SettingsSectionFooter>{footer}</SettingsSectionFooter> : null}
          </>
        ) : (
          <nav
            aria-label="Settings sections"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
          >
            <p className="mb-4 text-sm text-neutral-500">
              Choose a section to manage your account and preferences.
            </p>
            <div className="overflow-hidden rounded-2xl border border-neutral-200 divide-y divide-neutral-200">
              {items.map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onItemSelect(item.id);
                    setMobileDetailOpen(true);
                  }}
                  className="flex min-h-20 w-full items-center gap-3 bg-white px-4 py-4 text-left hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-900"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
                    <item.Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{item.label}</span>
                    <span className="mt-1 block text-xs leading-5 text-neutral-500">
                      {item.description}
                    </span>
                    {item.status ? (
                      <span className="mt-1 block text-xs text-neutral-500">{item.status}</span>
                    ) : null}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-neutral-400" />
                </button>
              ))}
            </div>
          </nav>
        )}
      </div>
    );
  }

  return (
    <div className={rootClassName}>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        className="absolute right-3 top-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-950"
      >
        <X className="h-4 w-4" />
      </button>
      <aside className={asideClassName}>
        <div aria-hidden="true" className={useCompactLayout ? 'h-14' : 'h-14 md:hidden'} />
        {sectionLabel ? (
          <p
            className={`pb-2 font-medium text-neutral-500 ${
              useCompactLayout ? 'px-1 text-[10px]' : 'px-3 text-[11px]'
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
                  useCompactLayout
                    ? `inline-flex min-h-11 shrink-0 snap-start items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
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
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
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
                      useCompactLayout
                        ? 'whitespace-nowrap text-[12px] leading-5'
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
