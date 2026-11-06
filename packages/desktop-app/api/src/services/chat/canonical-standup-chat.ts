import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ensureSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { ensureSessionTimeline } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

export type CanonicalStandupChatInput = {
  taskId: string;
  deviceId: string;
  employeeId: string;
  title: string;
  /** Delivered durable chat selected by the task owner; never a provisional run ID. */
  canonicalSessionId?: string;
  /** Caller resolves the session under its already authorized owning agent/workspace. */
  resolveSessionPath: (sessionId: string) => string;
};

const assertIdentity = (value: string, name: string): void => {
  if (
    !value ||
    value.length > 200 ||
    value !== value.trim() ||
    /[\x00-\x20/\\]/.test(value) ||
    value === '.' ||
    value === '..'
  ) {
    throw new Error(`Invalid canonical stand-up ${name}`);
  }
};

export function stableStandupTitle(title: string): string {
  return title.trim().replace(/(stand[ -]?up)\s*[—–]\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{4}-|\d{1,2}:).*$/i, '$1') || 'Team Standup';
}

/** Internal provisioning only. Creates persisted config/timeline, never a provider or tool run. */
export async function ensureCanonicalStandupChat(input: CanonicalStandupChatInput): Promise<{
  sessionId: string;
  sessionPath: string;
  created: boolean;
}> {
  for (const field of ['taskId', 'deviceId', 'employeeId'] as const) {
    assertIdentity(input[field], field);
  }
  if (input.canonicalSessionId !== undefined) assertIdentity(input.canonicalSessionId, 'sessionId');
  const bindingKey = createHash('sha256')
    .update(JSON.stringify([input.deviceId, input.employeeId, input.taskId]))
    .digest('hex');
  let sessionId =
    input.canonicalSessionId ??
    `standup-${createHash('sha256')
      .update(JSON.stringify([input.deviceId, input.employeeId, input.taskId]))
      .digest('hex')
      .slice(0, 40)}`;
  let sessionPath = input.resolveSessionPath(sessionId);
  if (!path.isAbsolute(sessionPath))
    throw new Error('Canonical stand-up requires an absolute owning session path');
  if (!input.canonicalSessionId) {
    try {
      const index = JSON.parse(
        await fs.promises.readFile(
          path.join(path.dirname(sessionPath), '.canonical-standups.json'),
          'utf8'
        )
      );
      const bound = index.bindings?.[bindingKey] ?? Object.values(index.bindings ?? {})
        .slice(0, 1000)
        .find((entry: any) => entry && ['taskId', 'deviceId', 'employeeId'].every(
          field => entry[field] === input[field as keyof CanonicalStandupChatInput]
        )) as Record<string, any> | undefined;
      if (
        bound &&
        ['taskId', 'deviceId', 'employeeId'].every(
          field => bound[field] === input[field as keyof CanonicalStandupChatInput]
        )
      ) {
        assertIdentity(bound.sessionId, 'sessionId');
        const boundPath = input.resolveSessionPath(bound.sessionId);
        if (!path.isAbsolute(boundPath) || path.dirname(boundPath) !== path.dirname(sessionPath))
          throw new Error('Canonical stand-up owning path conflicts');
        sessionId = bound.sessionId;
        sessionPath = boundPath;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  await fs.promises.mkdir(sessionPath, { recursive: true });
  const identity = {
    taskId: input.taskId,
    deviceId: input.deviceId,
    employeeId: input.employeeId,
    sessionId,
  };
  const created = await ensureSessionConfigFile(
    path.join(sessionPath, 'session-config.json'),
    {
      ...identity,
      title: stableStandupTitle(input.title),
      titleSource: 'task',
      defaultStarred: true,
    },
    current => {
      for (const [field, expected] of Object.entries(identity)) {
        if (current[field] !== undefined && current[field] !== expected) {
          throw new Error(`Canonical stand-up ${field} conflicts with persisted chat`);
        }
      }
      // A designation is not a per-user preference. The public preference's explicit
      // false always wins; also preserve any existing config-level opt-out.
      const userTitle = current.titleSource === 'user' && typeof current.title === 'string';
      return { ...identity, title: stableStandupTitle(userTitle ? current.title as string : input.title), titleSource: userTitle ? 'user' : 'task', defaultStarred: current.defaultStarred !== false };
    }
  );
  ensureSessionTimeline(sessionPath);
  await ensureSessionConfigFile(
    path.join(path.dirname(sessionPath), '.canonical-standups.json'),
    { bindings: { [bindingKey]: identity } },
    current => ({
      bindings: {
        ...Object.fromEntries(Object.entries((current.bindings as Record<string, unknown>) ?? {}).map(
          ([key, entry]) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [key, entry];
            const { workspaceId: _legacyWorkspaceId, ...binding } = entry as Record<string, unknown>;
            return [key, binding];
          }
        )),
        [bindingKey]: identity,
      },
    })
  );
  return { sessionId, sessionPath, created };
}

/** Discovery is a reference only: authoritative config and normal history auth still decide access. */
export async function readCanonicalStandupSessionNames(parent: string): Promise<string[]> {
  let bindings: unknown;
  try {
    const stat = await fs.promises.stat(path.join(parent, '.canonical-standups.json'));
    if (stat.size > 256 * 1024) return [];
    bindings = JSON.parse(
      await fs.promises.readFile(path.join(parent, '.canonical-standups.json'), 'utf8')
    ).bindings;
  } catch {
    return [];
  }
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return [];
  const names: string[] = [];
  for (const reference of Object.values(bindings).slice(0, 1000)) {
    if (!reference || typeof reference !== 'object') continue;
    const ref = reference as Record<string, unknown>;
    try {
      for (const field of ['taskId', 'deviceId', 'employeeId', 'sessionId']) {
        if (typeof ref[field] !== 'string') throw new Error('Invalid reference');
        assertIdentity(ref[field] as string, field);
      }
      const config = JSON.parse(
        await fs.promises.readFile(
          path.join(parent, ref.sessionId as string, 'session-config.json'),
          'utf8'
        )
      );
      if (
        config.defaultStarred === true &&
        ['taskId', 'deviceId', 'employeeId', 'sessionId'].every(key => config[key] === ref[key])
      )
        names.push(ref.sessionId as string);
    } catch {
      /* Stale or malformed references never grant access. */
    }
  }
  return [...new Set(names)];
}
