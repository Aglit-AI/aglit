import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import type { ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import type { PendingUserMessageEntry } from '../chat/pending-user-message-service';
import { withWindowsHideSpawn } from '../../utils/subprocess';

export interface NativeUserMailbox {
  peekNativeUserEntries(sessionId: string): PendingUserMessageEntry[];
  acknowledgeNativeUserEntry(sessionId: string, key: string, message: string): void;
}
export interface CodexNativeInput {
  prompt: string;
  resumeSessionId?: string | null;
  imagePath?: string;
}
type RpcMessage = {
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message: string };
};

/** Codex's native conversation protocol owns user input, independently of tool execution. */
export class CodexNativeConversation {
  private nextId = 0;
  private pending = new Map<
    number,
    {
      resolve: (result: any) => void;
      reject: (error: Error) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  private threadId: string | null = null;
  private turnId: string | null = null;
  private sending = false;
  private submitted = new Map<string, string>();
  private finalMessage: string | null = null;
  private stopped = false;
  private poll: NodeJS.Timeout | null = null;

  constructor(
    private readonly options: {
      sessionId: string;
      input: CodexNativeInput;
      mailbox: NativeUserMailbox;
      write: (message: RpcMessage) => void;
      emit: (event: Record<string, unknown>) => void;
      finish: (failed: boolean) => void;
    }
  ) {}

  private request(method: string, params: unknown): Promise<any> {
    if (this.stopped) return Promise.reject(new Error('Native conversation closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex native request timed out: ' + method));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timeout });
      try {
        this.options.write({ id, method, params });
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async start(): Promise<void> {
    try {
      await this.request('initialize', {
        clientInfo: { name: 'aglit_native_conversation', version: '1' },
        capabilities: { experimentalApi: true },
      });
      this.options.write({ method: 'initialized', params: {} });
      const resumed = Boolean(this.options.input.resumeSessionId);
      const response = await this.request(
        resumed ? 'thread/resume' : 'thread/start',
        resumed ? { threadId: this.options.input.resumeSessionId } : { experimentalRawEvents: true }
      );
      this.threadId = response.thread.id;
      this.options.emit({ type: 'thread.started', thread_id: this.threadId });
      // Recover the crash window between native persistence and outbox acknowledgement.
      // Compare both identity and full content; matching a preview is never delivery.
      for (const turn of response.thread.turns ?? []) {
        for (const item of turn.items ?? []) this.confirmUserItem(item);
      }
      const input: any[] = [{ type: 'text', text: this.options.input.prompt, text_elements: [] }];
      if (this.options.input.imagePath) {
        input.push({ type: 'localImage', path: this.options.input.imagePath });
      }
      const started = await this.request('turn/start', { threadId: this.threadId, input });
      this.turnId = started.turn.id;
      this.poll = setInterval(() => void this.deliverFollowUps(), 100);
      this.poll.unref?.();
      await this.deliverFollowUps();
    } catch (error) {
      this.fail(error);
    }
  }

  private confirmUserItem(item: any): void {
    if (item?.type !== 'userMessage' || typeof item.clientId !== 'string') return;
    const entry = this.options.mailbox
      .peekNativeUserEntries(this.options.sessionId)
      .find(entry => entry.idempotencyKey === item.clientId);
    if (!entry) return;
    const parts = Array.isArray(item.content) ? item.content : [];
    // Aglit sent one text block. Extra or modified blocks fail closed.
    if (parts.length !== 1 || parts[0]?.type !== 'text' || parts[0].text !== entry.message) {
      throw new Error('Codex confirmed modified user input; leaving the original message pending');
    }
    this.options.mailbox.acknowledgeNativeUserEntry(
      this.options.sessionId,
      item.clientId,
      entry.message
    );
    this.submitted.delete(item.clientId);
  }

  async deliverFollowUps(): Promise<void> {
    if (this.stopped || !this.threadId || this.sending) return;
    this.sending = true;
    try {
      for (const entry of this.options.mailbox.peekNativeUserEntries(this.options.sessionId)) {
        const key = entry.idempotencyKey;
        if (!key) throw new Error('Native user input requires a durable message identity');
        if (this.submitted.has(key)) continue;
        this.submitted.set(key, entry.message);
        try {
          const activeTurnId = this.turnId;
          const response = await this.request(activeTurnId ? 'turn/steer' : 'turn/start', {
            threadId: this.threadId,
            ...(activeTurnId ? { expectedTurnId: activeTurnId } : {}),
            clientUserMessageId: key,
            input: [{ type: 'text', text: entry.message, text_elements: [] }],
          });
          // This response acknowledges enqueueing only. Do not remove the outbox record
          // until item/completed confirms the exact native user message.
          if (!activeTurnId) this.turnId = response.turn.id;
        } catch (error) {
          this.submitted.delete(key);
          // A completed-turn race is resolved with turn/start on the next pass.
          if (!this.turnId) continue;
          throw error;
        }
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.sending = false;
    }
  }

  receive(message: RpcMessage): void {
    if (this.stopped) return;
    try {
      if (typeof message.id === 'number' && this.pending.has(message.id)) {
        const request = this.pending.get(message.id)!;
        clearTimeout(request.timeout);
        this.pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
        return;
      }
      if (message.id !== undefined && message.method) {
        // Aglit's MCP server owns approvals and user questions. Unsupported native
        // requests cannot silently grant permission or invent user answers.
        this.options.write({
          id: message.id,
          error: {
            code: -32601,
            message: 'Unsupported native request: ' + message.method,
          },
        });
        return;
      }
      const params = message.params ?? {};
      if (message.method === 'turn/started') {
        this.turnId = params.turn.id;
        this.finalMessage = null;
        this.options.emit({ type: 'turn.started' });
      } else if (message.method === 'item/completed') {
        const item = params.item;
        this.confirmUserItem(item);
        if (item?.type === 'agentMessage') {
          if (item.phase === 'final_answer') this.finalMessage = item.text;
          else
            this.options.emit({
              type: 'item.completed',
              item: {
                id: item.id,
                type: 'agent_message',
                text: item.text,
              },
            });
        } else if (item?.type === 'mcpToolCall') {
          this.options.emit({
            type: 'item.completed',
            item: {
              ...item,
              type: 'mcp_tool_call',
            },
          });
        } else if (item?.type === 'commandExecution') {
          this.options.emit({
            type: 'item.completed',
            item: {
              ...item,
              type: 'command_execution',
              aggregated_output: item.aggregatedOutput,
              exit_code: item.exitCode,
            },
          });
        } else if (item?.type === 'reasoning') {
          this.options.emit({
            type: 'item.completed',
            item: {
              ...item,
              type: 'reasoning',
              text: (item.summary ?? []).join('\n'),
            },
          });
        }
      } else if (message.method === 'turn/completed') {
        this.turnId = null;
        if (params.turn.status === 'failed' || params.turn.status === 'interrupted') {
          this.fail(new Error(params.turn.error?.message ?? 'Codex native turn interrupted'));
          return;
        }
        if (this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length) {
          void this.deliverFollowUps();
          return;
        }
        if (this.finalMessage) {
          this.options.emit({
            type: 'item.completed',
            item: {
              type: 'agent_message',
              text: this.finalMessage,
              phase: 'final_answer',
            },
          });
          this.options.emit({
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'assistant',
              phase: 'final_answer',
              content: [{ type: 'output_text', text: this.finalMessage }],
            },
          });
        }
        this.options.emit({ type: 'turn.completed', usage: params.usage });
        this.stop();
        this.options.finish(false);
      } else if (message.method === 'error' && !params.willRetry) {
        this.fail(new Error(params.error?.message ?? 'Codex native error'));
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    if (this.stopped) return;
    this.options.emit({
      type: 'turn.failed',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    });
    this.stop();
    this.options.finish(true);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.poll) clearInterval(this.poll);
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('Native conversation closed before acknowledgement'));
    }
    this.pending.clear();
  }
}

