import { singleton } from 'tsyringe';
import { trackChatResource } from '../core/chat-resource-registry';
import { reserveCodexHistoryHomeForLaunch } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import fs from 'fs';
import { prepareWindowsChildMeasurement } from './codex-pending-mcp-ownership';
import { createCodexNativeGuard } from './codex-native-hooks';
import { resumeClaudeCodeAdmission, stopClaudeCodeInvocationsForUpdate } from './claude-code-invocation';
import { PathManager } from '../../utils/path-manager';
import { buildPathEnv } from '../../utils/subprocess';
import {
  spawnCodexNativeInvocation,
  type CodexNativeInput,
  type NativeUserMailbox,
  type CodexNativeInvocationHandle,
  type CodexNativeInvocationOptions,
} from './codex-native-invocation';
import { createHash, randomUUID } from 'node:crypto';
import path from 'path';
import type { ProviderIdentifier, ProviderInvocationHandle, ProviderInvocationRequest } from '../chat/chat-orchestrator-service';

interface SpawnInvocationOptions {
  restoreColdResumeConfig?: () => void;
  provider: ProviderIdentifier;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  codexNative: {
    processDirectory?: string;
    taskRunIdentity?: ProviderInvocationRequest['taskRunIdentity'];
    onProtocolTiming?: CodexNativeInvocationOptions['onProtocolTiming'];
    sessionId: string;
    employeeId: string;
    input: CodexNativeInput;
    mailbox: NativeUserMailbox;
    onTurnCompleted?: () => Promise<void>;
    onHistoryBinding?: (threadId: string, rolloutPath?: string) => Promise<void>;
    resident?: boolean;
    assertResidentTurnAuthorized?: () => Promise<void>;
    canCloseResident?: () => Promise<boolean>;
  };
}

interface ResidentCodexOwner {
  employeeId: string; fingerprint: string; launchParts: Map<string, string>; handle: CodexNativeInvocationHandle;
  adopting?: boolean; retiring?: Promise<void>; threadId?: string;
  startedNewThread: boolean;
}

@singleton()
export class ProviderProcessManagerService {
  private readonly residentCodex = new Map<string, ResidentCodexOwner>();
  private readonly nativeInvocations = new Map<CodexNativeInvocationHandle, { sessionId: string; closed: Promise<void> }>();
  private stoppingForUpdate = false;
  // Resident turns can have a new handle for the same native process.
  private readonly updateStops = new Set<number>();

  // This only chooses the configuration to prepare. Admission still checks
  // the entire fingerprint, original thread and current authorization below.
  hasResidentDynamicTools(home: string, employeeId: string, threadId?: string | null): boolean {
    if (!threadId) return false;
    const owner = this.residentCodex.get(path.resolve(home));
    return !!owner && owner.startedNewThread && !owner.retiring && !owner.adopting &&
      owner.employeeId === employeeId && owner.threadId === threadId && owner.handle.canRetainNative();
  }

  requestedUpdateStop(pid: number | undefined): boolean {
    return pid !== undefined && this.updateStops.has(pid);
  }

  private assertProviderAdmission(): void {
    if (this.stoppingForUpdate) throw new Error('Desktop update is closing provider processes');
  }

  private spawnNative(options: CodexNativeInvocationOptions): CodexNativeInvocationHandle {
    this.assertProviderAdmission();
    let markClosed!: () => void;
    const closed = new Promise<void>(resolve => { markClosed = resolve; });
    const resourceId = `codex:${randomUUID()}`;
    const owner = {employeeId: options.employeeId, sessionId: options.sessionId};
    const handle = spawnCodexNativeInvocation({
      ...options,
      onNativeClosed: () => {
        this.nativeInvocations.delete(handle);
        trackChatResource('provider-process', resourceId, owner, true);
        markClosed();
        options.onNativeClosed?.();
      },
    });
    this.nativeInvocations.set(handle, { sessionId: options.sessionId, closed });
    trackChatResource('provider-process', resourceId, owner);
    return handle;
  }

