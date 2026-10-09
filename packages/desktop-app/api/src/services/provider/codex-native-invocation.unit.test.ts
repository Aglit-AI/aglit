/** @jest-environment node */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import 'reflect-metadata';

import { DurablePendingUserMessageStore } from '../chat/pending-user-message-service';
import { CodexAdapter } from './adapters/codex-adapter';
import { CodexNativeConversation } from './codex-native-invocation';
import { createCodexPendingMcpGuard } from './codex-pending-mcp-guard';
import {
  FOLLOW_UP_CONTINUATION_PROMPT,
  NATIVE_MAILBOX_CONTINUATION_PROMPT,
  NATIVE_MAILBOX_RECOVERY_PROMPT,
} from '../chat/native-mailbox-continuation';

const original =
  "Make sure the task rehaul also makes it easy to initalizeProject instead of intialize task btw. Ideally there's ana ction to also mark as subtask. Though just curious-- is it doing it on the p1_employee or p1_task tool...? Or both?";
const flush = async () => {
  for (let index = 0; index < 10; index++) await Promise.resolve();
};

describe('native user-message delivery', () => {
  let dir: string;
  const conversations: CodexNativeConversation[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-user-input-'));
  });
  afterEach(() => {
    conversations.splice(0).forEach(conversation => conversation.stop());
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const setup = (
    options: {
      history?: any[];
      resume?: string;
      developerInstructions?: string;
      message?: string;
      legacy?: boolean;
      imagePath?: string;
      prompt?: string;
    } = {}
  ) => {
    const store = new DurablePendingUserMessageStore(dir);
    const message = options.message ?? original;
    store.setNativeUserInput('mike', true);
    store.queue('mike', {
      message,
      idempotencyKey: options.legacy ? undefined : 'allen-1',
      queuedAt: 1,
    });
    const requests: any[] = [];
    const events: any[] = [];
    const finish = jest.fn();
    const conversation = new CodexNativeConversation({
      sessionId: 'mike',
      input: {
        prompt:
          options.prompt ?? (options.resume ? FOLLOW_UP_CONTINUATION_PROMPT : 'Continue task'),
        resumeSessionId: options.resume,
        developerInstructions: options.developerInstructions,
        imagePath: options.imagePath,
      },
      mailbox: store,
      history: {
        capture: () => ({
          threadId: 'thread-1',
          rolloutPath: '/synthetic/thread-1.jsonl',
          cursor: '0',
          fileIdentity: { dev: 1, ino: 1 },
        }),
        read: async () => ({ data: [], nextCursor: null }),
      },
      emit: event => events.push(event),
      finish,
      write: request => {
        requests.push(request);
        if (!request.method || !request.id) return;
        let result: any = {};
        if (request.method === 'thread/items/list') {
          result = { data: [], nextCursor: null };
        } else if (request.method.startsWith('thread/')) {
          result = {
            thread: {
              id: 'thread-1',
              path: '/synthetic/thread-1.jsonl',
              turns: options.history ?? [],
            },
          };
        } else if (request.method === 'turn/start') result = { turn: { id: 'turn-1' } };
        else if (request.method === 'turn/steer') result = { turnId: 'turn-1' };
        queueMicrotask(() => conversation.receive({ id: request.id, result }));
      },
    });
    conversations.push(conversation);
    return { store, conversation, requests, events, finish, message };
  };

  it('publishes sanitized retry progress without finishing and still accepts a later response', async () => {
    const { conversation, events, finish } = setup();
    await conversation.start();
    conversation.receive({
      method: 'error',
      params: {
        willRetry: true,
        error: {
          message:
            'stream disconnected before completion: Internal server error private-request-secret',
        },
      },
    });
    conversation.receive({
      method: 'error',
      params: { willRetry: true, error: { message: 'retry again' } },
    });
    const progress = events.filter(event => event.type === 'item.completed');
    expect(progress).toHaveLength(2);
    expect(progress[0].item.type).toBe('agent_message');
    expect(progress[0].item.phase).toBeUndefined();
    expect(progress[0].item.text).toContain('Internal server error');
    expect(progress[1].item.id).not.toBe(progress[0].item.id);
    expect(JSON.stringify(events)).not.toContain('private-request-secret');
    expect(finish).not.toHaveBeenCalled();
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          id: 'reply',
          type: 'agentMessage',
          text: 'Work resumed',
          phase: 'commentary',
        },
      },
    });
    expect(events.some(event => event.item?.text === 'Work resumed')).toBe(true);
    conversation.receive({
      method: 'error',
      params: {
        willRetry: false,
        error: { message: 'stream retries exhausted' },
      },
    });
    expect(finish).toHaveBeenCalledWith(true);
    expect(events.some(event => event.type === 'turn.failed')).toBe(true);
    expect(events.some(event => event.type === 'turn.completed')).toBe(false);
  });

  it.each([undefined, '', '  Role: Agle\nTask: preserve canonical task and history\n'])(
    'passes complete regenerated developer instructions to the existing thread (%s)',
    async role => {
      const env = {
        AGLIT_PROXY_DUMMY_TOKEN: 'test-proxy-token',
        AGLIT_MODEL: 'glm-5.3-flash-cloudflare',
      };
      const complete = role ?? '';
      const config = new CodexAdapter().buildConfig({
        agentId: 'agle',
        sessionId: 'canonical-task',
        commandPath: __filename,
        projectPath: dir,
        developerInstructions: role,
        env,
      });
      expect(complete).toBe(JSON.parse(config.match(/^developer_instructions = (.+)$/m)![1]));
      const { conversation, requests } = setup({
        resume: 'existing-thread',
        developerInstructions: complete,
      });
      await conversation.start();
      expect(requests.filter(request => request.method === 'thread/resume')).toHaveLength(1);
      expect(requests.find(request => request.method === 'thread/resume').params).toEqual({
        threadId: 'existing-thread',
        excludeTurns: true,
        developerInstructions: complete,
      });
      expect(requests.some(request => request.method === 'thread/start')).toBe(false);
    }
  );

  it('omits a missing instruction override instead of replacing persisted instructions', async () => {
    const { conversation, requests } = setup({ resume: 'existing-thread' });
    await conversation.start();
    expect(requests.find(request => request.method === 'thread/resume').params).toEqual({
      threadId: 'existing-thread',
      excludeTurns: true,
    });
    expect(requests.some(request => request.method === 'thread/start')).toBe(false);
  });

  it.each([
    FOLLOW_UP_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_RECOVERY_PROMPT,
  ])(
    'starts a resumed inference with the oldest actual request, then steers later requests in FIFO order (%s)',
    async prompt => {
      const { conversation, requests, store } = setup({ resume: 'thread-1', prompt });
      store.queue('mike', { message: 'Second request', idempotencyKey: 'allen-2', queuedAt: 2 });
      await conversation.start();
      const turns = requests.filter(request => request.method.startsWith('turn/'));
      expect(turns.map(request => request.method)).toEqual(['turn/start', 'turn/steer']);
      expect(turns.map(request => request.params.clientUserMessageId)).toEqual([
        'allen-1',
        'allen-2',
      ]);
      expect(turns.map(request => request.params.input)).toEqual([
        [{ type: 'text', text: original, text_elements: [] }],
        [{ type: 'text', text: 'Second request', text_elements: [] }],
      ]);
      expect(turns[1].params.expectedTurnId).toBe('turn-1');
      // Polling/retry cannot resubmit or acknowledge without exact persistence.
      await conversation.deliverFollowUps();
      expect(requests.filter(request => request.method.startsWith('turn/'))).toHaveLength(2);
      expect(store.peekNativeUserEntries('mike')).toHaveLength(2);
      conversation.receive({
        method: 'item/completed',
        params: {
          item: { type: 'userMessage', clientId: 'allen-1', content: turns[0].params.input },
        },
      });
      expect(store.peekNativeUserEntries('mike').map(entry => entry.idempotencyKey)).toEqual([
        'allen-2',
      ]);
    }
  );

  it('preserves explicit resumed image input before delivering queued text', async () => {
    const { conversation, requests } = setup({
      resume: 'thread-1',
      imagePath: '/tmp/image.png',
      prompt: 'Continue task',
    });
    await conversation.start();
    const turns = requests.filter(request => request.method.startsWith('turn/'));
    expect(turns[0].params.input).toEqual([
      { type: 'text', text: 'Continue task', text_elements: [] },
      { type: 'localImage', path: '/tmp/image.png' },
    ]);
    expect(turns[1].params.clientUserMessageId).toBe('allen-1');
  });

  it('preserves a real resumed request before steering queued follow-ups', async () => {
    const { conversation, requests } = setup({ resume: 'thread-1', prompt: 'Review the code' });
    await conversation.start();
    const turns = requests.filter(request => request.method.startsWith('turn/'));
    expect(turns.map(request => request.method)).toEqual(['turn/start', 'turn/steer']);
    expect(turns[0].params.input).toEqual([
      { type: 'text', text: 'Review the code', text_elements: [] },
    ]);
    expect(turns[0].params.clientUserMessageId).toBeUndefined();
    expect(turns[1].params.clientUserMessageId).toBe('allen-1');
  });

  it('keeps new thread creation on its generated-config path', async () => {
    const { conversation, requests } = setup({
      developerInstructions: 'Complete generated text',
    });
    await conversation.start();
    expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1);
    expect(requests.find(request => request.method === 'thread/start').params).toEqual({
      experimentalRawEvents: true,
    });
    expect(requests.some(request => request.method === 'thread/resume')).toBe(false);
  });

  it.each(['none', 'preToolUse', 'stop', 'missingStop'])(
    'verifies both exact runtime guards before inference (modified=%s)',
    async modified => {
      const manifestPath = path.join(dir, 'hooks.json');
      fs.writeFileSync(manifestPath, '{}');
      const guard = {
        manifestPath,
        command: 'runtime-owned-command',
        matcher: '^Bash$',
        stopGuard: createCodexPendingMcpGuard(dir, process.execPath),
      };
      const hook = {
        sourcePath: fs.realpathSync(manifestPath),
        key: 'guard-key',
        eventName: 'preToolUse',
        handlerType: 'command',
        command: guard.command,
        matcher: guard.matcher,
        enabled: true,
        async: false,
        timeoutSec: 5,
        currentHash: 'sha256:' + 'a'.repeat(64),
        trustStatus: 'untrusted',
      };
      const requests: any[] = [];
      const stopHook = {
        ...hook,
        key: 'stop-key',
        eventName: 'stop',
        command: guard.stopGuard.command,
        matcher: null,
      };
      const hooks = [hook, stopHook];
      const finish = jest.fn();
      const conversation = new CodexNativeConversation({
        sessionId: 'mike',
        cwd: dir,
        guard,
        input: { prompt: original },
        mailbox: {
          peekNativeUserEntries: () => [],
          acknowledgeNativeUserEntry: jest.fn(),
        },
        emit: jest.fn(),
        finish,
        write: request => {
          requests.push(request);
          if (!request.id) return;
          let result: any = {};
          if (request.method === 'hooks/list') {
            result = {
              data: [
                {
                  hooks:
                    modified === 'missingStop'
                      ? [hook]
                      : hooks.map(entry =>
                          entry.eventName === modified ? { ...entry, command: 'modified' } : entry
                        ),
                  errors: [],
                },
              ],
            };
          } else if (request.method === 'config/value/write') {
            const trusted = hooks.find(
              entry =>
                request.params.keyPath ===
                'hooks.state.' + JSON.stringify(entry.key) + '.trusted_hash'
            )!;
            trusted.trustStatus = 'trusted';
            result = { status: 'ok' };
          } else if (request.method === 'thread/start') result = { thread: { id: 'thread-1' } };
          else if (request.method === 'turn/start') result = { turn: { id: 'turn-1' } };
          queueMicrotask(() => conversation.receive({ id: request.id, result }));
        },
      });
      conversations.push(conversation);
      await conversation.start();
      if (modified !== 'none') {
        expect(finish).toHaveBeenCalledWith(true);
        expect(requests.some(request => request.method === 'thread/start')).toBe(false);
        expect(requests.some(request => request.method === 'config/value/write')).toBe(false);
      } else {
        expect(requests.find(request => request.method === 'config/value/write').params).toEqual({
          keyPath: 'hooks.state."guard-key".trusted_hash',
          value: hook.currentHash,
          mergeStrategy: 'replace',
          filePath: path.join(dir, 'config.toml'),
        });
        expect(requests.some(request => request.method === 'turn/start')).toBe(true);
        expect(requests.filter(request => request.method === 'config/value/write')).toHaveLength(2);
      }
    }
  );

  it('blocks stop until every native MCP invocation completes and fails closed on unknown state', () => {
    const stopGuard = createCodexPendingMcpGuard(dir, process.execPath);
    const readDecision = () => {
      const result = spawnSync(
        process.execPath,
        [path.join(dir, 'pending-native-mcp-stop.cjs'), stopGuard.statePath],
        { encoding: 'utf8' }
      );
      expect(result.status).toBe(0);
      return result.stdout ? JSON.parse(result.stdout).decision : 'allow';
    };
    expect(readDecision()).toBe('block');
    const conversation = new CodexNativeConversation({
      sessionId: 'fixture',
      input: { prompt: 'fixture' },
      guard: {
        manifestPath: path.join(dir, 'hooks.json'),
        command: 'fixture',
        matcher: '.*',
        stopGuard,
      },
      mailbox: {
        peekNativeUserEntries: () => [],
        acknowledgeNativeUserEntry: jest.fn(),
      },
      write: jest.fn(),
      emit: jest.fn(),
      finish: jest.fn(),
    });
    conversations.push(conversation);
    for (const id of ['first', 'second'])
      conversation.receive({
        method: 'item/started',
        params: { item: { type: 'mcpToolCall', id } },
      });
    expect(readDecision()).toBe('block');
    conversation.receive({
      method: 'item/completed',
      params: { item: { type: 'mcpToolCall', id: 'first' } },
    });
    expect(readDecision()).toBe('block');
    conversation.receive({
      method: 'item/completed',
      params: { item: { type: 'mcpToolCall', id: 'unrelated' } },
    });
    expect(readDecision()).toBe('block');
    conversation.receive({
      method: 'item/completed',
      params: { item: { type: 'mcpToolCall', id: 'second' } },
    });
    expect(readDecision()).toBe('allow');
    fs.writeFileSync(stopGuard.statePath, 'malformed');
    expect(readDecision()).toBe('block');
  });

  it('preserves the incident message outside tool output and acknowledges only the exact native item', async () => {
    const { store, conversation, requests } = setup();
    await conversation.start();
    const steer = requests.find(request => request.method === 'turn/steer');
    expect(steer.params.input).toEqual([{ type: 'text', text: original, text_elements: [] }]);
    expect(steer.params.clientUserMessageId).toBe('allen-1');
    // The same agent slicing tool output to 450 chars cannot remove native input.
    expect(store.consumeAll('mike')).toEqual([]);
    expect(store.peekNativeUserEntries('mike')).toHaveLength(1);
    conversation.receive({
      method: 'item/started',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original, text_elements: [] }],
        },
      },
    });
    expect(store.hasPending('mike')).toBe(true);
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original, text_elements: [] }],
        },
      },
    });
    expect(store.hasPending('mike')).toBe(false);
  });

  it('delivers a legacy follow-up without failing and acknowledges the recovered identity', async () => {
    const { store, conversation, requests, finish } = setup({ legacy: true });
    await conversation.start();
    expect(finish).not.toHaveBeenCalled();
    const steer = requests.find(request => request.method === 'turn/steer');
    expect(steer.params.clientUserMessageId).toEqual(expect.any(String));
    expect(store.hasPending('mike')).toBe(true);
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          type: 'userMessage',
          clientId: steer.params.clientUserMessageId,
          content: [{ type: 'text', text: original, text_elements: [] }],
        },
      },
    });
    expect(store.hasPending('mike')).toBe(false);
  });

  it('fails closed on a clipped native confirmation and retains the full original for recovery', async () => {
    const { store, conversation, finish, events } = setup();
    await conversation.start();
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original.slice(0, 84), text_elements: [] }],
        },
      },
    });
    expect(store.peekNativeUserEntries('mike')[0].message).toBe(original);
    expect(finish).toHaveBeenCalledWith(true);
    expect(events.some(event => event.type === 'turn.failed')).toBe(true);
  });

  it('preserves Unicode, whitespace, NUL and a message larger than existing recovery and tool budgets', async () => {
    const message = ' \n' + '全文🙂\u0000'.repeat(120_000) + '\nEND OF USER MESSAGE  ';
    const { conversation, requests, store } = setup({ message });
    await conversation.start();
    const input = requests.find(request => request.method === 'turn/steer').params.input[0].text;
    expect(input).toBe(message);
    expect(store.peekNativeUserEntries('mike')[0].message).toBe(message);
  });

  it('recovers acceptance before an API restart without resending the user message', async () => {
    const { conversation, requests, store } = setup({
      resume: 'thread-1',
      history: [
        {
          items: [
            {
              type: 'userMessage',
              clientId: 'allen-1',
              content: [{ type: 'text', text: original, text_elements: [] }],
            },
          ],
        },
      ],
    });
    await conversation.start();
    expect(requests.some(request => request.method === 'thread/resume')).toBe(true);
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
    expect(store.hasPending('mike')).toBe(false);
    expect(
      requests.filter(request => request.method === 'turn/start').map(request => request.params)
    ).toEqual([
      {
        threadId: 'thread-1',
        input: [{ type: 'text', text: FOLLOW_UP_CONTINUATION_PROMPT, text_elements: [] }],
      },
    ]);
  });

  it('preserves native file activity and usage events for the existing UI adapter', async () => {
    const { conversation, events } = setup();
    await conversation.start();
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          id: 'image-1',
          type: 'imageView',
          path: '/tmp/proof.png',
        },
      },
    });
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          id: 'edit-1',
          type: 'fileChange',
          changes: [
            {
              path: '/tmp/source.ts',
              kind: { type: 'update', move_path: null },
              diff: 'diff',
            },
          ],
        },
      },
    });
    expect(events).toContainEqual({
      type: 'item.completed',
      item: {
        id: 'image-1',
        type: 'mcp_tool_execution',
        tool_name: 'view_image',
        arguments: { path: '/tmp/proof.png' },
      },
    });
    expect(events).toContainEqual({
      type: 'item.completed',
      item: {
        id: 'edit-1',
        type: 'file_change',
        changes: [{ path: '/tmp/source.ts', kind: 'update', diff: 'diff' }],
      },
    });
  });

  it('keeps employee coordination on the tool channel and human messages ordered in the native outbox', async () => {
    const { store, conversation, requests } = setup();
    store.queue('mike', {
      message: 'Employee update',
      source: 'agent_coordination',
      queuedAt: 2,
    });
    store.queue('mike', {
      message: 'Second human message',
      idempotencyKey: 'allen-2',
      queuedAt: 3,
    });
    expect(store.consumeAll('mike').map(entry => entry.message)).toEqual(['Employee update']);
    await conversation.start();
    expect(
      requests
        .filter(request => request.method === 'turn/steer')
        .map(request => request.params.input[0].text)
    ).toEqual([original, 'Second human message']);
    expect(store.peekNativeUserEntries('mike')).toHaveLength(2);
    await flush();
  });
});
