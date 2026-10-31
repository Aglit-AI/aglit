import { Dialog } from '../Dialog';

/** Presentation values supplied by the canonical task performance contract. */
export type TaskWeekScoreDisplay = {
  dateLabel: string;
  inProgress: boolean;
  scoredTaskCount: number;
  eligibleTaskCount: number;
  composite: number | null;
  timeliness: number | null;
  quality: number | null;
  tokenUse: number | null;
  competence: number | null;
};

type TaskWeekScoreDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  previous: TaskWeekScoreDisplay | null;
  current: TaskWeekScoreDisplay | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
};

function scoreLabel(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '—';
}

const dimensions = [
  ['timeliness', 'Timeliness'],
  ['quality', 'Quality'],
  ['tokenUse', 'Token use'],
  ['competence', 'Competence'],
] as const;

export function TaskWeekScoreDialog({
  isOpen,
  onClose,
  previous,
  current,
  loading = false,
  error,
  onRetry,
}: TaskWeekScoreDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Team performance"
      description="Manager self-evaluations · Equal-weight scores out of 100"
      showHeaderIcon={false}
      maxWidth="md"
    >
      {loading ? (
        <p role="status" className="p-4 text-sm text-slate-500">
          Loading weekly scores…
        </p>
      ) : error ? (
        <div role="alert" className="space-y-3 p-4 text-sm text-slate-700">
          <p>{error}</p>
          {onRetry ? (
            <button type="button" onClick={onRetry} className="font-medium underline">
              Retry
            </button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4 p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-3">
            {[
              ['Previous week', previous],
              ['Current week', current],
            ].map(([label, rawWeek]) => {
              const week = rawWeek as TaskWeekScoreDisplay | null;
              return (
                <section
                  key={label as string}
                  className="min-w-0 rounded-xl border border-neutral-200 bg-neutral-50/60 p-3 sm:p-4"
                >
                  <h3 className="text-xs font-semibold text-slate-600">{label as string}</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    {week?.dateLabel ?? 'Date unavailable'}
                  </p>
                  <p className="mt-3 text-3xl font-semibold tabular-nums tracking-tight text-neutral-950">
                    {scoreLabel(week?.composite)}
                    <span className="ml-1 text-xs font-normal text-slate-400">/100</span>
                  </p>
                  <p className="mt-2 text-xs text-slate-500">
                    {week
                      ? `${week.scoredTaskCount} of ${week.eligibleTaskCount} tasks scored`
                      : 'No evaluation data'}
                  </p>
                  {week?.inProgress ? (
                    <p className="mt-1 text-[11px] text-slate-500">In progress</p>
                  ) : null}
                </section>
              );
            })}
          </div>
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Previous and current week performance dimensions</caption>
            <thead>
              <tr className="border-b border-neutral-200 text-slate-500">
                <th scope="col" className="py-2 font-medium">
                  Dimension
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Previous
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Current
                </th>
              </tr>
            </thead>
            <tbody>
              {dimensions.map(([key, label]) => (
                <tr key={key} className="border-b border-neutral-100 last:border-0">
                  <th scope="row" className="py-2.5 font-medium text-slate-700">
                    {label}
                  </th>
                  <td className="py-2.5 text-right tabular-nums text-slate-600">
                    {scoreLabel(previous?.[key])}
                  </td>
                  <td className="py-2.5 text-right tabular-nums text-slate-900">
                    {scoreLabel(current?.[key])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11px] leading-4 text-slate-500">
            Each reviewed task counts once per week. Unscored tasks are shown in coverage and do not
            count as zero. The current week remains provisional.
          </p>
        </div>
      )}
    </Dialog>
  );
}
