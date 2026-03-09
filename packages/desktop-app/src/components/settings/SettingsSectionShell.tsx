import type { ReactNode } from 'react';

import { type LucideIcon, X } from 'lucide-react';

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
}: SettingsSectionShellProps) {
  return (
    <div className="relative grid h-[76vh] max-h-[76vh] min-h-0 grid-cols-[224px,minmax(0,1fr)] overflow-hidden bg-slate-950 sm:grid-cols-[236px,minmax(0,1fr)]">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900 text-slate-300 transition hover:border-slate-500 hover:text-white"
      >
        <X className="h-4 w-4" />
      </button>
      <aside className="min-h-0 overflow-y-auto border-r border-slate-800/90 bg-slate-900/95 p-3.5 sm:p-4">
        {sectionLabel ? (
          <p className="px-3 pb-2 text-[11px] font-medium text-slate-500">{sectionLabel}</p>
        ) : null}

        <div className="space-y-1">
          {items.map(item => {
            const selected = item.id === activeItemId;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onItemSelect(item.id)}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                  selected
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                }`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
                    selected
                      ? 'border-slate-700 bg-slate-800 text-white'
                      : 'border-slate-800 bg-slate-900 text-slate-400'
                  }`}
                >
                  <item.Icon className="h-[11px] w-[11px]" />
                </span>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium">{item.label}</span>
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
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5 md:px-6">{children}</div>
        {footer ? <SettingsSectionFooter>{footer}</SettingsSectionFooter> : null}
      </div>
    </div>
  );
}

export { SettingsSectionFooter };
export type { SettingsSectionShellItem };
