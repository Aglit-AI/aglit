import { useMemo, useState } from 'react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';

// GSD score: out of 100 tasks, how many get done start to finish on their own.
// It multiplies four rates, each nudged toward the middle (+1 / +2) so a handful of chats cannot hit 0 or 100.
// Absolute, so it does not move when other models join the view.

type Device = P1EmployeeFleetHealthOutput['devices'][number];
type Day = NonNullable<Device['model_benchmark_days']>[number];
export type GsdCounts = Pick<Day, 'tasks' | 'tasks_completed' | 'turns' | 'timed_turns' | 'model_stops' |
  'questions' | 'approvals_requested' | 'tool_calls' | 'tool_failures' | 'stopped_for_wrong_work' | 'evaluated_turns'>;

export const GSD_FORMULA = 'GSD = 100 × Finish × Follow-through × Autonomy × Tool reliability × Human takeover penalty.\n'
  + 'Finish = (done + 1) ÷ (tasks + 2)\nFollow-through = 1 − (quits + 1) ÷ (turns + 2)\n'
  + 'Autonomy = 1 ÷ (1 + (native input cards + approvals + 1) ÷ (done + 1))\nTool reliability = 1 − (failed + 1) ÷ (calls + 2)\n'
  + 'Human takeover penalty = 1 ÷ (1 + 4 × stopped for wrong work ÷ measured turns); no penalty without measured turns.';

export function gsdFactors(g: GsdCounts) {
  const done = g.tasks_completed, turns = Math.max(g.timed_turns, g.turns);
  return {
    finish: (done + 1) / (g.tasks + 2),
    follow: Math.max(0, 1 - (g.model_stops + 1) / (turns + 2)),
    autonomy: 1 / (1 + (g.questions + g.approvals_requested + 1) / (done + 1)),
    tools: Math.max(0, 1 - (g.tool_failures + 1) / (g.tool_calls + 2)),
    takeover: 1 / (1 + 4 * (g.stopped_for_wrong_work ?? 0) / Math.max(g.evaluated_turns ?? 0, 1)),
  };
}
/** No linked tasks means nothing to score. */
export function gsdScore(g: GsdCounts): number | undefined {
  if (!g.tasks) return undefined;
  const f = gsdFactors(g);
  return Math.round(100 * f.finish * f.follow * f.autonomy * f.tools * f.takeover);
}
export function gsdDetail(g: GsdCounts): string {
  const f = gsdFactors(g), p = (value: number) => `${Math.round(value * 100)}%`;
  return `Finish ${p(f.finish)} × Follow-through ${p(f.follow)} × Autonomy ${p(f.autonomy)} × Tools ${p(f.tools)} × Takeovers ${p(f.takeover)}`;
}

// Categorical slots in fixed order (reference palette); series take slots by name so a color always means the same row.
const STROKE = ['stroke-[#2a78d6] dark:stroke-[#3987e5]', 'stroke-[#eb6834] dark:stroke-[#d95926]', 'stroke-[#1baf7a] dark:stroke-[#199e70]',
  'stroke-[#eda100] dark:stroke-[#c98500]', 'stroke-[#e87ba4] dark:stroke-[#d55181]'];
const FILL = ['fill-[#2a78d6] dark:fill-[#3987e5]', 'fill-[#eb6834] dark:fill-[#d95926]', 'fill-[#1baf7a] dark:fill-[#199e70]',
  'fill-[#eda100] dark:fill-[#c98500]', 'fill-[#e87ba4] dark:fill-[#d55181]'];
const SWATCH = ['bg-[#2a78d6] dark:bg-[#3987e5]', 'bg-[#eb6834] dark:bg-[#d95926]', 'bg-[#1baf7a] dark:bg-[#199e70]',
  'bg-[#eda100] dark:bg-[#c98500]', 'bg-[#e87ba4] dark:bg-[#d55181]'];
const MAX_SERIES = STROKE.length;
// A day's score needs a few tasks behind it, or one task swings it from 0 to 100.
const MIN_DAY_TASKS = 3;
const DAYS = 7;

export type TrendSeries = { key: string; title: string };
type Point = { score?: number; tasks: number; detail?: string };

const W = 640, H = 200, PAD = { left: 30, right: 12, top: 10, bottom: 24 };

