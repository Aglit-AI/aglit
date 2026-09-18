import { spawn, type ChildProcess } from 'child_process';
import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';

import { runPersistentHermesTurn } from './hermes/persistent-acp';
import { DEFAULT_HERMES_MODEL } from './hermes/policies';
import type { Harness, HarnessEvent, HarnessProcess, HarnessTurnInput } from './harness';
import { HermesHarness } from './hermes/hermes-harness';
import { LongHorizonHermesHarness } from './long-horizon-hermes/long-horizon-hermes-harness';
import { LongHorizonCodexHarness } from './long-horizon-hermes/long-horizon-codex-harness';

const harnesses: Record<string, Harness> = {
  hermes: new HermesHarness(),
  'long-horizon-hermes': new LongHorizonHermesHarness(),
  'long-horizon-codex': new LongHorizonCodexHarness(),
};

export const getHarness = (id: string): Harness => {
  const harness = harnesses[id];
  if (!harness) {
    throw new Error(`Unknown harness: ${id}`);
  }
  return harness;
};

const runOneHarnessAttempt = async (
  harness: Harness,
  input: HarnessTurnInput,
  onEvent: (event: HarnessEvent) => void,
  onSpawn?: (child: HarnessProcess) => void
): Promise<{ ok: boolean; error?: string }> => {
  if (harness instanceof HermesHarness && input.env.AGLIT_HERMES_PERSISTENT !== '0') {
    return runPersistentHermesTurn(harness, input, onEvent, onSpawn);
  }
  harness.prepare(input);
  const resumeNativeSessionId =
    input.resumeNativeSessionId?.trim() || harness.readPersistedNativeSessionId(input.sessionPath);
  const command = harness.buildCommand({
    ...input,
    resumeNativeSessionId,
  });
  return await new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    onSpawn?.(child);
    let settled = false;
    let lastError: string | undefined;
    let streamedText = false;
    const finish = (result: { ok: boolean; error?: string }, error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        reject(error);
        return;
      }
      resolve(result);
    };
    const handleLine = (line: string): void => {
      const event = harness.parseLine(line);
      if (!event) {
        return;
      }
      if (event.type === 'text') {
        // Hermes repeats the complete final response in its result envelope.
        const isResult = /"type"\s*:\s*"result"/.test(line);
        if (isResult && streamedText) return;
        if (!isResult) streamedText = true;
      }
      if (event.type === 'session') {
        harness.persistNativeSessionId(input.sessionPath, event.nativeSessionId);
      }
      if (event.type === 'error') {
        lastError = event.message;
      }
      onEvent(event);
    };
    if (child.stdout) {
      readline.createInterface({ input: child.stdout }).on('line', handleLine);
    }
    let stderr = '';
    let timingBuffer = '';
    child.stderr?.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      if (input.env.AGLIT_HERMES_STARTUP_TRACE === '1') {
        timingBuffer += text;
        const lines = timingBuffer.split('\n');
        timingBuffer = lines.pop() || '';
        for (const line of lines) {
          try {
            const timing = JSON.parse(line);
            if (typeof timing.aglit_hermes_timing !== 'string') continue;
            fs.appendFileSync(
              path.join(input.sessionPath, '.hermes-home', 'startup-timing.jsonl'),
              JSON.stringify({ ...timing, timestamp: new Date().toISOString() }) + '\n',
              { mode: 0o600 }
            );
          } catch {
            /* Diagnostics cannot interrupt an agent turn. */
          }
        }
      }
    });
    child.on('error', error => finish({ ok: false, error: error.message }, error));
    child.on('exit', (code, signal) => {
      if (lastError) {
        finish({ ok: false, error: lastError });
        return;
      }
      if (code !== 0) {
        const message =
          stderr.trim() || `${harness.id} exited with code ${code}${signal ? ` (${signal})` : ''}`;
        onEvent({ type: 'error', message });
        finish({ ok: false, error: message });
        return;
      }
      onEvent({ type: 'done' });
      finish({ ok: true });
    });
  });
};

export const runHarnessTurn = async (
  harness: Harness,
  input: HarnessTurnInput,
  onEvent: (event: HarnessEvent) => void,
  onSpawn?: (child: HarnessProcess) => void
): Promise<void> => {
  // Hermes owns retries and per-turn model fallback. Diagnostic stderr must not
  // terminate a process while it is recovering an exhausted provider.
  onEvent({ type: 'started' });
  const attempt = await runOneHarnessAttempt(
    harness,
    { ...input, model: input.model || DEFAULT_HERMES_MODEL },
    event => {
      if (event.type !== 'started' && event.type !== 'done' && event.type !== 'error')
        onEvent(event);
    },
    onSpawn
  );
  if (!attempt.ok) onEvent({ type: 'error', message: attempt.error || `${harness.id} failed` });
  onEvent({ type: 'done' });
};
