import { useRef } from 'react';
import { Trophy } from 'lucide-react';
import { GSD_FORMULA } from './FleetGsd';
import { HorizontalScrollbar } from '../shared/HorizontalScrollbar';

// At-a-glance comparison: one row per group, a 0–100 GSD score bar, and one cell per key metric
// shaded on a single blue ramp where darker means better than the other rows (dark mode: brighter).

export type ScoreColumn<T> = {
  id: string; short: string; label: string; hint: string;
  better?: 1 | -1;
  detail?(row: T): string | undefined;
  value(row: T): number | undefined;
  format(value: number): string;
};
type ScoreRow = { key: string; title: string; sessions: number; tasks: number };
export type ScoredRow<T> = { row: T; score?: number; detail?: string; cells: Array<{ value?: number; level?: number }> };

const LIGHT = ['bg-[#cde2fb]', 'bg-[#9ec5f4]', 'bg-[#6da7ec]', 'bg-[#2a78d6]', 'bg-[#184f95]'];
const DARK = ['dark:bg-[#0d366b]', 'dark:bg-[#184f95]', 'dark:bg-[#256abf]', 'dark:bg-[#3987e5]', 'dark:bg-[#6da7ec]'];
const INK = ['text-neutral-900 dark:text-white', 'text-neutral-900 dark:text-white', 'text-neutral-900 dark:text-white',
  'text-white dark:text-neutral-950', 'text-white dark:text-neutral-950'];
const TROPHIES = [
  { label: 'Gold: first place', color: 'text-amber-700 dark:text-amber-300' },
  { label: 'Silver: second place', color: 'text-slate-600 dark:text-slate-300' },
  { label: 'Bronze: third place', color: 'text-orange-800 dark:text-orange-400' },
];
/** Shades each cell by where it sits between the worst and best comparable row; the score itself is absolute (see FleetGsd). */
export function scoreRows<T extends ScoreRow>(rows: T[], columns: ScoreColumn<T>[],
  score: (row: T) => number | undefined, detail: (row: T) => string): ScoredRow<T>[] {
  const withChats = rows.filter(row => row.sessions > 0);
  const ranges = columns.map(column => {
    if (column.better === undefined) return;
    const values = withChats.map(row => column.value(row)).filter((value): value is number => value !== undefined);
    return values.length > 1 ? { min: Math.min(...values), max: Math.max(...values) } : undefined;
  });
  return rows.map(row => {
    const cells = columns.map((column, index) => {
      const value = column.value(row);
      const range = ranges[index];
      if (value === undefined || !range || !row.sessions) return { value };
      const spread = range.max - range.min;
      const position = spread > 0 ? (value - range.min) / spread : 0.5;
      return { value, level: column.better === 1 ? position : 1 - position };
    });
    const value = score(row);
    return { row, cells, score: value, detail: value === undefined ? undefined : detail(row) };
  }).sort((left, right) => (right.score ?? -1) - (left.score ?? -1) || right.row.sessions - left.row.sessions);
}

export function FleetScoreboard<T extends ScoreRow>({ scored, columns, heading }: { scored: ScoredRow<T>[]; columns: ScoreColumn<T>[]; heading: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const places = new Map<number, number>();
  scored.forEach(({ score }, index) => {
    if (score !== undefined && !places.has(score)) places.set(score, index);
  });
  const sticky = 'sticky left-0 z-10 w-40 min-w-40 max-w-64 border-r border-neutral-200 px-2 text-left dark:border-neutral-700 sm:w-56';
  return <div className="group min-w-0 rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
    <div className="px-2 [&>input:disabled]:hidden group-hover:[&>input:not(:disabled)]:opacity-100">
      <HorizontalScrollbar target={viewport} label="Scroll evaluation columns" />
    </div>
    <div ref={viewport} role="region" aria-label="Evaluation metrics" tabIndex={0} className="overflow-x-auto rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2">
      <table aria-label="GSD scoreboard" className="w-max min-w-full border-separate border-spacing-0 text-sm">
        <thead className="bg-neutral-50 text-xs font-semibold text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200">
          <tr>
            <th scope="col" className={`${sticky} bg-neutral-50 py-2 dark:bg-neutral-800`}>{heading}</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right" title={`${GSD_FORMULA}\nScores require a linked task.`}>GSD score</th>
            {columns.map(column => <th key={column.id} scope="col" title={`${column.label}: ${column.hint}`}
              className="max-w-32 px-3 py-2 text-center leading-tight">{column.short}</th>)}
          </tr>
        </thead>
        <tbody>{scored.map(({ row, score, detail, cells }) => {
          const place = score === undefined ? undefined : places.get(score);
          const trophy = place === undefined ? undefined : TROPHIES[place];
          return <tr key={row.key} className="[&>*]:border-t [&>*]:border-neutral-100 dark:[&>*]:border-neutral-800">
            <th scope="row" className={`${sticky} bg-white py-2 align-middle dark:bg-neutral-900`}>
              <span className={`flex items-start gap-1 text-neutral-900 dark:text-neutral-100 ${place === 0 ? 'font-semibold' : 'font-medium'}`}>
                {trophy && <span role="img" aria-label={trophy.label} title={trophy.label} className={`mt-0.5 shrink-0 ${trophy.color}`}>
                  <Trophy aria-hidden="true" className="h-3.5 w-3.5" />
                </span>}
                <span className="min-w-0 [overflow-wrap:anywhere]">{row.title}</span>
              </span>
              <span className="block text-xs font-normal tabular-nums text-neutral-500 dark:text-neutral-400">
                {row.sessions.toLocaleString()} chats · {row.tasks.toLocaleString()} tasks
              </span>
            </th>
            <td className="px-3 py-2" title={score === undefined ? 'No eligible GSD score' : `GSD ${score}\n${detail}`}>
              <div className="flex items-center justify-end gap-2">
                {score !== undefined && <span className="h-2 w-12 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700">
                  <span className="block h-full rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" style={{ width: `${score}%` }} />
                </span>}
                <span className="w-6 text-right font-semibold tabular-nums">{score ?? '–'}</span>
              </div>
            </td>
            {columns.map((column, index) => {
              const cell = cells[index];
              const level = cell.level === undefined ? undefined : Math.min(4, Math.floor(cell.level * 5));
              const text = cell.value === undefined ? '–' : column.format(cell.value);
              const breakdown = column.detail?.(row);
              return <td key={column.id} className="min-w-16 px-1 py-1.5 text-center tabular-nums"
                title={`${column.label}: ${cell.value === undefined ? 'no data' : text}. ${column.hint}`}>
                <span className={`flex min-h-9 flex-col items-center justify-center rounded-md px-2 py-1 text-xs font-semibold ${level === undefined
                  ? 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200' : `${LIGHT[level]} ${DARK[level]} ${INK[level]}`}`}>
                  {text}
                  {breakdown && <span className="whitespace-nowrap text-[11px] font-normal">{breakdown}</span>}
                </span>
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-neutral-200 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-400">
      <span className="flex items-center gap-1" aria-hidden="true">
        Worse {LIGHT.map((swatch, index) => <span key={swatch} className={`h-3 w-4 rounded-sm ${swatch} ${DARK[index]}`} />)} Better
      </span>
      <span>Blue shading compares rates. A dash marks unavailable data.</span>
    </div>
  </div>;
}
