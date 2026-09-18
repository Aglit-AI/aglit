import type { ChildProcess } from 'child_process';
import { isGlmModel } from '../provider/adapters/glm-codex-policy';
export const HARNESS_IDS = ['hermes', 'long-horizon-hermes', 'long-horizon-codex'] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];
export const DEFAULT_HARNESS_ID: HarnessId = 'hermes';

export const isHarnessId = (value: unknown): value is HarnessId =>
  typeof value === 'string' && (HARNESS_IDS as readonly string[]).includes(value);

export const resolveHarnessId = (...candidates: unknown[]): HarnessId | null => {
  for (const candidate of candidates) {
    if (isHarnessId(candidate)) {
      return candidate;
    }
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    const record = candidate as { harness?: unknown };
    if (isHarnessId(record.harness)) {
      return record.harness;
    }
  }
  return null;
};

/** Explicit Codex selection invokes the retained provider adapter; omission keeps Hermes. */
export const resolveInvocationHarnessId = (
  requested: unknown,
  ...defaults: unknown[]
): HarnessId | null => {
  for (const candidate of [requested, ...defaults]) {
    const selection =
      candidate && typeof candidate === 'object'
        ? (candidate as { harness?: unknown }).harness
        : candidate;
    if (selection === 'codex') return null;
    if (isHarnessId(selection)) return selection;
  }
  return DEFAULT_HARNESS_ID;
};

export const resolveModelInvocationHarnessId = (
  model: unknown,
  requested: unknown,
  ...defaults: unknown[]
): HarnessId | null =>
  isGlmModel(model) ? null : resolveInvocationHarnessId(requested, ...defaults);

export type HarnessEvent =
  | { type: 'started' }
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'model_route'; model: string; provider: string }
  | { type: 'tool'; name?: string; input?: unknown; id?: string }
  | { type: 'tool_result'; isError: boolean }
  | { type: 'session'; nativeSessionId: string }
  | { type: 'error'; message: string }
  | { type: 'done' };

export type HarnessProcess = Pick<ChildProcess, 'pid' | 'kill'>;

export type HarnessTurnInput = {
  turnId?: string;
  agentId: string;
  sessionId: string;
  sessionPath: string;
  workingDirectory: string;
  prompt: string;
  instructions?: string;
  model?: string | null;
  env: Record<string, string>;
  mcpStandalonePath: string;
  resumeNativeSessionId?: string | null;
  imagePath?: string | null;
  imageMimeType?: string | null;
};

export type HarnessCommand = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
};

export interface Harness {
  readonly id: HarnessId;
  prepare(input: HarnessTurnInput): void;
  buildCommand(input: HarnessTurnInput): HarnessCommand;
  parseLine(line: string): HarnessEvent | null;
  readPersistedNativeSessionId(sessionPath: string): string | null;
  persistNativeSessionId(sessionPath: string, nativeSessionId: string): void;
}
