import { Bot, ChevronDown, RefreshCw } from 'lucide-react';

export const employeeSelectorTriggerClassName = 'relative flex min-h-12 w-full min-w-0 items-center gap-2 overflow-hidden rounded-full border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-4 py-1.5 text-left text-[var(--aglit-color-text)] transition-colors duration-200 hover:border-[var(--aglit-line-soft)] hover:bg-[var(--aglit-color-raised)] focus:outline-none focus-visible:border-[var(--aglit-color-focus)] focus-visible:ring-2 focus-visible:ring-ring/20';

export function EmployeeSelectorTriggerContent({ label, open, loading = false, isCurrent = false }: {
  label: string;
  open: boolean;
  loading?: boolean;
  isCurrent?: boolean;
}) {
  return (
    <>
    <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-text)]" aria-hidden="true" />
    <span className="min-w-0 flex-1" aria-live="polite">
      <span className="block text-[10px] font-medium leading-none text-[var(--aglit-color-secondary)]">
        Employee
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        {loading ? (
          <RefreshCw size={11} className="shrink-0 animate-spin text-[var(--aglit-color-secondary)]" />
        ) : null}
        <span className="relative mt-1 block h-4 min-w-0 flex-1 overflow-hidden">
          <span
            key={label}
            className="block truncate text-xs font-medium leading-4 animate-[employee-selector-label-in_180ms_ease-out]"
          >
            {label}
          </span>
        </span>
        {isCurrent ? <span className="mt-1 shrink-0 text-[11px] leading-4 text-[var(--aglit-color-secondary)]">(This Employee)</span> : null}
      </span>
    </span>
    <ChevronDown
      size={15}
      className={`shrink-0 text-[var(--aglit-color-secondary)] transition ${open ? 'rotate-180' : ''}`}
    />
    </>
  );
}
