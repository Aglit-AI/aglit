/// <reference types="jest" />

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resolveHarnessId, resolveInvocationHarnessId } from './harness';
import { resolveHermesModelPolicy, resolveHermesSelectedModel } from './hermes/policies';
import { HermesHarness } from './hermes/hermes-harness';

describe('HermesHarness', () => {
  it('preserves gateway model selections across native CLI compatibility and auto routing', () => {
    expect(resolveHermesSelectedModel('gpt-5.6-sol', 'glm-5.3-flash-cloudflare')).toBe(
      'glm-5.3-flash-cloudflare'
    );
    expect(resolveHermesSelectedModel('gpt-5.6-sol', 'new-provider/model')).toBe(
      'new-provider/model'
    );
    expect(resolveHermesSelectedModel('gpt-5.6-sol', 'auto', 'grok-test')).toBe('grok-test');
    expect(resolveHermesSelectedModel('glm-experiment', 'smart-auto', null)).toBe('glm-experiment');
  });
  it('resolves harness from agent/session config, not providerSettings or chatProvider', () => {
    expect(resolveHarnessId({ chatProvider: 'hermes' })).toBeNull();
    expect(resolveHarnessId({ providerSettings: { harness: 'hermes' } })).toBeNull();
    expect(resolveHarnessId({ harness: 'hermes' })).toBe('hermes');
  });

  it('reports the model/provider used after an in-process route change', () => {
    const harness = new HermesHarness();
    expect(
      harness.parseLine(
        JSON.stringify({ type: 'model_route', model: 'gpt-5.6-sol', provider: 'aglit-route-0' })
      )
    ).toEqual({ type: 'model_route', model: 'gpt-5.6-sol', provider: 'aglit-route-0' });
    expect(
      harness.parseLine(
        JSON.stringify({ type: 'model_route', model: 'glm-test', provider: 'aglit-route-1' })
      )
    ).toEqual({ type: 'model_route', model: 'glm-test', provider: 'aglit-route-1' });
  });

  it('parses Hermes stream-json session and text events', () => {
    const harness = new HermesHarness();
    expect(
      harness.parseLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'abc123' }))
    ).toEqual({ type: 'session', nativeSessionId: 'abc123' });
    expect(harness.parseLine(JSON.stringify({ type: 'text', text: 'hello' }))).toEqual({
      type: 'text',
      text: 'hello',
    });
  });

  it('keeps reasoning separate from the final answer', () => {
    expect(
      new HermesHarness().parseLine(
        JSON.stringify({ type: 'reasoning', text: 'Checking tool access.' })
      )
    ).toEqual({ type: 'reasoning', text: 'Checking tool access.' });
  });

  it('reports a failed result even when it contains a native session id', () => {
    expect(
      new HermesHarness().parseLine(
        JSON.stringify({
          type: 'result',
          session_id: 'native-1',
          exit_code: 1,
          error: 'MCP connection closed',
        })
      )
    ).toEqual({ type: 'error', message: 'MCP connection closed' });
  });

  it('uses workspace role and experiment policies, preserving explicit task overrides', () => {
    const config = {
      id: 'hermes' as const,
      defaults: { model: 'gpt-5.6-sol' },
      roleDefaults: { manager: { model: 'manager-model' } },
      agentOverrides: { miki: { model: 'glm-flash' } },
    };
    expect(resolveHermesModelPolicy(config, 'agle', 'ic').model).toBe('gpt-5.6-sol');
    expect(resolveHermesModelPolicy(config, 'mike', 'manager').model).toBe('manager-model');
    expect(resolveHermesModelPolicy(config, 'miki', 'ic').model).toBe('glm-flash');
    expect(
      resolveHermesModelPolicy(config, 'miki', 'ic', undefined, {
        model: 'explicit',
        reasoningEffort: 'medium',
      })
    ).toMatchObject({ model: 'explicit', reasoningEffort: 'medium' });
    expect(resolveHermesModelPolicy(undefined, 'mike', 'manager')).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'low',
    });
  });

  it('preserves MCP invocation guidance while restricting internal role handoff', () => {
    const harness = new HermesHarness();
    for (const role of ['manager', 'executor', 'auditor', 'final_response', 'handoff']) {
      const command = harness.buildCommand({
        agentId: 'root-agent',
        sessionId: 'role-test',
        sessionPath: '/tmp/role-test',
        workingDirectory: '/tmp/role-test',
        prompt: '',
        instructions: 'Preserve user task.',
        env: { AGLIT_LONG_HORIZON_ROLE: role },
        mcpStandalonePath: '/tmp/mcp.js',
      });
      const prompt = command.env.HERMES_EPHEMERAL_SYSTEM_PROMPT;
      expect(prompt).toContain('Preserve user task.');
      expect(prompt).toContain('tool_describe using its exact catalog name');
      expect(prompt).toContain('never pass a short capability name to tool_call');
      expect(prompt).toContain('x_aglit_ai_tool_reason');
      if (role === 'handoff') expect(prompt).toContain('Finish the request with p1_system');
      else {
        expect(prompt).not.toContain('Finish the request with p1_system');
        expect(prompt).toContain('do not call respond_to_user or request_clarification');
      }
    }
  });

  it('resumes the native session with the query required by stream-json', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-harness-'));
    const harness = new HermesHarness();
    harness.persistNativeSessionId(sessionPath, 'native-1');
    expect(harness.readPersistedNativeSessionId(sessionPath)).toBe('native-1');
    const args = harness.buildArgs({
      agentId: 'aglit-agle-agent',
      sessionId: 'sess-1',
      sessionPath,
      workingDirectory: sessionPath,
      prompt: '',
      env: {
        AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
        AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
      },
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      resumeNativeSessionId: 'native-1',
    });
    expect(args).toEqual(expect.arrayContaining(['--resume', 'native-1', '--oneshot']));
    expect(args).toEqual(expect.arrayContaining(['--reasoning', 'low']));
    expect(args).toContain('-q');
    expect(args).not.toContain('--continue');
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });
});

describe('explicit invocation harness selection', () => {
  it('uses legacy Codex only when explicitly selected and preserves Hermes defaults', () => {
    expect(resolveInvocationHarnessId('codex', 'hermes')).toBeNull();
    expect(resolveInvocationHarnessId(undefined, 'codex', { harness: 'hermes' })).toBeNull();
    expect(resolveInvocationHarnessId(undefined, undefined, { harness: 'codex' })).toBeNull();
    expect(resolveInvocationHarnessId('hermes', 'codex')).toBe('hermes');
    expect(resolveInvocationHarnessId('long-horizon-codex', 'codex')).toBe('long-horizon-codex');
    expect(resolveInvocationHarnessId(undefined, { harness: 'long-horizon-codex' })).toBe(
      'long-horizon-codex'
    );
    expect(resolveInvocationHarnessId(undefined, 'hermes')).toBe('hermes');
    expect(resolveInvocationHarnessId('hermes')).toBe('hermes');
    expect(resolveInvocationHarnessId(undefined, 'long-horizon-hermes')).toBe(
      'long-horizon-hermes'
    );
  });
});
