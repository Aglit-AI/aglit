import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Rolling 24-hour token usage per team for the Aglit Account Pool. State stays on the pool
 * host (device-owned); the signed team-v1 dispatch carries the team's daily limit.
 */
const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_EVENTS_PER_TEAM = 20_000;
type TeamUsageFile = { version: 1; teams: Record<string, [atMs: number, tokens: number][]> };

const usage = new Map<string, [number, number][]>();
let loadedPath: string | null = null;

const load = (path: string): void => {
  if (loadedPath === path) return;
  usage.clear();
  loadedPath = path;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as TeamUsageFile;
    if (parsed?.version !== 1 || !parsed.teams || typeof parsed.teams !== 'object') return;
    for (const [teamId, events] of Object.entries(parsed.teams)) {
      if (!Array.isArray(events)) continue;
      usage.set(teamId, events.filter(event => Array.isArray(event) &&
        Number.isFinite(event[0]) && Number.isFinite(event[1]) && event[1] >= 0) as [number, number][]);
    }
  } catch {
    // Missing or unreadable state starts empty; the per-request limit still applies.
  }
};

const prune = (teamId: string, now: number): [number, number][] => {
  const events = (usage.get(teamId) ?? []).filter(([atMs]) => atMs > now - WINDOW_MS);
  usage.set(teamId, events.slice(-MAX_EVENTS_PER_TEAM));
  return usage.get(teamId)!;
};

const persist = (path: string, now: number): void => {
  const teams: TeamUsageFile['teams'] = {};
  for (const teamId of usage.keys()) {
    const events = prune(teamId, now);
    if (events.length) teams[teamId] = events;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ version: 1, teams } satisfies TeamUsageFile), { mode: 0o600 });
  renameSync(temporary, path);
};

export const teamTokensUsed = (path: string, teamId: string, now = Date.now()): number => {
  load(path);
  return prune(teamId, now).reduce((total, [, tokens]) => total + tokens, 0);
};

export const recordTeamTokens = (path: string, teamId: string, tokens: number, now = Date.now()): void => {
  if (!Number.isFinite(tokens) || tokens <= 0) return;
  load(path);
  prune(teamId, now).push([now, Math.round(tokens)]);
  try {
    persist(path, now);
  } catch (error) {
    console.warn('[ModelProxy] Team usage could not be saved', {
      teamId, error: error instanceof Error ? error.message : String(error),
    });
  }
};

export const teamQuotaRetryAfterSeconds = (path: string, teamId: string, dailyTokenLimit: number, now = Date.now()): number => {
  load(path);
  const events = prune(teamId, now);
  let remaining = events.reduce((total, [, tokens]) => total + tokens, 0);
  for (const [timestamp, tokens] of events) {
    remaining -= tokens;
    if (remaining < dailyTokenLimit) return Math.max(1, Math.ceil((timestamp + WINDOW_MS - now) / 1000));
  }
  return 60;
};
