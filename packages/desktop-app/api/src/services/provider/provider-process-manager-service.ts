import { createCodexNativeGuard } from './codex-native-hooks';
import { PathManager } from '../../utils/path-manager';
import { spawn } from 'child_process';
import {
  spawnCodexNativeInvocation,
  type CodexNativeInput,
  type NativeUserMailbox,
  type CodexNativeInvocationHandle,
  type CodexNativeInvocationOptions,
} from './codex-native-invocation';
import { EventEmitter } from 'events';
import { singleton } from 'tsyringe';
import fs from 'fs';
import { createHash } from 'node:crypto';

import { ProviderIdentifier, ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import path from 'path';
import { buildPathEnv, withWindowsHideSpawn } from '../../utils/subprocess';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

interface SpawnInvocationOptions {
  provider: ProviderIdentifier;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  stdinContent?: string | null;
  codexNative?: {
    sessionId: string;
    agentId: string;
    input: CodexNativeInput;
    mailbox: NativeUserMailbox;
    onTurnCompleted?: () => Promise<void>;
    resident?: boolean;
    assertResidentTurnAuthorized?: () => Promise<void>;
    canCloseResident?: () => Promise<boolean>;
  };
  /**
   * When true, stdin should be closed immediately after optional payload writes.
   * This is used for non-interactive invocations even if the CLI doesn't have a --print flag.
   */
  closeStdinImmediately?: boolean;
}

interface ResidentCodexOwner {
  agentId: string; fingerprint: string; handle: CodexNativeInvocationHandle;
  adopting?: boolean; retiring?: Promise<void>;
}

@singleton()
export class ProviderProcessManagerService {
  private readonly residentCodex = new Map<string, ResidentCodexOwner>();

  private retireResident(key: string, owner: ResidentCodexOwner): Promise<void> {
    if (!owner.retiring && !owner.handle.isResidentIdle?.())
      return Promise.reject(new Error('Active native work cannot be evicted'));
    return owner.retiring ??= (async () => {
      try { await owner.handle.closeNative(); }
      catch (error) {
        // No process was retired when a fresh busy/unknown check denied closure.
        if (owner.handle.canRetainNative()) owner.retiring = undefined;
        throw error;
      }
      if (this.residentCodex.get(key) === owner) this.residentCodex.delete(key);
    })();
  }

  private async evictOtherIdle(keep: string): Promise<void> {
    // At most the most recently used idle customer chat remains resident. Active
    // work and a freshly admitted adopter retain their existing capacity rules.
    for (const [key, owner] of this.residentCodex) {
      if (key === keep || owner.adopting) continue;
      if (owner.retiring) await owner.retiring;
      else if (owner.handle.isResidentIdle?.()) await this.retireResident(key, owner);
    }
  }

  async spawnInvocation(options: SpawnInvocationOptions): Promise<ProviderInvocationHandle> {
    const { provider, command, args, env, cwd, displayCommand, cleanupFn, terminateFn } = options;

    if (options.codexNative) {
      const nativeOptions: CodexNativeInvocationOptions = {
        command, args, cwd, displayCommand, cleanupFn, terminateFn,
        env: { HOME: process.env.HOME ?? process.env.USERPROFILE, PATH: buildPathEnv(), ...env },
        ...options.codexNative,
        guard: createCodexNativeGuard(env, fs.realpathSync(PathManager.getNodeExecutablePath())),
      };
      if (!options.codexNative.resident) {
        const previousKey = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : null;
        const previous = previousKey ? this.residentCodex.get(previousKey) : undefined;
        if (previous) { await this.retireResident(previousKey!, previous); }
        return spawnCodexNativeInvocation(nativeOptions);
      }
      // A fresh caller resolves this tuple before the original per-chat process is selected.
      const home = env.CODEX_HOME;
      if (!home) throw new Error('Resident Codex requires its original scoped home');
      const digest = createHash('sha256');
      digest.update(JSON.stringify({command, args, cwd, agentId: options.codexNative.agentId,
        sessionId: options.codexNative.sessionId, guard: nativeOptions.guard,
        developerInstructions: options.codexNative.input.developerInstructions,
        env: Object.entries(nativeOptions.env).sort(([a], [b]) => a.localeCompare(b))}));
      for (const name of ['config.toml', 'native-plugin.json', 'mcp-only-guard.cjs',
        'native-lifecycle.cjs', 'pending-native-mcp-stop.cjs', 'hooks/native-search-guard.cjs']) {
        const file = path.join(home, name); digest.update(name);
        try {
          const before = fs.lstatSync(file);
          const identity = (value: fs.Stats) => [value.dev, value.ino, value.size, value.nlink, value.mtimeMs, value.ctimeMs].join(':');
          if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 4 * 1024 * 1024 ||
              fs.realpathSync(file).toLowerCase() !== path.resolve(file).toLowerCase())
            throw new Error('Original resident configuration required');
          const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          let content: Buffer;
          try {
            const held = fs.fstatSync(descriptor); content = fs.readFileSync(descriptor);
            if (identity(before) !== identity(held) || identity(fs.fstatSync(descriptor)) !== identity(held) ||
                identity(fs.lstatSync(file)) !== identity(held) || content.length !== held.size)
              throw new Error('Resident configuration changed during admission');
          } finally { fs.closeSync(descriptor); }
          digest.update(content);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || name === 'config.toml') throw error;
          digest.update('absent');
        }
      }
      const key = path.resolve(home), fingerprint = digest.digest('hex');
      let previous = this.residentCodex.get(key);
      if (previous?.retiring) { await previous.retiring; previous = this.residentCodex.get(key); }
      if (previous) previous.adopting = true;
      try {
        await this.evictOtherIdle(key);
        nativeOptions.onResidentIdle = async () => {
          const owner = this.residentCodex.get(key);
          if (owner?.handle.canRetainNative() && !owner.adopting) await this.evictOtherIdle(key);
        };
        if (previous) {
          if (previous.agentId === options.codexNative.agentId && previous.fingerprint === fingerprint && previous.handle.canRetainNative()) {
            try {
              const handle = await previous.handle.reattachNative(nativeOptions);
              previous.handle = handle;
              return handle;
            } catch {
              await this.retireResident(key, previous);
              throw new Error('Original native owner could not be reattached');
            }
          }
          await this.retireResident(key, previous);
        }
      } finally { if (previous) previous.adopting = false; }
      let nativePid: number | undefined;
      nativeOptions.onNativeClosed = () => {
        if (this.residentCodex.get(key)?.handle.pid === nativePid) this.residentCodex.delete(key);
      };
      const handle = spawnCodexNativeInvocation(nativeOptions);
      nativePid = handle.pid;
      this.residentCodex.set(key, {agentId: options.codexNative.agentId, fingerprint, handle});

      return handle;
    }

    const MCP_CLIENT_TIMEOUT_REGEX = /MCP client .* failed to start/i;

    if (process.env.AGLIT_DEBUG_CLI === '1') {
      console.log(
        `[ProviderProcessManagerService] spawnInvocation -> provider=${provider}, command=${displayCommand}`
      );
    }

    const stdoutEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();
    const exitEmitter = new EventEmitter();
    let lastExitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let lastError: Error | null = null;

    (stdoutEmitter as any).setEncoding = () => {};
    (stderrEmitter as any).setEncoding = () => {};

    let stdoutListenerAttached = false;
    const pendingStdoutChunks: string[] = [];

    stdoutEmitter.on('newListener', event => {
      if (event === 'data' && !stdoutListenerAttached) {
        verboseLog(
          `🎯 [ProviderProcessManagerService] stdout EventEmitter 'data' listener being attached for provider=${provider}`
        );
        stdoutListenerAttached = true;
        if (pendingStdoutChunks.length > 0) {
          const chunks = pendingStdoutChunks.splice(0);
          verboseLog(
            `[ProviderProcessManagerService] Flushing ${chunks.length} buffered stdout chunks (${chunks.reduce((sum, c) => sum + c.length, 0)} total bytes) to new listener`
          );
          setImmediate(() => {
            for (const chunk of chunks) {
              verboseLog(
                `[ProviderProcessManagerService] Emitting buffered chunk (${chunk.length} bytes) to new listener`
              );
              stdoutEmitter.emit('data', chunk);
            }
            verboseLog(
              `[ProviderProcessManagerService] Finished flushing ${chunks.length} buffered chunks`
            );
          });
        }
      }
    });

    let cleanedUp = false;
    const cleanup = async () => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      try {
        await cleanupFn();
      } catch (error) {
        console.warn('⚠️ [ProviderProcessManagerService] Cleanup error:', error);
      }
    };

    verboseLog(
      `🚀 [ProviderProcessManagerService] Spawning child process for provider=${provider}`
    );
    verboseLog(`   Command: ${command}`);
    verboseLog(`   Args: ${args.join(' ')}`);
    verboseLog(`   CWD: ${cwd}`);

    let child: ReturnType<typeof spawn>;
    try {
      // Note: spawn() uses streaming pipes so there's no maxBuffer limit like exec()
      // The pipes automatically handle backpressure, so we don't need to worry about buffer overflow
      const basePathEnv = buildPathEnv();
      const systemRoot = process.env.SystemRoot || process.env.WINDIR;
      const windowsShellEnv =
        process.platform === 'win32'
          ? {
              SystemRoot: systemRoot,
              WINDIR: systemRoot,
              ComSpec:
                process.env.ComSpec ||
                (systemRoot ? path.join(systemRoot, 'System32', 'cmd.exe') : undefined),
              PATH: basePathEnv,
              Path: basePathEnv,
            }
          : {};

      const spawnOptions: Parameters<typeof spawn>[2] = withWindowsHideSpawn({
        cwd,
        // IMPORTANT: Only pass specific env vars needed by the provider CLI
        // DO NOT spread process.env to avoid leaking Electron helper flags
        env: {
          // Keep PATH for command resolution
          PATH: basePathEnv,
          Path: basePathEnv,
          // Keep HOME for config file resolution
          HOME: process.env.HOME ?? process.env.USERPROFILE,
          // On Windows, HOME is not always set; providers need USERPROFILE and
          // HOMEDRIVE/HOMEPATH for config file resolution (e.g. ~/.claude.json)
          ...(process.platform === 'win32'
            ? {
                USERPROFILE: process.env.USERPROFILE,
                HOMEDRIVE: process.env.HOMEDRIVE,
                HOMEPATH: process.env.HOMEPATH,
                APPDATA: process.env.APPDATA,
                LOCALAPPDATA: process.env.LOCALAPPDATA,
                ...windowsShellEnv,
              }
            : {}),
          // Add provider-specific env vars
          ...env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      if (process.platform !== 'win32') {
        spawnOptions.detached = true;
      }
      // Node's spawn rejects argv entries that contain NUL. Resume transcripts can include
      // tool output from binary-aware searches (`rg -a`) and would otherwise fail the whole
      // follow-up turn.
      const spawnArgs = args.map(arg => arg.replace(/\0/g, ''));
      child = spawn(command, spawnArgs, spawnOptions);
    } catch (spawnError: any) {
      console.error(
        `❌ [ProviderProcessManagerService] FATAL: spawn() threw an error for provider=${provider}`,
        spawnError
      );
      throw new Error(
        `Failed to spawn ${provider} process: ${spawnError.message}. Command: ${command}, Args: ${args.join(' ')}`
      );
    }

    const pid = child.pid ?? undefined;
    if (!pid) {
      console.error(
        `❌ [ProviderProcessManagerService] FATAL: Child process spawned but has no PID for provider=${provider}. This usually means spawn failed silently.`
      );
      console.error(`   Command was: ${command}`);
      console.error(`   Args were: ${args.join(' ')}`);
    } else {
      verboseLog(
        `✅ [ProviderProcessManagerService] Child process spawned successfully for provider=${provider}, pid=${pid}`
      );
    }

    let write: ((chunk: string) => void) | undefined;
    let resize: ((dimensions: { cols: number; rows: number }) => void) | undefined;

    const hasStdinPayload =
      typeof options.stdinContent === 'string' && options.stdinContent.length > 0;
    const isCodexExec = provider === 'codex' && args.includes('exec');
    const isNonInteractive =
      options.closeStdinImmediately || args.includes('--print') || hasStdinPayload || isCodexExec;
    if (isCodexExec) {
      try {
        const lastArg = args.length > 0 ? args[args.length - 1] : '';
        fs.appendFileSync(
          '/tmp/aglit-codex-stdin-debug.log',
          `${JSON.stringify({
            timestamp: new Date().toISOString(),
            provider,
            pid,
            closeStdinImmediately: options.closeStdinImmediately ?? null,
            hasStdinPayload,
            stdinContentLength:
              typeof options.stdinContent === 'string' ? options.stdinContent.length : 0,
            isNonInteractive,
            argCount: args.length,
            lastArgLength: typeof lastArg === 'string' ? lastArg.length : 0,
            lastArgIsStdinMarker: lastArg === '-',
            args: args.slice(0, 8),
          })}\n`
        );
      } catch {}
    }
    if (child.stdin && hasStdinPayload) {
      const stdinPayload =
        provider === 'ollama' && !options.stdinContent!.endsWith('\n')
          ? `${options.stdinContent!}\n`
          : options.stdinContent!;
      console.log(
        `🖼️  [ProviderProcessManagerService] Writing stdin content (${stdinPayload.length} bytes) to provider=${provider}, pid=${pid}`
      );
      console.log(
        `[ProviderProcessManagerService] Stdin preview (first 500 chars):`,
        stdinPayload.substring(0, 500)
      );
      try {
        child.stdin.write(stdinPayload);
        console.log(
          `✅ [ProviderProcessManagerService] Stdin content written successfully to provider=${provider}`
        );
      } catch (error) {
        console.error(`❌ [ProviderProcessManagerService] Failed to write stdin content:`, error);
      }
    }

    if (child.stdin && isNonInteractive) {
      console.log(
        `🔒 [ProviderProcessManagerService] Closing stdin for non-interactive provider=${provider} (isNonInteractive=${isNonInteractive})`
      );
      child.stdin.end();
      if (isCodexExec) {
        try {
          fs.appendFileSync(
            '/tmp/aglit-codex-stdin-debug.log',
            `${JSON.stringify({
              timestamp: new Date().toISOString(),
              provider,
              pid,
              event: 'stdin_closed',
            })}\n`
          );
        } catch {}
      }
    }

    const respondToCursor =
      child.stdin && child.stdout && !isNonInteractive
        ? this.createCursorResponder((payload: string) => {
            try {
              if (!child.stdin || child.stdin.destroyed) {
                return;
              }
              child.stdin.write(payload);
            } catch (error) {
              if (process.env.AGLIT_DEBUG_CLI === '1') {
                console.warn(
                  '⚠️ [ProviderProcessManagerService] Failed to write stdio cursor reply:',
                  error
                );
              }
            }
          })
        : (_chunk: string | Buffer) => {};

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      verboseLog(
        `🎯 [ProviderProcessManagerService] Attached stdout listener for provider=${provider}`
      );

      child.stdout.on('data', (chunk: string | Buffer) => {
        respondToCursor(chunk);
        const payload = typeof chunk === 'string' ? chunk : chunk.toString();
        const preview = payload.length > 200 ? `${payload.slice(0, 200)}…` : payload;
        verboseLog(
          `[ProviderProcessManagerService][child.stdout:${provider}] Received ${payload.length} bytes:`,
          preview.replace(/\n/g, '\\n')
        );

        if (!stdoutListenerAttached) {
          pendingStdoutChunks.push(payload);
          verboseLog(
            `[ProviderProcessManagerService] Buffered stdout chunk (${payload.length} bytes) before listener attachment (${pendingStdoutChunks.length} total buffered)`
          );
          return;
        }
        verboseLog(
          `[ProviderProcessManagerService] Emitting stdout chunk (${payload.length} bytes) to ${stdoutEmitter.listenerCount('data')} listener(s)`
        );
        stdoutEmitter.emit('data', payload);
      });
    }

    let groupTerminationAttempted = false;
    const tryKillProcessGroup = (signal: NodeJS.Signals, reason: string): void => {
      if (!child.pid || process.platform === 'win32') {
        return;
      }
      groupTerminationAttempted = true;
      try {
        process.kill(-child.pid, signal);
      } catch (error: any) {
        if (error?.code !== 'ESRCH') {
          console.warn(
            `⚠️ [ProviderProcessManagerService] Failed to ${reason} for process group ${child.pid}:`,
            error
          );
        }
      }
    };

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      verboseLog(
        `🎯 [ProviderProcessManagerService] Attached stderr listener for provider=${provider}`
      );

      child.stderr.on('data', (chunk: string | Buffer) => {
        const payload = chunk.toString();
        // Log full stderr payload so stack traces are preserved in dev/prod logs.
        console.error(`[ProviderProcessManagerService][child.stderr:${provider}] ${payload}`);
        verboseLog(
          `[ProviderProcessManagerService][child.stderr:${provider}] Received ${payload.length} bytes:`,
          payload.replace(/\n/g, '\\n')
        );
        stderrEmitter.emit('data', payload);

        if (MCP_CLIENT_TIMEOUT_REGEX.test(payload)) {
          console.warn(
            `⚠️ [ProviderProcessManagerService] Detected MCP startup failure for provider=${provider}, pid=${pid}; terminating child process`
          );
          try {
            child.kill('SIGTERM');
          } catch (killError) {
            console.warn(
              `⚠️ [ProviderProcessManagerService] Failed to terminate child process ${pid} with SIGTERM:`,
              killError
            );
          }
        }
      });
    }

    exitEmitter.on('newListener', event => {
      if (event === 'exit' && lastExitInfo) {
        const info = lastExitInfo;
        setImmediate(() => exitEmitter.emit('exit', info.code, info.signal));
      }
      if (event === 'error' && lastError) {
        const err = lastError;
        setImmediate(() => exitEmitter.emit('error', err));
      }
    });

    child.on('error', (error: Error) => {
      console.error(
        `❌ [ProviderProcessManagerService] Child process error for provider=${provider}, pid=${pid}:`,
        error
      );
      stderrEmitter.emit('data', error.message);
      lastError = error;
      exitEmitter.emit('error', error);
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (!groupTerminationAttempted) {
        // Best-effort cleanup for detached descendants (codex vendor/MCP subprocesses).
        tryKillProcessGroup('SIGTERM', 'clean up detached descendants');
      }
      console.log(
        `🛑 [ProviderProcessManagerService] Child process closed for provider=${provider}, pid=${pid}, code=${code}, signal=${signal}`
      );
      if (isCodexExec) {
        try {
          fs.appendFileSync(
            '/tmp/aglit-codex-stdin-debug.log',
            `${JSON.stringify({
              timestamp: new Date().toISOString(),
              provider,
              pid,
              event: 'process_closed',
              code,
              signal,
            })}\n`
          );
        } catch {}
      }
      verboseLog(
        `🛑 [ProviderProcessManagerService] Child process closed for provider=${provider}, pid=${pid}, code=${code}, signal=${signal}`
      );
      lastExitInfo = { code, signal };
      exitEmitter.emit('exit', code, signal);
      stdoutEmitter.emit('close');
      stderrEmitter.emit('close');
      void cleanup();
    });

    const kill = async (signal?: NodeJS.Signals) => {
      try {
        if (child.pid && process.platform !== 'win32') {
          tryKillProcessGroup(signal ?? 'SIGTERM', 'kill process group');
        } else {
          child.kill(signal);
        }
      } catch (error) {
        console.warn('⚠️ [ProviderProcessManagerService] Failed to kill process:', error);
      }
      try {
        await Promise.resolve(terminateFn(signal));
      } catch (error) {
        console.warn(
          '⚠️ [ProviderProcessManagerService] terminateFn threw during kill; continuing:',
          error
        );
      }
    };

    if (child.stdin && !isNonInteractive) {
      child.stdin.setDefaultEncoding?.('utf8');
      write = (chunk: string) => {
        if (!child.stdin || child.stdin.destroyed) {
          return;
        }
        try {
          child.stdin.write(chunk);
        } catch (error) {
          console.warn(
            '⚠️ [ProviderProcessManagerService] Failed to write to process stdin:',
            error
          );
        }
      };
    }

    return {
      provider,
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      onExit: listener => exitEmitter.on('exit', listener),
      onError: listener => exitEmitter.on('error', listener),
      kill,
      cleanup,
      pid,
      displayCommand,
      requiresContainer: false,
      write,
      resize,
    };
  }

  private createCursorResponder(writer: (payload: string) => void) {
    const probe = '\u001b[6n';
    let pending = false;

    return (chunk: string | Buffer) => {
      const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (!data.includes(probe) || pending) {
        return;
      }

      pending = true;
      setImmediate(() => {
        try {
          writer('\u001b[1;1R');
        } catch (error) {
          if (process.env.AGLIT_DEBUG_CLI === '1') {
            console.warn(
              `[ProviderProcessManagerService] Failed to respond to cursor probe (stdio):`,
              error
            );
          }
        } finally {
          pending = false;
        }
      });
    };
  }
}

export {
  addSubscriber,
  removeSubscriber,
  getActiveProviderInvocations,
  emitEventToSession, // Fixed: was emitEventToProcess, now using correct function
  killProcessBySessionId,
  killAllProviderInvocations,
} from '../chat/chat-orchestrator-service';

export type {
  ProviderInvocationHandle,
  ProviderInvocationRequest,
  ProviderIdentifier,
} from '../chat/chat-orchestrator-service';
export { killProviderInvocation } from '../chat/chat-orchestrator-service';
