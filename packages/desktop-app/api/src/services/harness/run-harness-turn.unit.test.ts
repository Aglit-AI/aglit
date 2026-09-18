/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Harness, HarnessEvent } from './harness';
import { runHarnessTurn } from './run-harness-turn';

describe('Hermes process lifecycle', () => {
  it('allows provider exhaustion diagnostics followed by successful in-process fallback', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-fallback-lifecycle-'));
    const events: HarnessEvent[] = [];
    let launches = 0;
    const harness: Harness = {
      id: 'hermes',
      prepare: () => undefined,
      buildCommand: () => {
        launches++;
        return {
          command: process.execPath,
          cwd: home,
          env: {},
          args: [
            '-e',
            `
          process.stderr.write('HTTP 429 quota exhausted; trying fallback provider\\n');
          setTimeout(() => {
            console.log(JSON.stringify({type:'model_route',model:'fallback-model',provider:'fallback'}));
            console.log(JSON.stringify({type:'text',text:'Recovered'}));
          }, 30);
        `,
          ],
        };
      },
      parseLine: line => JSON.parse(line) as HarnessEvent,
      readPersistedNativeSessionId: () => null,
      persistNativeSessionId: () => undefined,
    };
    try {
      await runHarnessTurn(
        harness,
        {
          agentId: 'agent',
          sessionId: 'session',
          sessionPath: home,
          workingDirectory: home,
          prompt: 'test',
          env: {},
          mcpStandalonePath: 'unused',
        },
        event => events.push(event)
      );
      expect(launches).toBe(1);
      expect(events).toEqual([
        { type: 'started' },
        { type: 'model_route', model: 'fallback-model', provider: 'fallback' },
        { type: 'text', text: 'Recovered' },
        { type: 'done' },
      ]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
  it('exposes the resident process to stop controls before it can execute tools', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-stop-lifecycle-'));
    const events: HarnessEvent[] = [];
    let observedPid: number | undefined;
    const harness: Harness = {
      id: 'hermes',
      prepare: () => undefined,
      buildCommand: () => ({
        command: process.execPath,
        cwd: home,
        env: {},
        args: [
          '-e',
          `setTimeout(() => console.log(JSON.stringify({type:'tool',name:'must-not-run'})), 1000)`,
        ],
      }),
      parseLine: line => JSON.parse(line) as HarnessEvent,
      readPersistedNativeSessionId: () => null,
      persistNativeSessionId: () => undefined,
    };
    try {
      await runHarnessTurn(
        harness,
        {
          agentId: 'agent',
          sessionId: 'session',
          sessionPath: home,
          workingDirectory: home,
          prompt: 'test',
          env: {},
          mcpStandalonePath: 'unused',
        },
        event => events.push(event),
        child => {
          observedPid = child.pid;
          child.kill('SIGTERM');
        }
      );
      expect(observedPid).toBeGreaterThan(0);
      expect(events.some(event => event.type === 'tool')).toBe(false);
      expect(events.some(event => event.type === 'error')).toBe(true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
