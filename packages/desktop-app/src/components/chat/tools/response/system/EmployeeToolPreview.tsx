import { memo } from 'react';

import { CheckCircle2, Loader2, UserRound, XCircle } from 'lucide-react';

import { ToolResponseProps } from '../../shared';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const capitalize = (value: string): string =>
  value.length ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value;

export const resolveEmployeePreviewText = (
  args: Record<string, unknown>,
  meta?: Record<string, unknown>
): string => {
  const actionLabel = text(meta?.actionLabel);
  const reason = text(meta?.toolReason) ?? text(meta?.reason);
  if (reason && reason.toLocaleLowerCase() !== actionLabel?.toLocaleLowerCase()) {
    return reason;
  }

  const subject =
    text(args.name) ??
    text(args.objective) ??
    text(args.description) ??
    text(args.employee_instructions) ??
    text(args.message);
  if (
    subject &&
    actionLabel &&
    !subject.toLocaleLowerCase().startsWith(actionLabel.toLocaleLowerCase())
  ) {
    return `${actionLabel} ${subject}`;
  }
  return (
    subject ??
    actionLabel ??
    (text(args.action) ? capitalize(text(args.action)!) : 'Employee activity')
  );
};

/** Compact employee activity stays in the standard preview row instead of repeating labels vertically. */
export const EmployeeToolPreview = memo(
  ({ args, _meta, isError, response }: ToolResponseProps & { response: boolean }) => {
    const label = resolveEmployeePreviewText(args, _meta as Record<string, unknown> | undefined);

    return (
      <div
        className="flex min-h-9 items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-foreground"
        data-employee-tool-preview
      >
        <UserRound className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={label}>
          {label}
        </span>
        {isError ? (
          <XCircle
            className="h-3.5 w-3.5 shrink-0 text-destructive"
            aria-label="Employee action failed"
          />
        ) : response ? (
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0 text-emerald-500"
            aria-label="Employee action finished"
          />
        ) : (
          <Loader2
            className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground"
            aria-label="Employee action in progress"
          />
        )}
      </div>
    );
  }
);
EmployeeToolPreview.displayName = 'EmployeeToolPreview';
