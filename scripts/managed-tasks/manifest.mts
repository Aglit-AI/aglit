import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseDocument } from 'yaml';
import type { CreateTaskRequest, TimeBasedTrigger } from '../../packages/types/src/task-types.js';

const checks = {
  'staging-signup-readiness': {
    name: 'Staging sign-up readiness',
    description: 'Check session storage health and advertised Apple and email sign-in options, without signing in.',
  },
};

export type CheckId = keyof typeof checks;
type Draft = Pick<CreateTaskRequest, 'name' | 'description' | 'trigger' | 'status'> & { status: 'draft' };

function record(value: unknown, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a managed task mapping');
  }
  if (keys && (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)))) {
    throw new Error(`Expected only these fields: ${keys.join(', ')}`);
  }
  return value as Record<string, unknown>;
}

function hourlyTrigger(value: unknown): TimeBasedTrigger {
  if (!Array.isArray(value) || value.length !== 1) throw new Error('Expected one time trigger');
  const { type, frequency, startDate, timeOfDay, timezone } = record(value[0], [
    'type', 'frequency', 'startDate', 'timeOfDay', 'timezone',
  ]);
  if (type !== 'time' || frequency !== 'hourly' || timezone !== 'UTC' ||
      typeof timeOfDay !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay) ||
      typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      !Number.isFinite(Date.parse(startDate)) || new Date(startDate).toISOString().slice(0, 10) !== startDate) {
    throw new Error('Expected a valid hourly UTC trigger with YYYY-MM-DD and HH:mm');
  }
  return { type, frequency, startDate, timeOfDay, timezone };
}

export function previewManagedTasks(source: string) {
  if (Buffer.byteLength(source) > 65536) throw new Error('Managed task manifest too large');
  const document = parseDocument(source, { prettyErrors: false, uniqueKeys: true });
  if (document.errors.length || document.warnings.length) throw new Error('Invalid managed task YAML');
  const manifest = record(document.toJS({ maxAliasCount: 0 }), ['version', 'tasks']);
  if (manifest.version !== 1) throw new Error('Unsupported managed task version');
  const declarations = Object.entries(record(manifest.tasks));
  if (!declarations.length) throw new Error('Expected at least one managed task');
  return declarations.map(([key, declaration]) => {
    if (!Object.hasOwn(checks, key)) throw new Error('Unknown managed check');
    const check = key as CheckId;
    const { status, environment, trigger, requiresOwnerOptIn } = record(declaration, [
      'status', 'environment', 'trigger', 'requiresOwnerOptIn',
    ]);
    if (status !== 'draft' || environment !== 'staging' || requiresOwnerOptIn !== true) {
      throw new Error('Only Staging drafts requiring owner opt-in are supported');
    }
    const draft: Draft = { ...checks[check], status, trigger: [hourlyTrigger(trigger)] };
    return { check, environment, requiresOwnerOptIn, draft } as const;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = readFileSync(new URL('../../.aglit/tasks.yaml', import.meta.url), 'utf8');
  console.log(JSON.stringify(previewManagedTasks(source), null, 2));
}
