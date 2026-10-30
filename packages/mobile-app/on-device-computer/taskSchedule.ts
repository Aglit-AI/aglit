import type { TaskTrigger, TimeBasedTrigger } from '@aglit-ai/types/generated/tool-schemas';

function nativeWallTime(timezone: string) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const parts = (at: number) => Object.fromEntries(format.formatToParts(new Date(at)).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  const wall = (year: number, month: number, day: number, hour: number, minute: number) => {
    const value = Date.UTC(year, month - 1, day, hour, minute), offsets = new Set<number>();
    for (const delta of [-86400000, 0, 86400000]) { const at = value + delta, p = parts(at); offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at); }
    return [...offsets].map(offset => value - offset).filter(at => { const p = parts(at); return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute; }).sort((a, b) => a - b);
  };
  return { parts, wall };
}

export function validateNativeTaskTriggers(triggers: TaskTrigger[]) {
  if (!Array.isArray(triggers) || triggers.length > 4) throw new Error('Use at most four task schedules');
  for (const trigger of triggers) {
    if (trigger.type !== 'time' || !['once', 'hourly', 'daily', 'weekly', 'monthly'].includes(trigger.frequency)) throw new Error('This phone supports once, hourly, daily, weekly and monthly schedules; email, webhook and custom cron triggers are unavailable');
    if (trigger.runOnNextAvailability === false) throw new Error('This phone resumes missed schedules when the computer is opened; skipping missed runs is unavailable');
    if (trigger.cronExpression) throw new Error('Custom cron schedules are unavailable on this phone');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trigger.startDate) || !/^\d{2}:\d{2}$/.test(trigger.timeOfDay)) throw new Error('Invalid schedule date or time');
    const [hour, minute] = trigger.timeOfDay.split(':').map(Number);
    if (hour > 23 || minute > 59 || new Date(trigger.startDate + 'T00:00:00Z').toISOString().slice(0, 10) !== trigger.startDate) throw new Error('Invalid schedule date or time');
    const { wall } = nativeWallTime(trigger.timezone);
    if (trigger.frequency === 'once' || trigger.frequency === 'hourly') {
      const [year, month, day] = trigger.startDate.split('-').map(Number);
      if (!wall(year, month, day, hour, minute).length) throw new Error('This schedule starts at a time that does not exist in its timezone. Choose another start time.');
    }
    if (trigger.frequency === 'weekly' && (!trigger.daysOfWeek?.length || trigger.daysOfWeek.some(day => !Number.isInteger(day) || day < 0 || day > 6))) throw new Error('Choose at least one weekday');
  }
}

function next(trigger: TimeBasedTrigger, after: number) {
  const { parts, wall } = nativeWallTime(trigger.timezone);
  const [year, month, day] = trigger.startDate.split('-').map(Number), [hour, minute] = trigger.timeOfDay.split(':').map(Number);
  const earliest = wall(year, month, day, hour, minute)[0];
  if (trigger.frequency === 'once') return earliest !== undefined && earliest > after ? earliest : null;
  const start = parts(Math.max(after, earliest ?? Date.UTC(year, month - 1, day))), base = Date.UTC(start.year, start.month - 1, start.day);
  for (let offset = 0; offset <= 400; offset++) {
    const date = new Date(base + offset * 86400000), y = date.getUTCFullYear(), m = date.getUTCMonth() + 1, d = date.getUTCDate();
    if (trigger.frequency === 'weekly' && !trigger.daysOfWeek!.includes(date.getUTCDay())) continue;
    if (trigger.frequency === 'monthly' && d !== day) continue;
    const hours = trigger.frequency === 'hourly' ? Array.from({ length: 24 }, (_, i) => i) : [hour];
    const candidates = hours.flatMap(h => { const instants = wall(y, m, d, h, minute); return trigger.frequency === 'hourly' ? instants : instants.slice(0, 1); }).filter(at => at > after && at >= (earliest ?? Date.UTC(year, month - 1, day))).sort((a, b) => a - b);
    if (candidates.length) return candidates[0];
  }
  throw new Error('No schedule occurrence is available in the next 400 days');
}

export function nextNativeTaskRun(triggers: TaskTrigger[], after: number): string | null {
  validateNativeTaskTriggers(triggers);
  const candidates = triggers.map(trigger => next(trigger as TimeBasedTrigger, after)).filter((at): at is number => at !== null);
  return candidates.length ? new Date(Math.min(...candidates)).toISOString() : null;
}
