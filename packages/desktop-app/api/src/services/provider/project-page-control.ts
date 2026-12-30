import { randomUUID } from 'node:crypto';

type Job = { id: string; command: Record<string, string>; delivered: boolean; finish(answer?: string): void };
type Viewer = { token: string; seen: number; job?: Job; wake?: () => void };
const viewers = new Map<string, Viewer>();
const key = (employee: string, session: string, page: string) => JSON.stringify([employee, session, page]);
const ttl = 28000;

// Never queue work for the next viewer or retry a delivered mutation.
export async function exchangeProjectControl(employee: string, page: string, data: unknown) {
  const { session, token, reply, stop } = (data ?? {}) as Record<string, unknown>;
  if (typeof session !== 'string' || !/^[\w.-]{1,180}$/.test(session) ||
      typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token)) throw Error('Invalid viewer');
  const now = Date.now();
  for (const [id, entry] of viewers) {
    if (now - entry.seen > ttl) {
      entry.job?.finish();
      viewers.delete(id);
    }
  }
  const id = key(employee, session, page);
  const current = viewers.get(id);
  if (current && current.token !== token) throw Error('Another viewer has control');
  if (stop) {
    current?.job?.finish();
    current?.wake?.();
    viewers.delete(id);
    return null;
  }
  if (!current && viewers.size >= 128) throw Error('Too many viewers');
  const viewer: Viewer = current ?? { token, seen: now };
  viewer.seen = now;
  viewers.set(id, viewer);
  if (viewer.job?.delivered) {
    const result = reply as { id?: unknown; answer?: unknown } | undefined;
    if (result?.id === viewer.job.id && typeof result.answer === 'string' && result.answer.length <= 32000) viewer.job.finish(result.answer);
  }
  if (!viewer.job) {
    if (viewer.wake) throw Error('Duplicate connection');
    await new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        delete viewer.wake;
        resolve();
      };
      const timer = setTimeout(wake, 5000);
      viewer.wake = wake;
    });
  }
  const job = viewer.job;
  if (viewers.get(id) !== viewer || !job || job.delivered) return null;
  job.delivered = true;
  return { id: job.id, ...job.command };
}

export function requestProjectControl(employee: string, session: string, page: string, input: Record<string, unknown>) {
  const viewer = viewers.get(key(employee, session, page));
  if (!viewer || Date.now() - viewer.seen > ttl) throw Error('Enable Agent control in this chat’s Project tab on the source computer.');
  if (viewer.job) throw Error('A project action is already in progress');
  const { operation } = input;
  if (typeof operation !== 'string' || !['snapshot', 'inspect', 'click', 'type', 'evaluate'].includes(operation)) throw Error('Unknown operation');
  const command: Record<string, string> = { operation };
  const field = (name: string, max: number) => {
    const value = input[name];
    if (typeof value !== 'string' || (name !== 'text' && !value.trim()) || value.length > max) throw Error('Invalid ' + name);
    command[name] = value;
  };
  if (['inspect', 'click', 'type'].includes(operation)) field('selector', 500);
  if (operation === 'type') field('text', 4000);
  if (operation === 'evaluate') field('code', 8000);
  return new Promise<string>((resolve, reject) => {
    const id = randomUUID();
    const finish = (answer?: string) => {
      clearTimeout(timer);
      if (viewer.job?.id === id) delete viewer.job;
      if (answer === undefined) reject(Error('Viewer disconnected or timed out. Check the page before repeating the action.'));
      else resolve(answer);
    };
    const timer = setTimeout(finish, 30000);
    viewer.job = { id, command, finish, delivered: false };
    viewer.wake?.();
  });
}