  async waitForInitialNativeTurns(): Promise<void> {
    if (!this.nativeInvocations.size) return;
    let deadline: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all(Array.from(this.nativeInvocations.keys(), handle => handle.initialTurnSettled)),
        // Keep a stuck provider from holding an operator's quit indefinitely.
        new Promise<void>(resolve => { deadline = setTimeout(resolve, 3000); }),
      ]);
    } finally { clearTimeout(deadline); }
  }

  async stopForDesktopUpdate(checkpoint: () => void): Promise<void> {
    this.stoppingForUpdate = true;
    let deadline: NodeJS.Timeout | undefined;
    try {
      await this.waitForInitialNativeTurns();
      checkpoint();
      await Promise.race([
        Promise.all([
          ...Array.from(this.nativeInvocations, async ([handle, { sessionId, closed }]) => {
            console.info('[ProviderProcessManager] Requesting Codex SIGKILL for Desktop update', {
              sessionId,
              pid: handle.pid,
              senderPid: process.pid,
            });
            if (handle.pid) this.updateStops.add(handle.pid);
            await handle.kill('SIGKILL');
            await closed;
          }),
          stopClaudeCodeInvocationsForUpdate(),
        ]),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Provider process exit was not confirmed')), 5000);
        }),
      ]);
    } catch (error) {
      this.updateStops.clear();
      this.stoppingForUpdate = false;
      resumeClaudeCodeAdmission();
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  }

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

  /** Native composition only: retire this exact completed owner, never another chat. */
  async retireIdleNativeHistoryOwner(expected:{home:string;employeeId:string;threadId:string}):Promise<boolean> {
    if(!path.isAbsolute(expected.home))throw Error('Original native home required');
    const key=path.resolve(expected.home),owner=this.residentCodex.get(key);
    if(!owner)return false;
    if(owner.employeeId!==expected.employeeId || owner.threadId!==expected.threadId || owner.adopting ||
        !owner.handle.isResidentIdle?.())return false;
    await this.retireResident(key,owner);
    return true;
  }

  private async evictOtherIdle(keep: string): Promise<void> {
    // At most the most recently used idle customer chat remains resident. Active
    // work and a freshly admitted adopter retain their existing capacity rules.
    for (const [key, owner] of this.residentCodex) {
      if (key === keep || owner.adopting) continue;
      try {
        if (owner.retiring) await owner.retiring;
        else if (owner.handle.isResidentIdle?.()) await this.retireResident(key, owner);
      } catch {
        // This is housekeeping for a different chat. If its final ownership
        // check denies closure, it keeps the original process and registry entry.
      }
    }
  }

  async spawnInvocation(options: SpawnInvocationOptions): Promise<ProviderInvocationHandle> {
    this.assertProviderAdmission();
    const { provider, command, args, env, cwd, displayCommand, cleanupFn, terminateFn } = options;
    if (provider !== 'codex' || !options.codexNative) throw new Error('Only native Codex invocations are supported');

    if (options.codexNative) {
      prepareWindowsChildMeasurement();
      const { createCodexRuntimeTools } = await import('./codex-runtime-tools');
      // Each wait before the process exists is timed: a slow start used to show as one opaque gap.
      const timed = async <T>(stage: string, work: () => Promise<T>): Promise<T> => {
        const startedAt = Date.now();
        try { return await work(); }
        finally {
          try { options.codexNative.onProtocolTiming?.(stage, Date.now() - startedAt); }
          catch { /* Timing observation cannot change the launch. */ }
        }
      };
      const runtimeTools = await timed('runtime-tools', () => createCodexRuntimeTools(options.codexNative.employeeId, options.codexNative.sessionId, options.codexNative.taskRunIdentity,
        { nativeRead: env.AGLIT_CODEX_NATIVE_READ_ENABLED === '1' && env.AGLIT_CODEX_NATIVE_IO_ENABLED !== '1',
          ...(env.AGLIT_CODEX_IMAGE_GENERATION_ENABLED === '1' && env.AGLIT_NATIVE_CODEX_OAUTH !== '1' &&
            (env.AGLIT_MODEL_CONNECTION_ID === 'local:aglit-account-pool' ||
              /^local:team-pool:[a-f0-9]{32}$/.test(env.AGLIT_MODEL_CONNECTION_ID ?? ''))
            ? { managedImageModel: options.codexNative.input.turnModel?.model, managedImageConnection: env.AGLIT_MODEL_CONNECTION_ID } : {}) }));
      const guardStart = Date.now();
      const nativeOptions: CodexNativeInvocationOptions = {
        command, args, cwd, displayCommand, cleanupFn, terminateFn,
        env: { HOME: process.env.HOME ?? process.env.USERPROFILE, PATH: buildPathEnv(), ...env },
        ...options.codexNative,
        tools: runtimeTools,
        guard: createCodexNativeGuard(env, fs.realpathSync(PathManager.getNodeExecutablePath())),
      };
      const report = (stage: string, elapsed: number, detail?: string) => {
        try { options.codexNative.onProtocolTiming?.(stage, elapsed, detail); }
        catch { /* Timing observation cannot change the launch. */ }
      };
      report('native-guard', Date.now() - guardStart);
      if (!options.codexNative.resident) {
        const previousKey = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : null;
        const previous = previousKey ? this.residentCodex.get(previousKey) : undefined;
        if (previous) { await timed('previous-process-close', () => this.retireResident(previousKey!, previous)); }
        if (!previousKey) throw Error('Original Codex home required');
        const release = await timed('history-home-reserve', () => reserveCodexHistoryHomeForLaunch(previousKey));
        try { return this.spawnNative(nativeOptions); }
        catch (error) { release(); throw error; }
      }
      // A fresh caller resolves this tuple before the original per-chat process is selected.
      const home = env.CODEX_HOME;
      if (!home) throw new Error('Resident Codex requires its original scoped home');
      // Keep only digests for diagnostics. Never log settings, paths or environment values.
      const launchParts = new Map<string, string>();
      const fingerprintForLaunch = () => {
        const started = Date.now();
        const digest = createHash('sha256');
        const settings = {command, args, cwd, employeeId: options.codexNative.employeeId,
          sessionId: options.codexNative.sessionId, taskRunIdentity: nativeOptions.tools.nativeTaskBinding, guard: nativeOptions.guard,
          tools: nativeOptions.tools.definitions, managedImageModel: nativeOptions.tools.managedImageModel,
          developerInstructions: options.codexNative.input.developerInstructions,
          env: Object.entries(nativeOptions.env).sort(([a], [b]) => a.localeCompare(b))};
        digest.update(JSON.stringify(settings));
        for (const [key, value] of Object.entries(settings)) {
          launchParts.set(key, createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex'));
        }
        for (const name of ['config.toml', 'hooks.json', 'native-plugin.json', 'mcp-only-guard.cjs',
          'native-lifecycle.cjs', 'pending-native-mcp-stop.cjs', 'hooks/native-read-guard.cjs']) {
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
            launchParts.set(name, createHash('sha256').update(content).digest('hex'));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || name === 'config.toml') throw error;
            digest.update('absent');
            launchParts.set(name, 'absent');
          }
        }
        report('resident-fingerprint', Date.now() - started);
        return digest.digest('hex');
      };
      const key = path.resolve(home);
      let fingerprint = fingerprintForLaunch();
      let previous = this.residentCodex.get(key);
      if (previous?.retiring) { const retiring = previous.retiring; await timed('previous-process-close', () => retiring); previous = this.residentCodex.get(key); }
      if (previous) previous.adopting = true;
      try {
        void this.evictOtherIdle(key);
        nativeOptions.onResidentIdle = async () => {
          const owner = this.residentCodex.get(key);
          if (owner?.handle.canRetainNative() && !owner.adopting) await this.evictOtherIdle(key);
        };
        if (previous) {
          if (previous.employeeId === options.codexNative.employeeId && previous.fingerprint === fingerprint && previous.threadId === options.codexNative.input.resumeSessionId && previous.handle.canRetainNative()) {
            this.assertProviderAdmission();
            try {
              const reattaching = previous;
              const handle = await timed('resident-reattach', () => reattaching.handle.reattachNative(nativeOptions));
              this.assertProviderAdmission();
              previous.handle = handle;
              return handle;
            } catch (error) {
              this.assertProviderAdmission();
              await this.retireResident(key, previous);
              const known = ['Original native owner is not idle', 'Original idle native owner required',
                'Original native process identity changed', 'Native owner changed before next turn',
                'Changed developer policy requires a new native process', 'Cannot load the Codex command guard',
                'Codex command guard differs from the runtime-owned policy',
                'Cannot trust the Codex command guard', 'Codex command guard trust was not confirmed'];
              const reason = error instanceof Error && (known.includes(error.message) ||
                /^Codex command guard differs from the runtime-owned policy \((?:hook_count|command|handler|matcher|enabled|async|timeout|key|hash)(?:,(?:command|handler|matcher|enabled|async|timeout|key|hash))*\)$/.test(error.message))
                ? error.message : 'Original native guard could not be revalidated';
              const code = typeof (error as {code?: unknown})?.code === 'number'
                ? ` (RPC ${(error as {code: number}).code})` : '';
              throw new Error(`Original native owner could not be reattached: ${reason}${code}`);
            }
          }
          const stale = previous;
          const reasons = [...launchParts.keys()].filter(key => launchParts.get(key) !== stale.launchParts.get(key));
          if (stale.employeeId !== options.codexNative.employeeId) reasons.push('employee');
          if (stale.threadId !== options.codexNative.input.resumeSessionId) reasons.push('thread');
          report('resident-miss', 0, reasons.join(',') || 'unavailable');
          await timed('previous-process-close', () => this.retireResident(key, stale));
        }
      } finally { if (previous) previous.adopting = false; }
      // The original process may have exited or failed the full comparison.
      // A fresh thread/resume needs its MCP server and its own fingerprint.
      if (options.restoreColdResumeConfig) {
        options.restoreColdResumeConfig();
        fingerprint = fingerprintForLaunch();
      }
      let nativePid: number | undefined;
      const onHistoryBinding = nativeOptions.onHistoryBinding;
      nativeOptions.onHistoryBinding = async (threadId, rolloutPath) => {
        const owner = this.residentCodex.get(key);
        if (owner && owner.handle.pid === nativePid) owner.threadId = threadId;
        await onHistoryBinding?.(threadId, rolloutPath);
      };
      nativeOptions.onNativeClosed = () => {
        if (this.residentCodex.get(key)?.handle.pid === nativePid) this.residentCodex.delete(key);
      };
      const release = await timed('history-home-reserve', () => reserveCodexHistoryHomeForLaunch(home));
      let handle: CodexNativeInvocationHandle;
      try { handle = this.spawnNative(nativeOptions); }
      catch (error) { release(); throw error; }
      nativePid = handle.pid;
      this.residentCodex.set(key, {
        employeeId: options.codexNative.employeeId, fingerprint, launchParts, handle,
        startedNewThread: !options.codexNative.input.resumeSessionId,
      });

      return handle;
    }
    throw new Error('Only native Codex invocations are supported');
  }
}