/** Daily GSD per row, last 7 days. `keyOf` places a day's counters in the same row the scoreboard uses. */
export function GsdTrend({ devices, series, keyOf }: {
  devices: Device[]; series: TrendSeries[]; keyOf: (day: Day, device: Device) => string;
}) {
  const [hover, setHover] = useState<number>();
  const dates = useMemo(() => Array.from({ length: DAYS }, (_, index) => {
    const date = new Date(); date.setDate(date.getDate() - (DAYS - 1 - index));
    return date.toLocaleDateString('en-CA');
  }), []);
  const shown = series.slice(0, MAX_SERIES);
  // Slot by name, not by rank, so filtering never repaints a model.
  const slots = useMemo(() => new Map([...shown].sort((a, b) => a.key.localeCompare(b.key)).map((item, index) => [item.key, index])), [shown]);
  const points = useMemo(() => {
    const sums = new Map<string, GsdCounts>();
    for (const device of devices) for (const day of device.model_benchmark_days ?? []) {
      const id = `${keyOf(day, device)}\u0001${day.day}`;
      const total = sums.get(id) ?? { tasks: 0, tasks_completed: 0, turns: 0, timed_turns: 0, model_stops: 0, questions: 0, approvals_requested: 0, tool_calls: 0, tool_failures: 0, stopped_for_wrong_work: 0, evaluated_turns: 0 };
      for (const field of Object.keys(total) as Array<keyof GsdCounts>) total[field] = (total[field] ?? 0) + (day[field] ?? 0);
      sums.set(id, total);
    }
    return new Map(shown.map(item => [item.key, dates.map((date): Point => {
      const counts = sums.get(`${item.key}\u0001${date}`);
      if (!counts) return { tasks: 0 };
      return counts.tasks >= MIN_DAY_TASKS ? { score: gsdScore(counts), tasks: counts.tasks, detail: gsdDetail(counts) } : { tasks: counts.tasks };
    })] as const));
  }, [devices, shown, dates, keyOf]);
  const hasData = [...points.values()].some(list => list.some(point => point.score !== undefined));
  if (!devices.some(device => device.model_benchmark_days)) return null;

  const x = (index: number) => PAD.left + (index * (W - PAD.left - PAD.right)) / (DAYS - 1);
  const y = (score: number) => PAD.top + ((100 - score) * (H - PAD.top - PAD.bottom)) / 100;
  const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' });
  const onMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * W;
    setHover(Math.max(0, Math.min(DAYS - 1, Math.round(((at - PAD.left) / (W - PAD.left - PAD.right)) * (DAYS - 1)))));
  };

  return <figure className="min-w-0 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
    <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">GSD score by day</span>
      <span className="text-xs text-neutral-500 dark:text-neutral-400">Each chat counts on the day it was last active · days with fewer than {MIN_DAY_TASKS} tasks are skipped</span>
    </figcaption>
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-700 dark:text-neutral-300" aria-label="Legend">
      {shown.map(item => <li key={item.key} className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className={`h-2 w-3 shrink-0 rounded-sm ${SWATCH[slots.get(item.key)!]}`} />
        <span className="truncate">{item.title}</span>
      </li>)}
    </ul>
    {!hasData ? <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">Not enough tasks per day yet.</p> : <div className="relative mt-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full touch-pan-y" role="img"
        aria-label="Daily GSD score for each row; values are in the table below the chart"
        onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(undefined)}>
        {[0, 25, 50, 75, 100].map(tick => <g key={tick}>
          <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} className="stroke-neutral-200 dark:stroke-neutral-700" strokeWidth={1} />
          <text x={PAD.left - 6} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-neutral-500 text-[11px] dark:fill-neutral-400">{tick}</text>
        </g>)}
        {dates.map((date, index) => <text key={date} x={x(index)} y={H - 6} textAnchor="middle" className="fill-neutral-500 text-[11px] dark:fill-neutral-400">{dayLabel(date)}</text>)}
        {hover !== undefined && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} className="stroke-neutral-400 dark:stroke-neutral-500" strokeWidth={1} />}
        {shown.map(item => {
          const list = points.get(item.key) ?? [], slot = slots.get(item.key)!;
          // Break the line over skipped days rather than drawing through them.
          const path = list.map((point, index) => point.score === undefined ? '' :
            `${index === 0 || list[index - 1].score === undefined ? 'M' : 'L'}${x(index)},${y(point.score)}`).join('');
          return <g key={item.key}>
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={STROKE[slot]} />
            {list.map((point, index) => point.score === undefined ? null :
              <circle key={index} cx={x(index)} cy={y(point.score)} r={hover === index ? 5 : 4} strokeWidth={2}
                className={`${FILL[slot]} stroke-white dark:stroke-neutral-900`} />)}
          </g>;
        })}
      </svg>
      {hover !== undefined && <div role="status" className={`pointer-events-none absolute top-1 z-10 w-max max-w-[16rem] rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs shadow-md dark:border-neutral-700 dark:bg-neutral-800 ${hover > DAYS / 2 ? 'left-2' : 'right-2'}`}>
        <div className="mb-1 font-semibold text-neutral-900 dark:text-neutral-100">{new Date(`${dates[hover]}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</div>
        {shown.map(item => { const point = points.get(item.key)?.[hover]; return <div key={item.key} className="flex items-center gap-1.5 text-neutral-700 dark:text-neutral-300" title={point?.detail}>
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${SWATCH[slots.get(item.key)!]}`} />
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className="pl-2 font-semibold tabular-nums text-neutral-900 dark:text-neutral-100">{point?.score ?? '–'}</span>
          <span className="w-12 text-right tabular-nums text-neutral-500 dark:text-neutral-400">{point?.tasks ? `${point.tasks} tasks` : ''}</span>
        </div>; })}
      </div>}
    </div>}
    <details className="mt-2 text-xs text-neutral-700 dark:text-neutral-300">
      <summary className="cursor-pointer">Table</summary>
      <table className="mt-1 w-full table-fixed tabular-nums">
        <thead><tr><th scope="col" className="w-2/5 text-left font-semibold">Row</th>
          {dates.map(date => <th key={date} scope="col" className="text-right font-semibold">{dayLabel(date)}</th>)}</tr></thead>
        <tbody>{shown.map(item => <tr key={item.key}><th scope="row" className="truncate text-left font-normal">{item.title}</th>
          {(points.get(item.key) ?? []).map((point, index) => <td key={index} className="text-right" title={point.detail}>{point.score ?? '–'}</td>)}</tr>)}</tbody>
      </table>
    </details>
  </figure>;
}
