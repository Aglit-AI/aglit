import type { CSSProperties } from 'react';
import { Trophy } from 'lucide-react';

// At-a-glance comparison: one row per group, a 0–100 GSD score bar, and one cell per key metric
// shaded on a single blue ramp where darker means better than the other rows (dark mode: brighter).

export type ScoreColumn<T> = {
  id: string; short: string; label: string; hint: string;
  better: 1 | -1;
  /** Shown on phones too; the rest appear from the small breakpoint up. */
  mobile?: boolean;
  value(row: T): number | undefined;
  format(value: number): string;
};
type ScoreRow = { title: string; subtitle?: string; sessions: number };
export type ScoredRow<T> = { row: T; score?: number; cells: Array<{ value?: number; level?: number }> };

const LIGHT = ['bg-[#cde2fb]', 'bg-[#9ec5f4]', 'bg-[#6da7ec]', 'bg-[#2a78d6]', 'bg-[#184f95]'];
const DARK = ['dark:bg-[#0d366b]', 'dark:bg-[#184f95]', 'dark:bg-[#256abf]', 'dark:bg-[#3987e5]', 'dark:bg-[#6da7ec]'];
const INK = ['text-neutral-900 dark:text-white', 'text-neutral-900 dark:text-white', 'text-neutral-900 dark:text-white',
  'text-white dark:text-neutral-950', 'text-white dark:text-neutral-950'];
// A score needs at least this many metrics with data, so one lucky column cannot top the board.
const MIN_SCORED_CELLS = 3;

/** Places each comparable row between the worst (0) and best (1) row on every column; the score is the average. */
export function scoreRows<T extends ScoreRow>(rows: T[], columns: ScoreColumn<T>[], comparable: (row: T) => boolean): ScoredRow<T>[] {
  const ranges = columns.map(column => {
    const values = rows.filter(comparable).map(row => column.value(row)).filter((value): value is number => value !== undefined);
    return values.length > 1 ? { min: Math.min(...values), max: Math.max(...values) } : undefined;
  });
  return rows.map(row => {
    const cells = columns.map((column, index) => {
      const value = column.value(row);
      const range = ranges[index];
      if (value === undefined || !range || !comparable(row)) return { value };
      const spread = range.max - range.min;
      const position = spread > 0 ? (value - range.min) / spread : 0.5;
      return { value, level: column.better === 1 ? position : 1 - position };
    });
    const levels = cells.map(cell => cell.level).filter((level): level is number => level !== undefined);
    return { row, cells, score: levels.length >= MIN_SCORED_CELLS ? Math.round(100 * levels.reduce((sum, level) => sum + level, 0) / levels.length) : undefined };
  }).sort((left, right) => (right.score ?? -1) - (left.score ?? -1) || right.row.sessions - left.row.sessions);
}

export function FleetScoreboard<T extends ScoreRow>({ scored, columns, heading }: { scored: ScoredRow<T>[]; columns: ScoreColumn<T>[]; heading: string }) {
  const mobileCount = columns.filter(column => column.mobile).length;
  const style = {
    '--board-cols': `minmax(5rem,1.3fr) minmax(3rem,0.8fr) repeat(${mobileCount},minmax(2.4rem,1fr))`,
    '--board-cols-sm': `minmax(6.5rem,1.5fr) minmax(4.5rem,1.1fr) repeat(${columns.length},minmax(2.6rem,1fr))`,
  } as CSSProperties;
  const gridClass = 'grid items-center gap-1 [grid-template-columns:var(--board-cols)] sm:[grid-template-columns:var(--board-cols-sm)]';
  const leaderScore = scored[0]?.score;
  return <div className="min-w-0 rounded-xl border border-neutral-200 bg-white p-2 dark:border-neutral-700 dark:bg-neutral-900 sm:p-3">
    <div role="table" aria-label="GSD scoreboard" style={style} className="min-w-0">
      <div role="row" className={`${gridClass} pb-1.5 text-[11px] font-semibold leading-tight text-neutral-600 dark:text-neutral-300`}>
        <span role="columnheader">{heading}</span>
        <span role="columnheader" className="cursor-help underline decoration-dotted decoration-neutral-400 underline-offset-2"
          title={`GSD score = 100 × average over the columns of (value − worst) ÷ (best − worst).\nWorst and best are taken across rows with 10+ chats, so 100 means best on every column and 0 worst on every one.\nColumns: ${columns.map(column => column.short).join(', ')}. A row needs 3+ columns with data to get a score.`}>GSD score</span>
        {columns.map(column => <span key={column.id} role="columnheader" title={`${column.label}: ${column.hint}`}
          className={`cursor-help truncate text-center underline decoration-dotted decoration-neutral-400 underline-offset-2 ${column.mobile ? '' : 'hidden sm:block'}`}>{column.short}</span>)}
      </div>
      {scored.map(({ row, score, cells }) => {
        const leader = score !== undefined && score === leaderScore;
        return <div role="row" key={`${row.title}:${row.subtitle ?? ''}`} className={`${gridClass} border-t border-neutral-100 py-1.5 dark:border-neutral-800`}>
          <span role="cell" className="min-w-0">
            <span className={`flex items-center gap-1 truncate text-sm text-neutral-900 dark:text-neutral-100 ${leader ? 'font-semibold' : 'font-medium'}`}>
              {leader && <Trophy aria-label="Top score" className="h-3.5 w-3.5 shrink-0 text-neutral-700 dark:text-neutral-200" />}
              <span className="truncate" title={row.title}>{row.title}</span>
            </span>
            <span className="block truncate text-xs text-neutral-500 dark:text-neutral-400">
              {row.subtitle ? `${row.subtitle} · ` : ''}{row.sessions} chats
            </span>
          </span>
          <span role="cell" className="flex min-w-0 items-center gap-1.5" title={score === undefined ? 'Too few chats or metrics to score' : `GSD score ${score} of 100`}>
            <span className="hidden h-2 min-w-0 flex-1 overflow-hidden rounded-full sm:block bg-neutral-200 dark:bg-neutral-700">
              {score !== undefined && <span className="block h-full rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" style={{ width: `${Math.max(score, 3)}%` }} />}
            </span>
            <span className="w-full text-right text-sm font-semibold sm:w-7 tabular-nums text-neutral-900 dark:text-neutral-100">{score ?? '–'}</span>
          </span>
          {columns.map((column, index) => {
            const cell = cells[index];
            const level = cell.level === undefined ? undefined : Math.min(4, Math.floor(cell.level * 5));
            const text = cell.value === undefined ? 'no data' : column.format(cell.value);
            return <span key={column.id} role="cell" title={`${column.label}: ${text}. ${column.hint}`} aria-label={`${column.label}: ${text}`}
              className={`flex h-9 min-w-0 items-center justify-center rounded-md px-0.5 text-xs font-semibold tabular-nums ${column.mobile ? '' : 'hidden sm:flex'} ${
                level === undefined ? 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400' : `${LIGHT[level]} ${DARK[level]} ${INK[level]}`}`}>
              <span className="truncate">{cell.value === undefined ? '–' : column.format(cell.value)}</span>
            </span>;
          })}
        </div>;
      })}
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-600 dark:text-neutral-400">
      <span className="flex items-center gap-1" aria-hidden="true">
        Worse {LIGHT.map((swatch, index) => <span key={swatch} className={`h-3 w-4 rounded-sm ${swatch} ${DARK[index]}`} />)} Better
      </span>
      <span>Grey: no data, or too few chats to compare. Hover a column name for its definition.</span>
    </div>
  </div>;
}
