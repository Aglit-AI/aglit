import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';

import { PathManager } from '../../utils/path-manager';

const DEFAULT_TASK_PROVIDER_LIMIT_COOLDOWN_MS = 30 * 60_000;

export function getTaskProviderLimitCooldownPath(): string {
  try {
    return path.join(PathManager.getUserDataPath(), 'runtime', 'task-provider-limit-cooldown.json');
  } catch {
    return path.join('/tmp', 'aglit-task-provider-limit-cooldown.json');
  }
}

export async function readTaskProviderLimitCooldown(): Promise<{
  active: boolean;
  untilMs: number;
}> {
  try {
    const parsed = JSON.parse(await fs.readFile(getTaskProviderLimitCooldownPath(), 'utf8')) as {
      until?: unknown;
    };
    const untilMs = typeof parsed.until === 'string' ? Date.parse(parsed.until) : 0;
    return {
      active: Number.isFinite(untilMs) && untilMs > Date.now(),
      untilMs: Number.isFinite(untilMs) ? untilMs : 0,
    };
  } catch {
    return { active: false, untilMs: 0 };
  }
}

export async function recordTaskProviderLimitCooldown(input: {
  runId: string;
  taskId: string;
  occurredAtMs?: number;
}): Promise<number> {
  const now = Date.now();
  const rawDuration = process.env.AGLIT_TASK_PROVIDER_LIMIT_COOLDOWN_MS;
  const parsedDuration =
    typeof rawDuration === 'string' ? Number.parseInt(rawDuration.trim(), 10) : NaN;
  const durationMs =
    Number.isFinite(parsedDuration) && parsedDuration >= 60_000
      ? parsedDuration
      : DEFAULT_TASK_PROVIDER_LIMIT_COOLDOWN_MS;
  const existing = await readTaskProviderLimitCooldown();
  const occurredAtMs =
    Number.isFinite(input.occurredAtMs) && Number(input.occurredAtMs) > 0
      ? Math.min(Number(input.occurredAtMs), now)
      : now;
  const untilMs = Math.max(existing.untilMs, occurredAtMs + durationMs);
  if (untilMs <= now) {
    return untilMs;
  }
  const cooldownPath = getTaskProviderLimitCooldownPath();
  const tempPath = `${cooldownPath}.${process.pid}.${randomUUID()}.tmp`;

  await fs.mkdir(path.dirname(cooldownPath), { recursive: true });
  try {
    await fs.writeFile(
      tempPath,
      JSON.stringify(
        {
          recordedAt: new Date(now).toISOString(),
          until: new Date(untilMs).toISOString(),
          runId: input.runId,
          taskId: input.taskId,
          occurredAt: new Date(occurredAtMs).toISOString(),
          reason: 'provider_limit',
        },
        null,
        2
      ),
      'utf8'
    );
    await fs.rename(tempPath, cooldownPath);
  } catch (error) {
    try {
      await fs.unlink(tempPath);
    } catch {
      // Best-effort cleanup for an unpublished temp file.
    }
    throw error;
  }
  return untilMs;
}