export const spawnCodexNativeInvocation = (options: {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  sessionId: string;
  input: CodexNativeInput;
  mailbox: NativeUserMailbox;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
}): ProviderInvocationHandle => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const exits = new EventEmitter();
  const buffered: string[] = [];
  let failed = false;
  let closed: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await options.cleanupFn();
  };
  const emit = (event: Record<string, unknown>) => {
    const line = JSON.stringify(event) + '\n';
    if (stdout.listenerCount('data')) stdout.emit('data', line);
    else buffered.push(line);
  };
  stdout.on('newListener', event => {
    if (event === 'data' && buffered.length) {
      const lines = buffered.splice(0);
      setImmediate(() => lines.forEach(line => stdout.emit('data', line)));
    }
  });
  exits.on('newListener', event => {
    if (event === 'exit' && closed) {
      const value = closed;
      setImmediate(() => exits.emit('exit', value.code, value.signal));
    }
  });
  const child = spawn(
    options.command,
    options.args,
    withWindowsHideSpawn({
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
  );
  const terminate = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (process.platform !== 'win32' && child.pid) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    } else child.kill(signal);
  };
  const conversation = new CodexNativeConversation({
    sessionId: options.sessionId,
    input: options.input,
    mailbox: options.mailbox,
    write: message => {
      if (child.stdin.destroyed) throw new Error('Codex native stdin is closed');
      child.stdin.write(JSON.stringify(message) + '\n');
    },
    emit,
    finish: isFailed => {
      failed ||= isFailed;
      if (isFailed) terminate();
      else child.stdin.end();
    },
  });
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      try {
        conversation.receive(JSON.parse(line));
      } catch {
        emit({ type: 'turn.failed', error: { message: 'Invalid Codex native protocol event' } });
        failed = true;
        terminate();
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => stderr.emit('data', chunk));
  child.on('error', error => {
    conversation.stop();
    exits.emit('error', error);
  });
  child.on('close', (code, signal) => {
    conversation.stop();
    terminate();
    closed = { code: failed ? 1 : code, signal: failed ? null : signal };
    exits.emit('exit', closed.code, closed.signal);
    stdout.emit('close');
    stderr.emit('close');
    void cleanup();
  });
  child.once('spawn', () => void conversation.start());
  return {
    provider: 'codex',
    stdout,
    stderr,
    onExit: listener => exits.on('exit', listener),
    onError: listener => exits.on('error', listener),
    kill: async signal => {
      conversation.stop();
      terminate(signal);
      await options.terminateFn(signal);
    },
    cleanup,
    pid: child.pid,
    displayCommand: options.displayCommand,
    requiresContainer: false,
  };
};
