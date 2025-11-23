import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { singleton } from 'tsyringe';

import {
  addSubscriber,
  removeSubscriber,
  getActiveProviderInvocations,
  emitEventToProcess,
  killProcessBySessionId,
  ProviderIdentifier,
  ProviderInvocationHandle,
} from '../session/session-orchestrator-service';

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
  /**
   * When true, stdin should be closed immediately after optional payload writes.
   * This is used for non-interactive invocations even if the CLI doesn't have a --print flag.
   */
  closeStdinImmediately?: boolean;
}

@singleton()
export class ProviderInvocationService {
  private async retryWithDelay(attemptNumber: number): Promise<void> {
    const delay = attemptNumber * 500; // 500ms, 1000ms, 1500ms
    verboseLog(
      `[ProviderInvocationService] Waiting ${delay}ms before retry attempt ${attemptNumber}...`
    );
    return new Promise(resolve => setTimeout(resolve, delay));
  }

  spawnInvocation(options: SpawnInvocationOptions): ProviderInvocationHandle {
    const { provider, command, args, env, cwd, displayCommand, cleanupFn, terminateFn } = options;

    const MCP_CLIENT_TIMEOUT_REGEX = /MCP client .* failed to start/i;

    if (process.env.AGLIT_DEBUG_CLI === '1') {
      console.log(
        `[ProviderInvocationService] spawnInvocation -> provider=${provider}, command=${displayCommand}`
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
          `🎯 [ProviderInvocationService] stdout EventEmitter 'data' listener being attached for provider=${provider}`
        );
        stdoutListenerAttached = true;
        if (pendingStdoutChunks.length > 0) {
          const chunks = pendingStdoutChunks.splice(0);
          verboseLog(
            `[ProviderInvocationService] Flushing ${chunks.length} buffered stdout chunks (${chunks.reduce((sum, c) => sum + c.length, 0)} total bytes) to new listener`
          );
          setImmediate(() => {
            for (const chunk of chunks) {
              verboseLog(
                `[ProviderInvocationService] Emitting buffered chunk (${chunk.length} bytes) to new listener`
              );
              stdoutEmitter.emit('data', chunk);
            }
            verboseLog(
              `[ProviderInvocationService] Finished flushing ${chunks.length} buffered chunks`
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
        console.warn('⚠️ [ProviderInvocationService] Cleanup error:', error);
      }
    };

    verboseLog(`🚀 [ProviderInvocationService] Spawning child process for provider=${provider}`);
    verboseLog(`   Command: ${command}`);
    verboseLog(`   Args: ${args.join(' ')}`);
    verboseLog(`   CWD: ${cwd}`);

    // Add a small delay before spawning to avoid potential race conditions
    // This helps with intermittent MCP initialization failures
    const preSpawnDelay = parseInt(process.env.AGLIT_MCP_PRE_SPAWN_DELAY_MS || '100', 10);
    if (preSpawnDelay > 0) {
      verboseLog(
        `[ProviderInvocationService] Waiting ${preSpawnDelay}ms before spawn (AGLIT_MCP_PRE_SPAWN_DELAY_MS)`
      );
      const start = Date.now();
      while (Date.now() - start < preSpawnDelay) {
        // Busy wait for precise timing
      }
    }

    let child;
    try {
      // Note: spawn() uses streaming pipes so there's no maxBuffer limit like exec()
      // The pipes automatically handle backpressure, so we don't need to worry about buffer overflow
      const spawnOptions: Parameters<typeof spawn>[2] = {
        cwd,
        // IMPORTANT: Only pass specific env vars needed by the provider CLI
        // DO NOT spread process.env as it will leak ELECTRON_RUN_AS_NODE to Electron helper processes
        // causing them to crash with "bad option: --type=gpu-process" errors
        env: {
          // Keep PATH for command resolution
          PATH: process.env.PATH,
          // Keep HOME for config file resolution
          HOME: process.env.HOME,
          // Set ELECTRON_RUN_AS_NODE so provider CLIs run as Node.js scripts
          ELECTRON_RUN_AS_NODE: '1',
          // Add provider-specific env vars
          ...env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      };
      if (process.platform !== 'win32') {
        spawnOptions.detached = true;
      }
      child = spawn(command, args, spawnOptions);
    } catch (spawnError: any) {
      console.error(
        `❌ [ProviderInvocationService] FATAL: spawn() threw an error for provider=${provider}`,
        spawnError
      );
      throw new Error(
        `Failed to spawn ${provider} process: ${spawnError.message}. Command: ${command}, Args: ${args.join(' ')}`
      );
    }

    const pid = child.pid ?? undefined;
    if (!pid) {
      console.error(
        `❌ [ProviderInvocationService] FATAL: Child process spawned but has no PID for provider=${provider}. This usually means spawn failed silently.`
      );
      console.error(`   Command was: ${command}`);
      console.error(`   Args were: ${args.join(' ')}`);
    } else {
      verboseLog(
        `✅ [ProviderInvocationService] Child process spawned successfully for provider=${provider}, pid=${pid}`
      );
    }

    let write: ((chunk: string) => void) | undefined;
    let resize: ((dimensions: { cols: number; rows: number }) => void) | undefined;

    const hasStdinPayload =
      typeof options.stdinContent === 'string' && options.stdinContent.length > 0;
    const isNonInteractive =
      options.closeStdinImmediately || args.includes('--print') || hasStdinPayload;
    if (child.stdin && hasStdinPayload) {
      console.log(
        `🖼️  [ProviderInvocationService] Writing stdin content (${options.stdinContent!.length} bytes) to provider=${provider}, pid=${pid}`
      );
      console.log(
        `[ProviderInvocationService] Stdin preview (first 500 chars):`,
        options.stdinContent!.substring(0, 500)
      );
      try {
        child.stdin.write(options.stdinContent!);
        console.log(
          `✅ [ProviderInvocationService] Stdin content written successfully to provider=${provider}`
        );
      } catch (error) {
        console.error(`❌ [ProviderInvocationService] Failed to write stdin content:`, error);
      }
    }

    if (child.stdin && isNonInteractive) {
      console.log(
        `🔒 [ProviderInvocationService] Closing stdin for non-interactive provider=${provider} (isNonInteractive=${isNonInteractive})`
      );
      child.stdin.end();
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
                  '⚠️ [ProviderInvocationService] Failed to write stdio cursor reply:',
                  error
                );
              }
            }
          })
        : (_chunk: string | Buffer) => {};

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      verboseLog(
        `🎯 [ProviderInvocationService] Attached stdout listener for provider=${provider}`
      );

      child.stdout.on('data', (chunk: string | Buffer) => {
        respondToCursor(chunk);
        const payload = typeof chunk === 'string' ? chunk : chunk.toString();
        const preview = payload.length > 200 ? `${payload.slice(0, 200)}…` : payload;
        verboseLog(
          `[ProviderInvocationService][child.stdout:${provider}] Received ${payload.length} bytes:`,
          preview.replace(/\n/g, '\\n')
        );

        if (!stdoutListenerAttached) {
          pendingStdoutChunks.push(payload);
          verboseLog(
            `[ProviderInvocationService] Buffered stdout chunk (${payload.length} bytes) before listener attachment (${pendingStdoutChunks.length} total buffered)`
          );
          return;
        }
        verboseLog(
          `[ProviderInvocationService] Emitting stdout chunk (${payload.length} bytes) to ${stdoutEmitter.listenerCount('data')} listener(s)`
        );
        stdoutEmitter.emit('data', payload);
      });
    }

