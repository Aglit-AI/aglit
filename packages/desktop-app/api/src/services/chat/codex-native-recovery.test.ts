/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

describe('Codex native stale invocation recovery', () => {
  let tempHome: string;
  let recordPath: string | null = null;

  beforeEach(() => {
    jest.resetModules();
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-recovery-'));
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = path.join(
      tempHome,
      'active-provider-invocations'
    );
    process.env.AGLIT_USER_DATA_PATH = tempHome;
    process.env.SERVER_HOST = '127.0.0.1';
    process.env.SERVER_PORT = '49999';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    delete process.env.AGLIT_USER_DATA_PATH;
    delete process.env.SERVER_HOST;
    delete process.env.SERVER_PORT;
    if (recordPath) {
      fs.rmSync(recordPath, { force: true });
      recordPath = null;
    }
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it('restarts stale Codex records through the normal chat stream with native resume', async () => {
    const sessionPath = path.join(tempHome, 'agents', 'root-agent', 'sessions', 'session-1');
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-native-recovery-${Date.now()}`;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId: 'session-1',
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: '11111111-2222-3333-4444-555555555555',
        ownerProcessPid: 999_999_999,
        status: 'active',
      }),
      'utf8'
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/root-agent/stream');

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-1');
    expect(body.query).toBe('continue');
    expect(body.provider).toBe('codex');
    expect(body.codexResumeSessionId).toBe('11111111-2222-3333-4444-555555555555');
    expect(body.isRecoverySession).toBe(true);
  });

  it('recovers recent inactive root sessions with unresolved todos and a Codex log thread id', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-orphan');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted work',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}\n',
      'utf8'
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/root-agent/stream');

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-orphan');
    expect(body.provider).toBe('codex');
    expect(body.model).toBe('smart-auto');
    expect(body.codexResumeSessionId).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(body.isRecoverySession).toBe(true);
  });

  it('recovers recent inactive agent-scoped sessions using the agent folder name', async () => {
    const sessionPath = path.join(
      tempHome,
      'agents',
      'folder-agent',
      'sessions',
      'session-agent-scoped'
    );
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted agent-scoped work',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"bbbbbbbb-cccc-dddd-eeee-ffffffffffff"}\n',
      'utf8'
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/folder-agent/stream');

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-agent-scoped');
    expect(body.provider).toBe('codex');
    expect(body.model).toBe('smart-auto');
    expect(body.codexResumeSessionId).toBe('bbbbbbbb-cccc-dddd-eeee-ffffffffffff');
    expect(body.isRecoverySession).toBe(true);
  });
});
