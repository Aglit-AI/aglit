import { Bot, ChevronDown, RefreshCw } from 'lucide-react';

export function EmployeeSelectorTriggerContent({ label, open, loading = false }: {
  label: string;
  open: boolean;
  loading?: boolean;
}) {
  return (
    <>
    <Bot className="h-3.5 w-3.5 shrink-0 text-neutral-700" aria-hidden="true" />
    <span className="min-w-0 flex-1" aria-live="polite">
      <span className="block text-[10px] font-medium leading-none text-neutral-500">
        Employee
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        {loading ? (
          <RefreshCw size={11} className="shrink-0 animate-spin text-neutral-500" />
        ) : null}
        <span className="relative mt-1 block h-4 min-w-0 flex-1 overflow-hidden">
          <span
            key={label}
            className="block truncate text-xs font-medium leading-4 animate-[employee-selector-label-in_180ms_ease-out]"
          >
            {label}
          </span>
        </span>
      </span>
    </span>
    <ChevronDown
      size={15}
      className={`shrink-0 text-neutral-600 transition ${open ? 'rotate-180' : ''}`}
    />
    </>
  );
}