    let pendingTerminationTimeout: NodeJS.Timeout | null = null;

    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      verboseLog(
        `🎯 [ProviderInvocationService] Attached stderr listener for provider=${provider}`
      );

      child.stderr.on('data', (chunk: string | Buffer) => {
        const payload = chunk.toString();
        const preview = payload.length > 200 ? `${payload.slice(0, 200)}…` : payload;
        console.error(`[ProviderInvocationService][child.stderr:${provider}] ${preview}`);
        verboseLog(
          `[ProviderInvocationService][child.stderr:${provider}] Received ${payload.length} bytes:`,
          preview.replace(/\n/g, '\\n')
        );
        stderrEmitter.emit('data', payload);

        if (MCP_CLIENT_TIMEOUT_REGEX.test(payload)) {
          console.warn(
            `⚠️ [ProviderInvocationService] Detected MCP startup failure for provider=${provider}, pid=${pid}; terminating child process`
          );
          try {
            child.kill('SIGTERM');
          } catch (killError) {
            console.warn(
              `⚠️ [ProviderInvocationService] Failed to terminate child process ${pid} with SIGTERM:`,
              killError
            );
          }

          if (pendingTerminationTimeout) {
            clearTimeout(pendingTerminationTimeout);
          }
          pendingTerminationTimeout = setTimeout(() => {
            if (!child.killed) {
              try {
                child.kill('SIGKILL');
              } catch (forceError) {
                console.warn(
                  `⚠️ [ProviderInvocationService] Failed to force kill child process ${pid}:`,
                  forceError
                );
              }
            }
          }, 2000);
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
        `❌ [ProviderInvocationService] Child process error for provider=${provider}, pid=${pid}:`,
        error
      );
      stderrEmitter.emit('data', error.message);
      lastError = error;
      exitEmitter.emit('error', error);
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (typeof pendingTerminationTimeout !== 'undefined' && pendingTerminationTimeout) {
        clearTimeout(pendingTerminationTimeout);
        pendingTerminationTimeout = null;
      }
      console.log(
        `🛑 [ProviderInvocationService] Child process closed for provider=${provider}, pid=${pid}, code=${code}, signal=${signal}`
      );
      verboseLog(
        `🛑 [ProviderInvocationService] Child process closed for provider=${provider}, pid=${pid}, code=${code}, signal=${signal}`
      );
      lastExitInfo = { code, signal };
      exitEmitter.emit('exit', code, signal);
      stdoutEmitter.emit('close');
      stderrEmitter.emit('close');
      void cleanup();
    });

    const kill = (signal?: NodeJS.Signals) => {
      try {
        if (child.pid && process.platform !== 'win32') {
          try {
            process.kill(-child.pid, signal);
          } catch (groupError) {
            console.warn(
              `⚠️ [ProviderInvocationService] Failed to kill process group ${child.pid}:`,
              groupError
            );
            child.kill(signal);
          }
        } else {
          child.kill(signal);
        }
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationService] Failed to kill process:', error);
      }
      void terminateFn(signal);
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
          console.warn('⚠️ [ProviderInvocationService] Failed to write to process stdin:', error);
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
              `[ProviderInvocationService] Failed to respond to cursor probe (stdio):`,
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
} from '../session/session-orchestrator-service';

export type {
  ProviderInvocationHandle,
  ProviderInvocationRequest,
  ProviderIdentifier,
} from '../session/session-orchestrator-service';
export { killProviderInvocation } from '../session/session-orchestrator-service';
