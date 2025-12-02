import { EventEmitter } from 'events';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as net from 'net';
import * as path from 'path';
import { tmpdir } from 'os';

import type { DebuggerBreakpointInfo, DebuggerCallFrame, DebuggerState } from '@aglit-ai/types';
import { delay, inject, singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';

type DapRequest = {
  seq: number;
  type: 'request';
  command: string;
  arguments?: Record<string, unknown>;
};

type DapResponse = {
  seq: number;
  type: 'response';
  request_seq: number;
  command: string;
  success: boolean;
  message?: string;
  body?: Record<string, any>;
};

type DapEvent = {
  seq: number;
  type: 'event';
  event: string;
  body?: Record<string, any>;
};

type DapMessage = DapRequest | DapResponse | DapEvent;

class DapParser {
  private buffer: Buffer = Buffer.alloc(0);
  private expectedLength = -1;

  constructor(private readonly onMessage: (message: DapMessage) => void) {}

  handleData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (true) {
      if (this.expectedLength === -1) {
        const headerEndIndex = this.buffer.indexOf('\r\n\r\n');
        if (headerEndIndex === -1) {
          break;
        }

        const headers = this.buffer.slice(0, headerEndIndex).toString('utf8');
        const match = headers.match(/content-length:\s*(\d+)/i);
        if (!match) {
          this.reset();
          break;
        }
        this.expectedLength = parseInt(match[1], 10);
        this.buffer = this.buffer.slice(headerEndIndex + 4);
      }

      if (this.expectedLength !== -1 && this.buffer.length >= this.expectedLength) {
        const payload = this.buffer.slice(0, this.expectedLength).toString('utf8');
        this.buffer = this.buffer.slice(this.expectedLength);
        this.expectedLength = -1;
        try {
          const parsed = JSON.parse(payload) as DapMessage;
          this.onMessage(parsed);
        } catch (error) {
          console.warn('[JsDebugService] Failed to parse DAP message:', error);
        }
      } else {
        break;
      }
    }
  }

  private reset() {
    this.buffer = Buffer.alloc(0);
    this.expectedLength = -1;
  }
}

class DapClient extends EventEmitter {
  private readonly parser: DapParser;
  private seq = 1;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();

  constructor(private readonly socket: net.Socket) {
    super();
    this.parser = new DapParser(message => this.handleMessage(message));
    this.socket.on('data', chunk => this.parser.handleData(chunk));
    this.socket.on('error', error => {
      for (const [, pending] of this.pending) {
        pending.reject(error);
      }
      this.pending.clear();
      this.emit('error', error);
    });
  }

  async sendRequest<T = any>(command: string, args?: Record<string, unknown>): Promise<T> {
    const request: DapRequest = { seq: this.seq++, type: 'request', command, arguments: args };
    const payload = JSON.stringify(request);
    const header = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(request.seq, { resolve, reject });
      this.socket.write(header + payload, 'utf8', error => {
        if (error) {
          this.pending.delete(request.seq);
          reject(error);
        }
      });
    });
  }

  private handleMessage(message: DapMessage) {
    if (message.type === 'response') {
      const pending = this.pending.get(message.request_seq);
      if (pending) {
        this.pending.delete(message.request_seq);
        if (message.success) {
          pending.resolve(message.body);
        } else {
          pending.reject(new Error(message.message || 'DAP request failed'));
        }
      }
      return;
    }

    if (message.type === 'event') {
      this.emit(message.event, message.body);
    }
  }
}

interface BreakpointEntry extends DebuggerBreakpointInfo {
  dapId?: number;
  verified?: boolean;
}

interface JsDebugSessionState {
  key: string;
  agentId: string;
  sessionId: string;
  streamId: string;
  process: ChildProcessWithoutNullStreams;
  client: DapClient;
  breakpointsByPath: Map<string, BreakpointEntry[]>;
  isPaused: boolean;
  pauseReason?: DebuggerState['pauseReason'];
  callStack?: DebuggerCallFrame[];
  pausedAt?: DebuggerState['pausedAt'];
  initialized: boolean;
}

interface StartSessionOptions {
  agentId: string;
  sessionId: string;
  streamId: string;
}

const ADAPTER_VERSION = '1.100.1';
const ADAPTER_TARBALL = `https://github.com/microsoft/vscode-js-debug/releases/download/v${ADAPTER_VERSION}/js-debug-dap-v${ADAPTER_VERSION}.tar.gz`;

@singleton()
export class JsDebugService {
  private sessions = new Map<string, JsDebugSessionState>();

