import { spawn, type ChildProcess } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import type { Harness, HarnessEvent, HarnessProcess, HarnessTurnInput } from '../harness';
import { HERMES_ACP_BOOTSTRAP } from './acp-bootstrap';

const IDLE_MS = 5 * 60_000;
const MAX_IDLE_PROCESSES = 4;
const sessions = new Map<string, PersistentSession>();

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};
class PersistentSession {
  readonly child: ChildProcess;
  readonly ready: Promise<void>;
  private nativeId = '';
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private emit?: (event: HarnessEvent) => void;
  private stderr = '';
  private disposed = false;
  private idleTimer?: NodeJS.Timeout;
  private cancelTimer?: NodeJS.Timeout;
  private lastRoute = '';
  private promptActive = false;
  busy = false;
  lastUsed = Date.now();

  constructor(
    readonly key: string,
    readonly signature: string,
    harness: Harness,
    input: HarnessTurnInput
  ) {
    const command = harness.buildCommand(input);
    this.child = spawn(command.command, ['-c', HERMES_ACP_BOOTSTRAP], {
      cwd: command.cwd,
      env: { ...process.env, ...command.env, AGLIT_SESSION_PATH: input.sessionPath },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    readline.createInterface({ input: this.child.stdout! }).on('line', line => this.receive(line));
    this.child.stderr!.on('data', chunk => {
      this.stderr = (this.stderr + chunk.toString()).slice(-8000);
    });
    this.child.on('error', error => this.fail(error));
    this.child.on('exit', (code, signal) => {
      this.fail(new Error(`Hermes ACP exited (${code ?? signal}). ${this.stderr}`));
      this.dispose();
    });
    this.ready = this.initialize(harness, input);
  }

  private send(value: unknown): void {
    if (this.disposed || !this.child.stdin?.writable)
      throw new Error('Hermes ACP connection closed');
    this.child.stdin.write(JSON.stringify(value) + '\n');
  }

  private request(method: string, params: unknown, timeoutMs = 0): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject };
      if (timeoutMs)
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Hermes ACP timed out starting ${method}`));
          this.dispose();
        }, timeoutMs);
      this.pending.set(id, pending);
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        reject(error);
      }
    });
  }

  private async initialize(harness: Harness, input: HarnessTurnInput): Promise<void> {
    await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'Aglit employee harness', version: '1' },
      },
      90_000
    );
    const persisted = harness.readPersistedNativeSessionId(input.sessionPath);
    if (persisted) {
      // A failed restore must be visible; never silently discard conversation history.
      await this.request(
        'session/load',
        { sessionId: persisted, cwd: input.workingDirectory, mcpServers: [] },
        90_000
      );
      this.nativeId = persisted;
    } else {
      const session = await this.request(
        'session/new',
        { cwd: input.workingDirectory, mcpServers: [] },
        90_000
      );
      this.nativeId = session.sessionId;
    }
    harness.persistNativeSessionId(input.sessionPath, this.nativeId);
  }

  private receive(line: string): void {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending) {
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error)
        pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === 'aglit/model_route') {
      const { model, provider } = message.params;
      const route = JSON.stringify([model, provider]);
      if (route !== this.lastRoute) {
        this.lastRoute = route;
        this.emit?.({ type: 'model_route', model, provider });
      }
    } else if (message.method === 'aglit/native_session') {
      this.emit?.({ type: 'session', nativeSessionId: message.params.sessionId });
    } else if (message.method === 'aglit/error') {
      this.emit?.({ type: 'error', message: message.params.message });
    } else if (message.method === 'aglit/tool_result') {
      this.emit?.({ type: 'tool_result', isError: message.params.isError });
    } else if (message.method === 'session/update') {
      if (!this.promptActive) {
        if (message.id != null) this.send({ jsonrpc: '2.0', id: message.id, result: null });
        return;
      }
      const update = message.params?.update;
      if (
        update?.sessionUpdate === 'agent_thought_chunk' ||
        update?.sessionUpdate === 'agent_message_chunk'
      ) {
        if (update.content?.type === 'text' && update.content.text)
          this.emit?.({
            type: update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'text',
            text: update.content.text,
          });
      } else if (update?.sessionUpdate === 'tool_call') {
        this.emit?.({
          type: 'tool',
          name: update.title,
          id: update.toolCallId,
          input: update.rawInput,
        });
      } else if (
        update?.sessionUpdate === 'tool_call_update' &&
        ['completed', 'failed'].includes(update.status)
      ) {
        this.emit?.({ type: 'tool_result', isError: update.status === 'failed' });
      }
      if (message.id != null) this.send({ jsonrpc: '2.0', id: message.id, result: null });
    } else if (message.id != null && message.method) {
      // Native filesystem/terminal/permission requests are outside the employee MCP contract.
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: 'Use employee MCP tools and Aglit approvals' },
      });
    }
  }

  cancel = (): boolean => {
    if (!this.busy || this.disposed) return false;
    if (!this.nativeId) {
      this.dispose();
      return true;
    }
    this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.nativeId } });
    if (!this.cancelTimer) this.cancelTimer = setTimeout(() => this.dispose(), 5000);
    return true;
  };

  async run(
    harness: Harness,
    input: HarnessTurnInput,
    onEvent: (event: HarnessEvent) => void,
    onSpawn?: (process: HarnessProcess) => void
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.busy) throw new Error('Hermes employee chat already has an active turn');
    this.busy = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.emit = event => {
      if (event.type === 'session')
        harness.persistNativeSessionId(input.sessionPath, event.nativeSessionId);
      onEvent(event);
    };
    let error: string | undefined;
    const originalEmit = this.emit;
    this.emit = event => {
      if (event.type === 'error') error = event.message;
      originalEmit(event);
    };
    onSpawn?.({ pid: this.child.pid, kill: this.cancel });
    try {
      await this.ready;
      this.lastRoute = '';
      const command = harness.buildCommand(input);
      fs.writeFileSync(
        path.join(input.sessionPath, '.hermes-home', 'aglit-current-turn.json'),
        JSON.stringify({
          instructions: command.env.HERMES_EPHEMERAL_SYSTEM_PROMPT || '',
          reasoningEffort: input.env.AGLIT_REASONING_EFFORT || 'low',
        }),
        { mode: 0o600 }
      );
      const prompt: any[] = [{ type: 'text', text: input.prompt || 'Continue the current task.' }];
      if (input.imagePath)
        prompt.push({
          type: 'image',
          data: fs.readFileSync(input.imagePath).toString('base64'),
          mimeType: input.imageMimeType || 'image/png',
        });
      this.promptActive = true;
      const result = await this.request('session/prompt', { sessionId: this.nativeId, prompt });
      if (result?.stopReason === 'refusal') error ||= 'Hermes ACP refused the turn';
      return error ? { ok: false, error } : { ok: true };
    } catch (caught) {
      this.dispose();
      return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
    } finally {
      this.busy = false;
      this.promptActive = false;
      this.emit = undefined;
      if (this.cancelTimer) clearTimeout(this.cancelTimer);
      this.cancelTimer = undefined;
      this.lastUsed = Date.now();
      if (!this.disposed) {
        this.idleTimer = setTimeout(() => this.dispose(), IDLE_MS);
        this.idleTimer.unref();
      }
    }
  }

  private fail(error: Error): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (sessions.get(this.key) === this) sessions.delete(this.key);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.fail(new Error('Hermes persistent session closed'));
    try {
      if (process.platform !== 'win32' && this.child.pid) process.kill(-this.child.pid, 'SIGKILL');
      else this.child.kill('SIGKILL');
    } catch {
      /* Already exited. */
    }
  }
}

process.once('exit', () => {
  for (const session of sessions.values()) session.dispose();
});

export const runPersistentHermesTurn = async (
  harness: Harness,
  input: HarnessTurnInput,
  onEvent: (event: HarnessEvent) => void,
  onSpawn?: (process: HarnessProcess) => void
): Promise<{ ok: boolean; error?: string }> => {
  harness.prepare(input);
  const command = harness.buildCommand(input);
  const key = path.resolve(input.sessionPath);
  // Configuration and inference credentials are scoped to this employee chat.
  // A stable signing gateway owns OAuth refresh; public credential changes restart
  // the client rather than allowing reuse with stale credentials. Never share across chats.
  const signature = createHash('sha256')
    .update(
      JSON.stringify([
        input.agentId,
        command.command,
        input.model,
        input.env.AGLIT_REASONING_EFFORT,
        command.env.OPENAI_BASE_URL,
        command.env.OPENAI_API_KEY,
        fs.readFileSync(path.join(input.sessionPath, '.hermes-home', 'config.yaml'), 'utf8'),
      ])
    )
    .digest('hex');
  let session = sessions.get(key);
  if (session && session.signature !== signature) {
    if (session.busy) throw new Error('Cannot change an active employee Hermes session');
    session.dispose();
    session = undefined;
  }
  if (!session) {
    const idle = [...sessions.values()]
      .filter(item => !item.busy)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    while (idle.length >= MAX_IDLE_PROCESSES) idle.shift()!.dispose();
    session = new PersistentSession(key, signature, harness, input);
    sessions.set(key, session);
  }
  return session.run(harness, input, onEvent, onSpawn);
};