  constructor(
    @inject(delay(() => LiveStreamControllerService))
    private readonly liveStreamController: LiveStreamControllerService
  ) {}

  async ensureSession(options: StartSessionOptions): Promise<JsDebugSessionState> {
    const key = this.getKey(options.agentId, options.sessionId);
    const existing = this.sessions.get(key);
    if (existing) {
      if (options.streamId && existing.streamId !== options.streamId) {
        existing.streamId = options.streamId;
      }
      return existing;
    }

    const adapterEntrypoint = await this.ensureAdapterInstalled();
    const proc = spawn(process.execPath, [adapterEntrypoint, '0'], {
      env: { ...process.env, NODE_OPTIONS: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const port = await this.waitForServerPort(proc);
    const socket = net.createConnection({ host: '127.0.0.1', port });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('error', reject);
    });

    const client = new DapClient(socket);
    const state: JsDebugSessionState = {
      key,
      agentId: options.agentId,
      sessionId: options.sessionId,
      streamId: options.streamId,
      process: proc,
      client,
      breakpointsByPath: new Map(),
      isPaused: false,
      initialized: false,
    };

    this.sessions.set(key, state);

    client.on('initialized', () => {
      state.initialized = true;
      this.sendConfigurationDone(state).catch(error =>
        console.warn('[JsDebugService] configurationDone failed:', error)
      );
    });

    client.on('stopped', body => this.handleStopped(state, body));
    client.on('continued', body => this.handleContinued(state, body));
    client.on('terminated', () => this.disposeSession(state.key));
    proc.once('exit', () => this.disposeSession(state.key));

    await client.sendRequest('initialize', {
      clientID: 'aglit-js-debug',
      adapterID: 'p1-js-debug',
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsConfigurationDoneRequest: true,
      pathFormat: 'path',
    });

    return state;
  }

  async attach(
    agentId: string,
    sessionId: string,
    args: { port: number; address?: string; localRoot?: string; remoteRoot?: string }
  ): Promise<void> {
    const session = this.getActiveSession(agentId, sessionId);
    await session.client.sendRequest('attach', {
      address: args.address || '127.0.0.1',
      port: args.port,
      localRoot: args.localRoot || process.cwd(),
      remoteRoot: args.remoteRoot || args.localRoot || process.cwd(),
      restart: false,
      waitForDebugger: true,
    });
  }

  async addBreakpoint(params: {
    agentId: string;
    sessionId: string;
    sourcePath: string;
    lineNumber: number;
    columnNumber?: number;
    condition?: string;
  }): Promise<DebuggerBreakpointInfo[]> {
    const session = this.getActiveSession(params.agentId, params.sessionId);
    const entries = session.breakpointsByPath.get(params.sourcePath) ?? [];
    const newBreakpoint: BreakpointEntry = {
      breakpointId: `${params.sourcePath}:${params.lineNumber}:${params.columnNumber ?? 0}:${Date.now()}`,
      url: params.sourcePath,
      lineNumber: params.lineNumber,
      columnNumber: params.columnNumber,
      condition: params.condition,
    };
    entries.push(newBreakpoint);
    session.breakpointsByPath.set(params.sourcePath, entries);
    await this.refreshBreakpoints(session, params.sourcePath);
    await this.emitAnnotation(session, 'debugger_breakpoint_set');
    return entries;
  }

  async removeBreakpoint(params: {
    agentId: string;
    sessionId: string;
    breakpointId: string;
  }): Promise<boolean> {
    const session = this.getActiveSession(params.agentId, params.sessionId);
    let removed = false;
    for (const [sourcePath, entries] of session.breakpointsByPath.entries()) {
      const next = entries.filter(entry => entry.breakpointId !== params.breakpointId);
      if (next.length !== entries.length) {
        removed = true;
        session.breakpointsByPath.set(sourcePath, next);
        await this.refreshBreakpoints(session, sourcePath);
        break;
      }
    }
    if (removed) {
      await this.emitAnnotation(session, 'debugger_breakpoint_removed');
    }
    return removed;
  }

  async listBreakpoints(agentId: string, sessionId: string): Promise<DebuggerBreakpointInfo[]> {
    const session = this.getActiveSession(agentId, sessionId);
    const entries: DebuggerBreakpointInfo[] = [];
    for (const list of session.breakpointsByPath.values()) {
      entries.push(...list);
    }
    return entries;
  }

  async resume(agentId: string, sessionId: string): Promise<void> {
    const session = this.getActiveSession(agentId, sessionId);
    await session.client.sendRequest('continue', { threadId: 1 });
  }

  async step(agentId: string, sessionId: string, kind: 'next' | 'in' | 'out'): Promise<void> {
    const session = this.getActiveSession(agentId, sessionId);
    const command =
      kind === 'next' ? 'next' : kind === 'in' ? 'stepIn' : kind === 'out' ? 'stepOut' : 'next';
    await session.client.sendRequest(command, { threadId: 1 });
    await this.emitAnnotation(session, 'debugger_step');
  }

  async evaluate(agentId: string, sessionId: string, expression: string): Promise<any> {
    const session = this.getActiveSession(agentId, sessionId);
    const response = await session.client.sendRequest('evaluate', {
      expression,
      context: 'repl',
    });
    return response;
  }

  getCallStack(agentId: string, sessionId: string): DebuggerCallFrame[] {
    const session = this.getActiveSession(agentId, sessionId);
    return session.callStack ? [...session.callStack] : [];
  }

  getDebuggerState(agentId: string, sessionId: string): DebuggerState {
    const session = this.getActiveSession(agentId, sessionId);
    return this.getDebugState(session);
  }

  async disposeSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) {
      return;
    }
    this.sessions.delete(key);
    session.process.kill();
    session.client.removeAllListeners();
  }

  async closeSessionsForAgent(agentId: string, sessionId: string): Promise<void> {
    const key = this.getKey(agentId, sessionId);
    await this.disposeSession(key);
  }

  getExistingSession(agentId: string, sessionId: string): JsDebugSessionState | null {
    const key = this.getKey(agentId, sessionId);
    return this.sessions.get(key) ?? null;
  }

  async markDebuggerEnabled(agentId: string, sessionId: string, streamId: string): Promise<void> {
    const session = await this.ensureSession({ agentId, sessionId, streamId });
    await this.emitAnnotation(session, 'debugger_enabled');
  }

  private async refreshBreakpoints(
    session: JsDebugSessionState,
    sourcePath: string
  ): Promise<void> {
    const entries = session.breakpointsByPath.get(sourcePath) ?? [];
    await session.client.sendRequest('setBreakpoints', {
      source: { path: sourcePath },
      breakpoints: entries.map(entry => ({
        line: entry.lineNumber,
        column: entry.columnNumber,
        condition: entry.condition,
      })),
    });
  }

  private async sendConfigurationDone(session: JsDebugSessionState) {
    await session.client.sendRequest('configurationDone');
  }

  private async handleStopped(session: JsDebugSessionState, body: any) {
    session.isPaused = true;
    session.pauseReason = (body?.reason as DebuggerState['pauseReason']) || 'breakpoint';
    try {
      const stack = await session.client.sendRequest('stackTrace', {
        threadId: body?.threadId ?? 1,
        startFrame: 0,
        levels: 5,
      });
      const frames = (stack?.stackFrames || []) as Array<{ [key: string]: any }>;
      session.callStack = frames.map(frame => ({
        callFrameId: String(frame.id),
        functionName: frame.name,
        scriptId: frame.source?.path || frame.source?.name || 'unknown',
        url: frame.source?.path || frame.source?.name || 'unknown',
        lineNumber: frame.line,
        columnNumber: frame.column,
      }));
      const topFrame = session.callStack[0];
      session.pausedAt = topFrame
        ? {
            scriptId: topFrame.scriptId,
            scriptUrl: topFrame.url,
            lineNumber: topFrame.lineNumber,
            columnNumber: topFrame.columnNumber,
            functionName: topFrame.functionName,
          }
        : undefined;
    } catch (error) {
      console.warn('[JsDebugService] Failed to fetch stackTrace:', error);
    }
    await this.emitAnnotation(session, 'debugger_paused');
  }

  private async handleContinued(session: JsDebugSessionState, _body: any) {
    session.isPaused = false;
    session.pauseReason = undefined;
    session.pausedAt = undefined;
    session.callStack = undefined;
    await this.emitAnnotation(session, 'debugger_resumed');
  }

  private async emitAnnotation(
    session: JsDebugSessionState,
    action:
      | 'debugger_enabled'
      | 'debugger_paused'
      | 'debugger_resumed'
      | 'debugger_breakpoint_set'
      | 'debugger_breakpoint_removed'
      | 'debugger_step'
  ) {
    if (!session.streamId) {
      return;
    }
    const debugState = this.getDebugState(session);
    await this.liveStreamController.annotateStreamAction({
      agentId: session.agentId,
      sessionId: session.sessionId,
      streamId: session.streamId,
      streamType: 'terminal',
      toolResult: {
        _meta: {
          action,
          toolReason: this.getAnnotationReason(action, debugState),
          debugState,
        },
      },
    });
  }

  private getActiveSession(agentId: string, sessionId: string): JsDebugSessionState {
    const session = this.getExistingSession(agentId, sessionId);
    if (!session) {
      throw new Error('No active js-debug session. Run p1_js_debug_start_session first.');
    }
    return session;
  }

  private getDebugState(session: JsDebugSessionState): DebuggerState {
    const breakpoints: DebuggerBreakpointInfo[] = [];
    for (const list of session.breakpointsByPath.values()) {
      breakpoints.push(...list);
    }
    return {
      debuggingEnabled: true,
      isPaused: session.isPaused,
      pausedAt: session.pausedAt,
      pauseReason: session.pauseReason,
      breakpoints,
      callStack: session.callStack,
    };
  }

  private getAnnotationReason(action: string, state: DebuggerState): string {
    switch (action) {
      case 'debugger_paused':
        return state.pausedAt
          ? `Paused at ${state.pausedAt.functionName ?? 'anonymous'}:${state.pausedAt.lineNumber}`
          : 'Execution paused';
      case 'debugger_resumed':
        return 'Execution resumed';
      case 'debugger_breakpoint_set':
        return `Breakpoint set (${state.breakpoints?.length ?? 0} total)`;
      case 'debugger_breakpoint_removed':
        return `Breakpoint removed (${state.breakpoints?.length ?? 0} remaining)`;
      case 'debugger_step':
        return 'Stepped to next statement';
      case 'debugger_enabled':
      default:
        return 'Debugger ready';
    }
  }

  private async waitForServerPort(proc: ChildProcessWithoutNullStreams): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const onData = (data: Buffer) => {
        const text = data.toString();
        const match = text.match(/listening at .*:(\d+)/i);
        if (match) {
          cleanup();
          resolve(parseInt(match[1], 10));
        }
      };

      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };

      const onExit = (code: number | null, signal: string | null) => {
        cleanup();
        reject(new Error(`js-debug adapter exited (code: ${code}, signal: ${signal})`));
      };

      const cleanup = () => {
        proc.stdout.off('data', onData);
        proc.stderr.off('data', onErrorMessage);
        proc.off('error', onError);
        proc.off('exit', onExit);
      };

      const onErrorMessage = (chunk: Buffer) => {
        console.warn('[JsDebugService] adapter stderr:', chunk.toString());
      };

      proc.stdout.on('data', onData);
      proc.stderr.on('data', onErrorMessage);
      proc.once('error', onError);
      proc.once('exit', onExit);
    });
  }

  private async ensureAdapterInstalled(): Promise<string> {
    const userData = PathManager.getUserDataPath();
    const targetDir = path.join(userData, 'js-debug-adapter', ADAPTER_VERSION);
    const entrypoint = path.join(targetDir, 'src', 'dapDebugServer.js');
    if (fs.existsSync(entrypoint)) {
      return entrypoint;
    }

    await fs.promises.mkdir(targetDir, { recursive: true });
    const tarballPath = path.join(tmpdir(), `js-debug-${ADAPTER_VERSION}-${Date.now()}.tar.gz`);
    await this.downloadFile(ADAPTER_TARBALL, tarballPath);
    await this.extractTarball(tarballPath, targetDir);
    await fs.promises.unlink(tarballPath).catch(() => {});
    return entrypoint;
  }

  private downloadFile(url: string, destination: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const file = fs.createWriteStream(destination);
      https
        .get(url, response => {
          if (response.statusCode === 302 || response.statusCode === 301) {
            const redirectUrl = response.headers.location;
            if (!redirectUrl) {
              reject(new Error('Failed to download adapter: missing redirect URL'));
              return;
            }
            this.downloadFile(redirectUrl, destination).then(resolve).catch(reject);
            return;
          }
          if (response.statusCode !== 200) {
            reject(new Error(`Failed to download adapter (${response.statusCode})`));
            return;
          }
          response.pipe(file);
          file.on('finish', () =>
            file.close(err => {
              if (err) {
                reject(err);
              } else {
                resolve();
              }
            })
          );
        })
        .on('error', reject);
    });
  }

  private extractTarball(source: string, destination: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xzf', source, '-C', destination, '--strip-components', '1']);
      tar.on('error', reject);
      tar.on('exit', code => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`tar exited with code ${code}`));
        }
      });
    });
  }

  private getKey(agentId: string, sessionId: string): string {
    return `${agentId}::${sessionId}`;
  }
}
