import { nativeMemoryInstructions } from '@aglit-ai/runtime-api/provider/native-memory-guidance';
import { projectCodexResponse } from '@aglit-ai/runtime-api/provider/codex-response-stream';
import { formatUntrustedToolData } from '@aglit-ai/runtime-api/provider/prompt';
import { holdClosingCodexHistoryHome, releaseCodexHistoryHomeLaunch } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import { createCodexVoiceGateway, createCodexVoiceTranscript, codexVoiceMessage, codexVoiceFailureMessage } from '@aglit-ai/runtime-api/provider/codex-voice';
import type { CodexHistoryOwner } from '@aglit-ai/runtime-api/provider/codex-history';
import { SUPPORTED_REALTIME_VOICES } from '@aglit-ai/types';
import type { CodexRuntimeTools } from './codex-runtime-tools';
import { codexAmbientTurnContext, type CodexAmbientContext } from './codex-native-ambient-context';
import { createNativeCodexAccount, type NativeCodexTokens } from './codex-model-account';
import { CodexAdapter, codexTextInput, resolveCodexUserInput, submitCodexFollowUp } from '@aglit-ai/runtime-api/provider/codex-adapter';
import type { CodexTurnModelOptions } from '@aglit-ai/runtime-api/provider/codex-adapter';
import { ProviderRpc, type ProviderRpcMessage as RpcMessage } from '@aglit-ai/runtime-api/provider/rpc';
import { CODEX_LIFECYCLE_HOOK_FILENAME, drainCodexLifecycleHooks, writeCodexConnectorDecision, writeCodexLifecycleHook } from './codex-native-lifecycle-hooks';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import fs from 'fs';
import { scopedCodexHistoryRequest } from '@aglit-ai/runtime-api/provider/codex-scoped-history';
import path from 'path';

import { withWindowsHideSpawn } from '../../utils/subprocess';
import type { ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import type {
  PendingUserMessageEntry,
  NativeUserSubmissionBoundary,
} from '../chat/pending-user-message-service';
import type { CodexNativeGuard } from './codex-native-hooks';
import { codexNativeGuardManifest } from './codex-native-hooks';
import {
  beginCodexPendingMcpGeneration,
  type CodexPendingMcpGeneration,
} from './codex-pending-mcp-guard';
import { captureNativeMcpChildBinding } from './codex-pending-mcp-ownership';
import { resolveCodexNativeCommand } from './codex-native-command';
import { nativeUserHistory, NativeUserHistory } from './codex-native-user-history';
import { requestCodexUserInput } from './codex-native-user-input';
import { taskSessionLifecycle } from '../task/task-session-lifecycle';
import { admitCodexConnectorCall, validateMcpConfirmation } from './codex-connector-admission';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { codexRuntimeApprovalConfig } from '@aglit-ai/runtime-api/provider/approval-policy';
import { isNativeMailboxContinuation } from '../chat/native-mailbox-continuation';
import {
  readCustomerDevelopmentCodexAuthTokens,
  usesCustomerDevelopmentCodexAccount,
} from './customer-development-codex-account';

// Error-only launch metadata: never include arguments, environment or prompt content.
function nativeSpawnPathMetadata(value: string) {
  if (!path.isAbsolute(value) || value.length > 4096) {
    return { path: null, status: 'unsupported-path' };
  }
  const resolved = path.resolve(value);
  const root = path.parse(resolved).root;
  const parts = resolved.slice(root.length).split(path.sep).filter(Boolean);
  const components: Array<{ path: string; type?: string; code?: string }> = [];
  let current = root;
  for (const part of parts.slice(0, 64)) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      components.push({ path: current, type: stat.isDirectory() ? 'directory' :
        stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'file' : 'other' });
    } catch (error) {
      components.push({ path: current, code: typeof (error as NodeJS.ErrnoException)?.code === 'string'
        ? (error as NodeJS.ErrnoException).code : 'unknown' });
      break;
    }
  }
  return { path: resolved, components, truncated: parts.length > 64 };
}

export interface NativeUserMailbox {
  subscribeNativeUserEntries?(sessionId: string, changed: () => void, failed: (error: Error) => void): () => void;
  peekNativeUserEntries(sessionId: string): PendingUserMessageEntry[];
  acknowledgeNativeUserEntry(sessionId: string, key: string, message: string): void;
  registerNativeUserDelivery?(sessionId: string): void;
  recordNativeUserSubmission?(
    sessionId: string,
    key: string,
    message: string,
    boundary: NativeUserSubmissionBoundary
  ): boolean;
}
export interface CodexNativeInput {
  ambientContext?: CodexAmbientContext;
  turnModel?: CodexTurnModelOptions;
  coldDeveloperInstructions?: string;
  prompt: string;
  clientUserMessageId?: string;
  resumeSessionId?: string | null;
  resumeRolloutPath?: string;
  nativeModelProvider?: string;
  deviceNativeExecution?: boolean;
  developerInstructions?: string;
  imagePath?: string;
}
type NativeStartupDiagnostics = {
  childPid: number | null;
  stdoutChars: number;
  stderrChars: number;
  stdoutLines: number;
  bufferedStdoutChars: number;
  stdinDestroyed: boolean;
  childClosed: boolean;
};

const activeNativeConversations = new Map<string, CodexNativeConversation>();
const pendingNativeVoiceOffers = new Map<string, { employeeId: string; callId: string; abort: AbortController }>();
/** Only the tool's current admitted native owner can lend its account transport. */
export async function synthesizeOwnedCodexSpeech(options: {
  sessionId: string; employeeId: string; text: string; voice: string; signal: AbortSignal;
}) {
  const owner = activeNativeConversations.get(options.sessionId);
  if (!owner) throw Error('Native speech owner unavailable');
  return owner.synthesizeDeviceSpeech(options);
}
export function hasOwnedCodexHistoryOwner(sessionId: string, employeeId: string, home: string): boolean {
  const owner = activeNativeConversations.get(sessionId);
  if (!owner) return false;
  owner.assertHistoryOwner(employeeId, home);
  return true;
}
type NativeHistoryScope = Pick<CodexHistoryOwner,
  'originalDeviceId' | 'employeeId' | 'agentName' | 'accountNamespace' | 'originalCodexHome'>;

/** Backend authority supplies this scope; saved bindings and HTTP selectors cannot admit a lease. */
export async function acquireOwnedCodexHistoryLease(options: {
  sessionId: string;
  authorize(): Promise<NativeHistoryScope>;
}): Promise<CodexHistoryOwner> {
  const scope = Object.freeze({ ...await options.authorize() });
  const owner = activeNativeConversations.get(options.sessionId);
  if (!owner || ['originalDeviceId', 'employeeId', 'agentName', 'accountNamespace', 'originalCodexHome']
      .some(key => typeof scope[key as keyof NativeHistoryScope] !== 'string' || !scope[key as keyof NativeHistoryScope].trim()))
    throw new Error('Original native history owner unavailable');
  const assertCurrent = async () => {
    const current = await options.authorize();
    if (activeNativeConversations.get(options.sessionId) !== owner ||
        Object.keys(scope).some(key => current[key as keyof NativeHistoryScope] !== scope[key as keyof NativeHistoryScope]))
      throw new Error('Native history authority changed');
    owner.assertHistoryOwner(scope.employeeId, scope.originalCodexHome);
  };
  await assertCurrent();
  const readScoped = scopedCodexHistoryRequest((method, params) => owner.readHistory(method, params), scope.originalCodexHome);
  return Object.freeze({ ...scope, assertCurrent,
    request: async (method: string, params: Record<string, unknown>) => {
      if (!['thread/list', 'thread/read', 'thread/turns/list', 'thread/items/list', 'thread/timeline/list'].includes(method))
        throw new Error('Native history lease is readonly');
      await assertCurrent();
      const result = await readScoped(method, params);
      await assertCurrent();
      return result;
    },
  });
}
export interface ActiveCustomerNativeCatalog {
  sessionId: string; invocationId: string; threadId: string; codexHome: string;
  executableSha256: string; server: 'cua_repl'; available: boolean; tools: string[];
}
/** Native guest composition only; the caller must use its consolidated SDK session authority. */
export async function inspectActiveCustomerCodexNativeRuntime(
  sessionId: string, assertAuthorized: () => Promise<void>
): Promise<ActiveCustomerNativeCatalog> {
  if (process.env.AGLIT_LOCAL_GUEST !== '1' || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId))
    throw new Error('Actual customer guest native session required');
  await assertAuthorized();
  const conversation = activeNativeConversations.get(sessionId);
  if (!conversation) throw new Error('Start a Codex chat in this VM before validating native tools');
  const result = await conversation.inspectNativeCatalog();
  await assertAuthorized();
  if (activeNativeConversations.get(sessionId) !== conversation)
    throw new Error('Actual native invocation changed during inspection');
  return result;
}

type NativeVoicePreparation = {
  employeeId: string;
  abort: AbortController;
  ready: Promise<boolean>;
};
const nativeVoicePreparations = new Map<string, NativeVoicePreparation>();

async function waitForNativeVoiceOwner(sessionId: string, signal: AbortSignal, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let owner = activeNativeConversations.get(sessionId);
  while (!owner && !signal.aborted && Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 100));
    owner = activeNativeConversations.get(sessionId);
  }
  return signal.aborted ? undefined : owner;
}

/** Begin only after the caller verifies a newly created chat's persisted scope. */
export function prepareNewNativeVoiceOwner(
  sessionId: string,
  employeeId: string,
  prepare: (signal: AbortSignal) => Promise<boolean>
): void {
  if (activeNativeConversations.has(sessionId) || nativeVoicePreparations.has(sessionId) ||
      nativeVoicePreparations.size >= 8) return;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  timer.unref();
  const preparation: NativeVoicePreparation = {
    employeeId,
    abort,
    ready: Promise.resolve().then(async () => {
      if (!await prepare(abort.signal)) return false;
      // Provider dispatch can acknowledge before Codex finishes opening its
      // thread. Offers arriving in that window must still join this launch.
      return Boolean(await waitForNativeVoiceOwner(sessionId, abort.signal));
    }).catch(() => false).finally(() => {
      clearTimeout(timer);
      if (nativeVoicePreparations.get(sessionId) === preparation) nativeVoicePreparations.delete(sessionId);
    }),
  };
  nativeVoicePreparations.set(sessionId, preparation);
}

/** The existing native owner handles voice; HTTP callers must supply their admitted chat scope. */
export async function answerOwnedCodexVoice(options: {
  sessionId: string; employeeId: string; input: { callId: string; sdp: string; voice: string };
  assertAuthorized(): Promise<void>;
  signal?: AbortSignal;
  /** Resume the same admitted thread through normal provider dispatch, without user input. */
  prepareOwner?(signal: AbortSignal): Promise<boolean>;
}): Promise<{ sdp: string }> {
  await options.assertAuthorized();
  if (options.signal?.aborted) throw new Error('Voice start was cancelled');
  if (pendingNativeVoiceOffers.has(options.sessionId) || pendingNativeVoiceOffers.size >= 8)
    throw new Error('A native voice offer is already pending');
  const pending = { employeeId: options.employeeId, callId: options.input.callId, abort: new AbortController() };
  pendingNativeVoiceOffers.set(options.sessionId, pending);
  let owner: CodexNativeConversation | undefined;
  const preparation = nativeVoicePreparations.get(options.sessionId);
  const admittedPreparation = preparation?.employeeId === options.employeeId ? preparation : undefined;
  let starting = false;
  const cancel = () => {
    pending.abort.abort();
    if (admittedPreparation && nativeVoicePreparations.get(options.sessionId) === admittedPreparation) {
      admittedPreparation.abort.abort();
    }
    if (starting) void owner?.stopVoice(options.employeeId, options.input.callId).catch(() => {});
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) cancel();
  try {
    // A text owner may still be closing. Wait briefly for its natural retirement;
    // do not stop or replace a live owner to start a voice call.
    const transitionDeadline = Date.now() + 3_000;
    let current = activeNativeConversations.get(options.sessionId);
    while (current && !current.isReadyForVoice(options.employeeId) &&
        !pending.abort.signal.aborted && Date.now() < transitionDeadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 100));
      current = activeNativeConversations.get(options.sessionId);
    }
    if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
    if (!current && options.prepareOwner) {
      await options.assertAuthorized();
      if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
      const prepared = await admittedPreparation?.ready;
      if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
      if (admittedPreparation?.abort.signal.aborted && !activeNativeConversations.has(options.sessionId))
        throw new Error('Native Voice preparation timed out');
      if (!prepared && !activeNativeConversations.has(options.sessionId) &&
          !await options.prepareOwner(pending.abort.signal))
        throw new Error('The native chat owner is not ready for Voice');
    }
    // Cold Codex startup can still be opening its thread after dispatch returns.
    // This wait remains bounded by the caller and the relay's offer deadline.
    owner = await waitForNativeVoiceOwner(options.sessionId, pending.abort.signal, 30_000);
    if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
    if (!owner) throw new Error('The native chat owner is not ready for Voice');
    await options.assertAuthorized();
    if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
    starting = true;
    const answer = await owner.startVoice(options.employeeId, options.input, options.assertAuthorized);
    if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
    await options.assertAuthorized();
    if (activeNativeConversations.get(options.sessionId) !== owner)
      throw new Error('The original native chat owner changed');
    return answer;
  } catch (error) {
    if (starting) await owner?.stopVoice(options.employeeId, options.input.callId);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    if (pendingNativeVoiceOffers.get(options.sessionId) === pending) pendingNativeVoiceOffers.delete(options.sessionId);
  }
}
export async function stopOwnedCodexVoice(options: {
  sessionId: string; employeeId: string; callId: string; assertAuthorized(): Promise<void>;
}): Promise<void> {
  await options.assertAuthorized();
  const pending = pendingNativeVoiceOffers.get(options.sessionId);
  if (pending?.employeeId === options.employeeId && pending.callId === options.callId) {
    pending.abort.abort();
    const preparation = nativeVoicePreparations.get(options.sessionId);
    if (preparation?.employeeId === options.employeeId) preparation.abort.abort();
  }
  await activeNativeConversations.get(options.sessionId)?.stopVoice(options.employeeId, options.callId);
}

/** In-memory original-process proof only; identifiers never grant dispatch authority. */
export function isOwnedResidentCodexProcess(sessionId: string, employeeId: string, pid: number, idleOnly = false): boolean {
  const original = activeNativeConversations.get(sessionId);
  return Boolean(original?.ownsProcess(employeeId, pid) && (!idleOnly || original.canRetain()));
}

/** Preserve only the original process's evidence queue, never a credential or caller grant. */
export function idleResidentCodexHookGeneration(sessionId: string, employeeId: string, home: string): string | null {
  return activeNativeConversations.get(sessionId)?.hookGeneration(employeeId, home) ?? null;
}

/** Internal stop coordination uses the live native item lifecycle, not transcript logs. */
export async function waitForCodexToolBoundary(sessionId: string, timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    const conversation = activeNativeConversations.get(sessionId);
    if (!conversation) return false;
    if (conversation.atToolBoundary()) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  return false;
}

/** Codex's native conversation protocol owns user input, independently of tool execution. */
export class CodexNativeConversation {
  private readonly harness = new CodexAdapter((method, params) => this.request(method, params));
  private developmentAccountId: string | null = null;
  private ambientContextSupported = false;
  private coldFallback = false;
  private startupObservedAt = performance.now();
    private readonly rpc = new ProviderRpc(message => this.options.write(message));
  private threadId: string | null = null;
  private rolloutPath: string | null = null;
  private turnId: string | null = null;
  private turnSubmittedAt: number | undefined;
  private sending = false;
  private submitted = new Map<string, string>();
  private reconciled = new Map<string, string>();
  private lifecycleWrite: Promise<unknown> = Promise.resolve();
  private lifecycleTurnId: string | null = null;
  private hookChanges: fs.FSWatcher | null = null;
  private mailboxChanges: (() => void) | null = null;
  private hookDirty = true;
  private scheduledNativeChanges: NodeJS.Immediate | null = null;

  private stopWatchingNativeChanges(): void {
    this.hookChanges?.close(); this.hookChanges = null;
    this.mailboxChanges?.(); this.mailboxChanges = null;
    if (this.scheduledNativeChanges) clearImmediate(this.scheduledNativeChanges);
    this.scheduledNativeChanges = null;
  }

  private watchNativeChanges(): void {
    this.stopWatchingNativeChanges();
    const changed = () => {
      if (this.stopped || this.scheduledNativeChanges) return;
      this.scheduledNativeChanges = setImmediate(() => {
        this.scheduledNativeChanges = null;
        try { this.drainLifecycleHooks(); } catch (error) { this.fail(error); return; }
        void this.deliverFollowUps();
      });
    };
    this.mailboxChanges = this.options.mailbox.subscribeNativeUserEntries?.(
      this.options.sessionId, changed, error => this.fail(error)
    ) ?? null;
    if (this.options.guard) this.hookChanges = fs.watch(
      this.options.guard.lifecycleDirectory, { persistent: false }, (_event, name) => {
        if (name === null || String(name).endsWith('.json')) { this.hookDirty = true; changed(); }
      }
    ).on('error', error => this.fail(error));
    // Subscribe before the initial reconciliation so enqueue/receipt arrivals cannot be lost.
    this.hookDirty = true;
    changed();
  }

  private persistLifecycle(action: 'begin' | 'set', turnId: string, state?: string): void {
    const now = Date.now();
    this.lifecycleWrite = this.lifecycleWrite.then(() => taskSessionLifecycle(action, {
      employeeId: this.options.employeeId, sessionId: this.options.sessionId,
      turnId, source: 'codex', state, now,
    }));
    void this.lifecycleWrite.catch(error => this.fail(error));
  }
  private usage: Record<string, number> | undefined;
  private stopped = false;
  private idle = false;
  private closing = false;
  private reattachmentPending = false;
  private historyAbort = new AbortController();
  private readonly toolsAbort = new AbortController();
  private pendingMcpCalls = new Set<string>();
  private readonly nativeQuestions = new Map<string, { itemId: string; turnId: string; pendingId: string; controller: AbortController; resolved: boolean }>();
  private readonly connectorToolPolicies = new Map<string, { readOnly: boolean; destructive: boolean }>();
  private readonly connectorAdmissions = new Map<string, { threadId: string; turnId: string; name: string; args: unknown }>();
  private readonly nativeVoiceListeners = new Set<(message: RpcMessage) => void>();
  private voice: ReturnType<typeof createCodexVoiceGateway> | undefined;
  private voiceLease = false;
  private voiceCallId: string | undefined;
  private voiceTranscript: ReturnType<typeof createCodexVoiceTranscript> | undefined;
  private voiceTurn = false;
  private voiceBroker: typeof import('../chat/chat-orchestrator-service') | undefined;
  private voiceAuthorityTimer: NodeJS.Timeout | undefined;
  private pendingMcpGeneration: CodexPendingMcpGeneration | null = null;
  private readonly invocationId = randomUUID();
  private nativeChild: Awaited<ReturnType<typeof captureNativeMcpChildBinding>> = null;
  private nativeChildIsLive?: () => boolean;
  private completedTurns = new Set<string>();
  private completingTurn = false;
  private waitingForNativeGoal = false;
  private pendingTurnCompletion = false;

  constructor(
    private readonly options: {
      sessionId: string;
      employeeId: string;
      codexHome?: string;
      historyHome?: string;
      modelConnectionApiKey?: string;
      nativeAccount?: { tokens(): Promise<NativeCodexTokens> };
      cwd?: string;
      guard?: CodexNativeGuard;
      nativeControlEnabled?: boolean;
      nativeMemoryTools?: boolean;
      input: CodexNativeInput;
      mailbox: NativeUserMailbox;
      tools: CodexRuntimeTools;
      history?: NativeUserHistory;
      write: (message: RpcMessage) => void;
      emit: (event: Record<string, unknown>) => void;
      finish: (failed: boolean) => void;
      onTurnCompleted?: () => Promise<void>;
      onHistoryBinding?: (threadId: string, rolloutPath?: string) => Promise<void>;
      resident?: boolean;
      beforeTurnSubmission?: () => Promise<void>;
      memoryTemplate?: { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; ownerBinding: string };
      startupDiagnostics?: () => NativeStartupDiagnostics;
      protocolTiming?: (method: string, elapsedMs: number) => void;
      mcpStartupTiming?: (status: string, elapsedMs: number) => void;
    }
  ) {}

  private reportProtocolTiming(stage: string, elapsedMs: number): void {
    try { this.options.protocolTiming?.(stage, elapsedMs); }
    catch { /* Timing observation cannot change native delivery. */ }
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (this.stopped) return Promise.reject(new Error('Native conversation closed'));
    const startedAt = performance.now();
    if (method === 'turn/start') {
      this.turnSubmittedAt = startedAt;
      this.reportProtocolTiming('turn-submit', 0);
    }
    // Preserve native startup deadlines and platform timing observation.
    return this.rpc.request(method, params, {
      timeoutMs: timeoutMs ?? (method === 'initialize' || method === 'thread/resume' ? 120_000 : 30_000),
      timeoutMessage: 'Codex native request timed out: ' + method,
    }).finally(() => {
      this.reportProtocolTiming(method, Math.round(performance.now() - startedAt));
    });
  }

  async start(): Promise<void> {
    if (this.stopped) return;
    try {
      this.persistPendingMcpCalls();
      const initialized = await this.request('initialize', {
        clientInfo: { name: 'aglit_native_conversation', version: '1' },
        capabilities: { experimentalApi: true },
      });
      this.ambientContextSupported = typeof initialized?.userAgent === 'string' && initialized.userAgent.length <= 1024 &&
        /^[A-Za-z0-9._-]+\/(?:0\.155\.0|0\.155\.1|0\.159\.2|0\.166\.0)(?:\s|$)/.test(initialized.userAgent);
      this.options.write({ method: 'initialized', params: {} });
      if (this.options.resident && !this.ambientContextSupported) {
        // Compatibility qualifies the optimization, never the user's model access.
        this.options.resident = false;
        this.coldFallback = true;
        this.options.input = {...this.options.input, ambientContext: undefined,
          developerInstructions: this.options.input.coldDeveloperInstructions ?? this.options.input.developerInstructions};
      }
      if (this.options.nativeAccount || usesCustomerDevelopmentCodexAccount()) {
        await this.installAccountTokens();
      }
      if (this.options.modelConnectionApiKey) {
        const login = await this.request('account/login/start', { type: 'apiKey', apiKey: this.options.modelConnectionApiKey });
        if (login?.type !== 'apiKey') throw new Error('Original model broker login failed');
      }
      await this.prepareGuard();
      if (this.options.nativeControlEnabled) {
        if (!this.options.codexHome) throw new Error('Native plugin requires its scoped provider home');
        const receipt = JSON.parse(fs.readFileSync(path.join(this.options.codexHome, 'native-plugin.json'), 'utf8'));
        const marketplace = path.join(this.options.codexHome, 'aglit-native-browser-local', 'marketplace', '.agents', 'plugins', 'marketplace.json');
        const customerMarketplace = path.join(this.options.codexHome, 'aglit-native-browser-relay', 'marketplace', '.agents', 'plugins', 'marketplace.json');
        if (![marketplace, customerMarketplace].includes(receipt.marketplacePath)) throw new Error('Native plugin is outside this invocation');
        const installed = await this.request('plugin/install', { marketplacePath: receipt.marketplacePath, pluginName: 'unified-computer-use' });
        if (!Array.isArray(installed.appsNeedingAuth) || installed.appsNeedingAuth.length) {
          throw new Error('Native browser plugin requested unexpected account authentication');
        }
      }
      const resumed = Boolean(this.options.input.resumeSessionId);
      const response = await this.harness.openThread({
        threadId: this.options.input.resumeSessionId,
        start: { approvalPolicy: 'never', config: codexRuntimeApprovalConfig(), ...(this.options.nativeAccount ? { modelProvider: 'openai' } : {}), experimentalRawEvents: true, dynamicTools: this.options.tools.definitions, ...(this.coldFallback || this.options.nativeMemoryTools ? { developerInstructions: this.options.input.developerInstructions } : {}) },
        resume: {
          approvalPolicy: 'never', config: codexRuntimeApprovalConfig(),
          ...(this.options.nativeAccount ? { modelProvider: 'openai' } : {}),
          ...(this.options.input.resumeRolloutPath ? { path: this.options.input.resumeRolloutPath } : {}),
          ...(this.options.input.developerInstructions !== undefined
            ? { developerInstructions: this.options.input.developerInstructions }
            : {}),
        },
      });
      this.threadId = response.thread.id;
      this.reportProtocolTiming('thread-ready', 0);
      activeNativeConversations.set(this.options.sessionId, this);
      releaseCodexHistoryHomeLaunch(this.options.codexHome);
      this.pendingMcpGeneration?.bindThread(this.threadId!);
      this.rolloutPath = response.thread.path ?? null;
      await this.options.onHistoryBinding?.(this.threadId!, this.rolloutPath ?? undefined);
      this.emit({ type: 'thread.started', thread_id: this.threadId });
      if (this.rolloutPath) this.emit({ type: 'native.history_binding', threadId: this.threadId, rolloutPath: this.rolloutPath, originalCodexHome: this.options.historyHome });
      this.options.mailbox.registerNativeUserDelivery?.(this.options.sessionId);
      // Recover the crash window between native persistence and outbox acknowledgement.
      // Compare both identity and full content; matching a preview is never delivery.
      for (const turn of response.thread.turns ?? []) {
        for (const item of turn.items ?? []) this.confirmUserItem(item);
      }
      if (resumed) await this.reconcilePendingUserHistory();
      else
        for (const entry of this.options.mailbox.peekNativeUserEntries(this.options.sessionId)) {
          if (entry.nativeDelivery?.state === 'submitted')
            throw new Error('Pending native user input belongs to a different thread');
          this.reconciled.set(entry.idempotencyKey!, entry.message);
        }
      // Original device threads retain their persisted dynamic catalogue. Their
      // current schema/control path is the private Aglit MCP, never a fork or replay.
      if (this.options.input.deviceNativeExecution) {
        const status = await this.request('mcpServerStatus/list', { threadId: this.threadId, serverName: 'aglit' }, 120_000);
        const server = status?.data?.find((entry: any) => entry?.name === 'aglit');
        const tools = server?.tools && typeof server.tools === 'object' && !Array.isArray(server.tools)
          ? Object.values(server.tools) as Array<{ inputSchema?: unknown }> : [];
        if (!server || server.error || server.toolsError || server.runtimeStatus && server.runtimeStatus !== 'connected' || !tools.length || tools.some(tool =>
          !tool?.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)))
          throw new Error('Aglit MCP attachment failed: ' + JSON.stringify({ statusKeys: Object.keys(status ?? {}), serverKeys: Object.keys(server ?? {}), runtimeStatus: server?.runtimeStatus, toolCount: tools.length, error: server?.error, toolsError: server?.toolsError }));
      }
      // Read annotations from the actual native server, never from a tool caller.
      // A missing catalogue retains the shared policy's approval-required fallback.
      try {
        const status = await this.request('mcpServerStatus/list', { threadId: this.threadId, serverName: 'codex_apps' }, 10_000);
        const server = status?.data?.find((entry: any) => entry?.name === 'codex_apps');
        for (const [key, tool] of Object.entries(server?.tools ?? {}) as Array<[string, any]>) {
          const name = typeof tool?.name === 'string' ? tool.name : key;
          const fullName = name.startsWith('mcp__codex_apps__') ? name : `mcp__codex_apps__${name}`;
          this.connectorToolPolicies.set(fullName, {
            readOnly: tool?.annotations?.readOnlyHint === true,
            destructive: tool?.annotations?.destructiveHint === true,
          });
        }
      } catch { /* Unknown connector tools require runtime approval. */ }
      await this.startInputTurn(resumed, Boolean(this.options.nativeAccount));
    } catch (error) {
      this.fail(error);
    }
  }

  retainsNativeProcess(): boolean { return this.options.resident === true; }

  isResidentIdle(): boolean {
    return this.options.resident === true && this.idle && !this.stopped && !this.voiceLease && !this.deviceSpeechActive &&
      this.nativeChildIsLive?.() === true && !this.turnId && !this.sending &&
      !this.pendingMcpCalls.size && !this.nativeQuestions.size && this.rpc.pendingCount === 0;
  }

  canRetain(): boolean { return !this.closing && this.isResidentIdle(); }

  private emit(event: Record<string, any>): void {
    if (!this.voiceTurn) { this.options.emit(event); return; }
    // The original native log remains authoritative. Publish its live projection
    // through the existing scoped stream, without restarting the request engine.
    const events: Record<string, unknown>[] = [];
    const message = event.message, params = message?.params;
    if (event.type === 'turn.started') events.push({ type: 'message_stream_start' });
    else if (event.type === 'native.response') {
      for (const response of projectCodexResponse(message)) {
        if (response.type === 'text_delta') {
          events.push({ type: 'text_delta', delta: response.delta, id: response.id });
          continue;
        }
        const reasoning = response.type === 'reasoning';
        events.push({ type: 'message_added', message: { id: response.id, role: 'assistant', content: response.text,
          sessionId: this.options.sessionId, timestamp: new Date().toISOString(), finalized: true,
          messageType: reasoning ? 'thought' : 'message', ...(reasoning ? { isReasoning: true } : {}),
          metadata: { nativeThreadId: params.threadId, nativeTurnId: params.turnId, nativeItemId: response.id } } });
      }
      // User speech is projected from native realtime items. The backing turn's
      // delegation envelope is internal input, not a second user card.
    }
    else if (event.type === 'turn.completed') {
      this.voiceBroker!.setOwnedNativeVoiceTurnState(this.options.sessionId, this.options.employeeId, this.nativeChild!.childPid, false);
      events.push({ type: 'message_stream_end' }, { type: 'history_refresh' }, { type: 'session_finalized' });
    }
    else if (event.type === 'turn.failed') events.push({ type: 'provider_error', message: 'Native voice turn failed.' });
    if (!events.length) return;
    if (this.stopped || activeNativeConversations.get(this.options.sessionId) !== this) return;
    for (const value of events)
      this.voiceBroker?.emitEventToSession(this.options.sessionId, value, this.options.employeeId);
  }

  beginResidentClose(): void {
    if (this.voiceLease) throw new Error('The original native voice call is still active');
    if (this.stopped) return;
    if (!this.isResidentIdle()) throw new Error('Active native work cannot be evicted');
    this.closing = true;
  }

  async reattach(input: CodexNativeInput): Promise<void> {
    if (!this.canRetain() || !this.nativeChild || !this.threadId ||
        input.resumeSessionId !== this.threadId) throw new Error('Original idle native owner required');
    this.startupObservedAt = performance.now();
    const current = await captureNativeMcpChildBinding(this.nativeChild.childPid, this.nativeChild.executablePath);
    if (!current || JSON.stringify(current) !== JSON.stringify(this.nativeChild) || !this.isResidentIdle())
      throw new Error('Original native process identity changed');
    await this.prepareGuard();
    if (!this.isResidentIdle()) throw new Error('Native owner changed before next turn');
    if (input.developerInstructions !== this.options.input.developerInstructions)
      throw new Error('Changed developer policy requires a new native process');
    const pendingKeys = new Set(this.options.mailbox.peekNativeUserEntries(this.options.sessionId).map(entry => entry.idempotencyKey));
    for (const key of this.reconciled.keys()) if (!pendingKeys.has(key)) this.reconciled.delete(key);
    for (const key of this.submitted.keys()) if (!pendingKeys.has(key)) this.submitted.delete(key);
    this.options.input = input;
    this.idle = false;
    this.usage = undefined;
    this.reattachmentPending = true;
  }

  async activateReattachment(): Promise<void> {
    if (!this.reattachmentPending || this.stopped || !this.nativeChildIsLive?.())
      throw new Error('Original reattached native owner required');
    this.reattachmentPending = false;
    await this.startInputTurn(true);
  }

  hookGeneration(employeeId: string, home: string): string | null {
    if (!this.canRetain() || this.options.employeeId !== employeeId ||
        this.options.codexHome !== home || !this.options.guard) return null;
    const generation = path.basename(this.options.guard.lifecycleDirectory);
    return /^[a-f0-9-]{36}$/.test(generation) ? generation : null;
  }

  ownsProcess(employeeId: string, pid: number): boolean {
    return !this.stopped && this.options.employeeId === employeeId &&
      this.nativeChild?.childPid === pid && this.nativeChildIsLive?.() === true;
  }

  private async installAccountTokens(): Promise<void> {
    const readTokens = () => this.options.nativeAccount
      ? this.options.nativeAccount.tokens()
      : readCustomerDevelopmentCodexAuthTokens(this.options.sessionId);
    let tokens: NativeCodexTokens;
    try {
      tokens = await readTokens();
    } catch {
      await delay(500);
      if (this.stopped) throw new Error('Native conversation closed');
      tokens = await readTokens().catch(() => {
        throw new Error('The selected Codex account is unavailable. Reconnect it in AI Models, then retry.');
      });
    }
    if (this.developmentAccountId && this.developmentAccountId !== tokens.chatgptAccountId)
      throw new Error('Selected Codex account changed');
    // Authentication payloads and raw RPC errors can contain credentials.
    const login = await this.request('account/login/start', { type: 'chatgptAuthTokens', ...tokens })
      .catch(() => { throw new Error('Codex app server rejected the selected account token'); });
    if (login?.type !== 'chatgptAuthTokens')
      throw new Error('Codex app server did not accept token authentication');
    this.developmentAccountId = tokens.chatgptAccountId;
  }

  private async startInputTurn(resumed: boolean, accountAlreadyInstalled = false): Promise<void> {
    await import('./codex-idle-memory').then(({ cancelIdleCodexMemory }) => cancelIdleCodexMemory(this.options.historyHome));
      await this.options.beforeTurnSubmission?.();
      if (this.options.nativeAccount && !accountAlreadyInstalled) await this.installAccountTokens();
      if (this.stopped || this.options.resident && !this.nativeChildIsLive?.()) throw new Error('Original native owner closed before turn admission');
      if (
        resumed &&
        isNativeMailboxContinuation(this.options.input.prompt) &&
        !this.options.input.imagePath &&
        this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length
      ) {
        // The resumed prompt is a continuation trigger. Let the oldest pending
        // request start inference instead of racing a generic continuation turn.
        // Reuse the durable before-send boundary and exact confirmation protocol.
        await this.deliverFollowUps();
        if (this.stopped) return;
        if (!this.turnId) throw new Error('Pending native user input did not start a turn');
      } else if (this.options.input.prompt || this.options.input.imagePath) {
        // Initial requests and explicit image input still need their own prompt.
        const input: any[] = [codexTextInput(this.options.input.prompt)];
        if (this.options.input.imagePath) {
          input.push({ type: 'localImage', path: this.options.input.imagePath });
        }
        const started = await this.harness.submit({
          threadId: this.threadId!,
          input,
          clientUserMessageId: this.options.input.clientUserMessageId,
          ...this.options.input.turnModel,
          ...codexAmbientTurnContext(this.options.input.ambientContext),
        });
        this.turnId = started.turn.id;
      }
      if (!this.options.input.prompt && !this.options.input.imagePath && !this.turnId &&
          this.options.resident && !this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length) {
        // Empty-input Voice preparation opens the original thread, then parks
        // its registered owner without submitting a fictitious native turn.
        this.pendingTurnCompletion = true;
        await this.completeTurn();
        return;
      }
      this.watchNativeChanges();
      await this.deliverFollowUps();
  }

  private async reconcilePendingUserHistory(): Promise<void> {
    // Snapshot only uncertain deliveries. Newly queued input cannot have appeared
    // in native history, and must never cause a historical scan.
    const entries = this.options.mailbox
      .peekNativeUserEntries(this.options.sessionId)
      .filter(
        entry =>
          entry.nativeDelivery?.state !== 'unsubmitted' &&
          !this.submitted.has(entry.idempotencyKey!) &&
          this.reconciled.get(entry.idempotencyKey!) !== entry.message
      );
    const scopes = new Map<
      string,
      { boundary?: NativeUserSubmissionBoundary; entries: PendingUserMessageEntry[] }
    >();
    for (const entry of entries) {
      const boundary =
        entry.nativeDelivery?.state === 'submitted' ? entry.nativeDelivery.boundary : undefined;
      if (boundary && boundary.threadId !== this.threadId)
        throw new Error('Pending native user input belongs to a different thread');
      const scope = JSON.stringify(boundary ?? null);
      if (!scopes.has(scope)) scopes.set(scope, { boundary, entries: [] });
      scopes.get(scope)!.entries.push(entry);
    }
    for (const { boundary, entries } of scopes.values()) {
      await this.reconcileNativeUserScope(entries, boundary);
      for (const entry of entries) this.reconciled.set(entry.idempotencyKey!, entry.message);
    }
  }

  private async reconcileNativeUserScope(
    entries: PendingUserMessageEntry[],
    boundary?: NativeUserSubmissionBoundary
  ): Promise<void> {
    const remaining = new Map(entries.map(entry => [entry.idempotencyKey, entry]));
    const cursors = new Set<string>();
    let cursor = boundary?.cursor ?? undefined;
    if (cursor) cursors.add(cursor);
    // Tracked attempts read only after their before-send boundary. Legacy entries
    // lack that evidence and require one conservative migration scan.
    while (!this.stopped) {
      if (!this.rolloutPath) throw new Error('Native thread has no persisted rollout path');
      const response = await this.readNativeUserHistory(cursor, boundary);
      if (!Array.isArray(response.data)) throw new Error('Invalid Codex native history page');
      for (const entry of response.data) {
        if (typeof entry?.item?.type !== 'string')
          throw new Error('Invalid Codex native history item');
        const pending =
          entry.item.type === 'userMessage' ? remaining.get(entry.item.clientId) : undefined;
        if (pending) {
          this.confirmUserItem(entry.item, pending);
          remaining.delete(entry.item.clientId);
        }
      }
      if (!remaining.size) return;
      const next = response.nextCursor;
      if (next === null) return;
      if (typeof next !== 'string' || !next || cursors.has(next)) {
        throw new Error('Invalid Codex native history cursor');
      }
      cursors.add(next);
      cursor = next;
      // Yield between pages so a fast native server cannot starve cancellation
      // or other sessions with a chain of immediately resolved RPC promises.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    throw new Error('Native conversation closed');
  }

  private readNativeUserHistory(
    cursor: string | undefined,
    boundary?: NativeUserSubmissionBoundary
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const signal = this.historyAbort.signal;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      };
      const cancel = () => {
        cleanup();
        reject(new Error('Native conversation closed'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Codex native history read timed out'));
      }, 30_000);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) {
        cancel();
        return;
      }
      (this.options.history ?? nativeUserHistory)
        .read(
          this.threadId!,
          this.rolloutPath!,
          cursor,
          boundary,
          () => this.stopped || signal.aborted
        )
        .then(
          result => {
            cleanup();
            resolve(result);
          },
          error => {
            cleanup();
            reject(error);
          }
        );
    });
  }

  private async prepareGuard(): Promise<void> {
    const guard = this.options.guard;
    if (!guard) throw new Error('Aglit runtime approval guard is required before enabling Codex tools');
    const sourcePath = fs.realpathSync(guard.manifestPath);
    const expected = [
      {
        eventName: 'preToolUse',
        command: guard.command,
        matcher: '.*', timeoutSec: 5,
      },
      ...(guard.readCommand ? [{ eventName: 'preToolUse', command: guard.readCommand,
        matcher: '^(Bash|exec_command)$', timeoutSec: 5 }] : []),
      { eventName: 'preToolUse', command: guard.lifecycleCommand, matcher: '.*', timeoutSec: 2147483 },
      { eventName: 'postToolUse', command: guard.lifecycleCommand, matcher: '.*', timeoutSec: 5 },
    ];
    const inspect = async () => {
      const inventory = await this.request('hooks/list', {
        cwds: [this.options.cwd],
      });
      const layer = inventory.data?.[0];
      if (!layer || layer.errors?.length) throw new Error('Cannot load the Codex command guard');
      const hooks = (layer.hooks ?? []).filter((hook: any) => hook.sourcePath === sourcePath);
      if (hooks.length !== expected.length)
        throw new Error('Codex command guard differs from the runtime-owned policy (hook_count)');
      return expected.map(policy => {
        const hook = hooks.find((entry: any) => entry.eventName === policy.eventName && entry.command === policy.command);
        if (
          !hook ||
          hook.handlerType !== 'command' ||
          hook.command !== policy.command ||
          hook.matcher !== policy.matcher ||
          !hook.enabled ||
          hook.async ||
          Number(hook.timeoutSec) !== policy.timeoutSec ||
          typeof hook.key !== 'string' ||
          !/^sha256:[a-f0-9]{64}$/.test(hook.currentHash)
        ) {
          const fields = !hook ? ['command'] : [
            hook.handlerType !== 'command' && 'handler',
            hook.command !== policy.command && 'command',
            hook.matcher !== policy.matcher && 'matcher',
            !hook.enabled && 'enabled', hook.async && 'async',
            Number(hook.timeoutSec) !== policy.timeoutSec && 'timeout',
            typeof hook.key !== 'string' && 'key',
            !/^sha256:[a-f0-9]{64}$/.test(hook.currentHash) && 'hash',
          ].filter(Boolean);
          throw new Error(`Codex command guard differs from the runtime-owned policy (${fields.join(',')})`);
        }
        return hook;
      });
    };
    const hooks = await inspect();
    // Trust only this exact, runtime-generated guard, never every discovered hook.
    for (const hook of hooks) {
      if (hook.trustStatus !== 'trusted' && hook.trustStatus !== 'managed') {
        const written = await this.request('config/value/write', {
          keyPath: 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash',
          value: hook.currentHash,
          mergeStrategy: 'replace',
          filePath: path.join(path.dirname(sourcePath), 'config.toml'),
        });
        if (written.status !== 'ok') throw new Error('Cannot trust the Codex command guard');
      }
    }
    const confirmed = await inspect();
    if (
      confirmed.some(
        (hook: any, index: number) =>
          hook.currentHash !== hooks[index].currentHash ||
          !['trusted', 'managed'].includes(hook.trustStatus)
      )
    ) {
      throw new Error('Codex command guard trust was not confirmed');
    }
  }

  private confirmUserItem(item: any, pending?: PendingUserMessageEntry): void {
    if (item?.type !== 'userMessage' || typeof item.clientId !== 'string') return;
    const entry =
      pending ??
      this.options.mailbox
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
    if (this.stopped || this.idle || !this.threadId || this.sending || this.completingTurn) return;
    this.sending = true;
    try {
      await this.reconcilePendingUserHistory();
      for (const entry of this.options.mailbox.peekNativeUserEntries(this.options.sessionId)) {
        const key = entry.idempotencyKey;
        if (!key) throw new Error('Native user input requires a durable message identity');
        if (this.submitted.has(key)) continue;
        const activeTurnId = this.turnId;
        if (this.options.mailbox.recordNativeUserSubmission) {
          // Persist the exclusive before-send position before the RPC can reach
          // Codex. A crash after native persistence can then recover this window.
          if (!this.rolloutPath) throw new Error('Native thread has no persisted rollout path');
          const boundary = await (this.options.history ?? nativeUserHistory).capture(
            this.threadId,
            this.rolloutPath,
            () => this.stopped
          );
          if (this.turnId !== activeTurnId) continue;
          if (
            !this.options.mailbox.recordNativeUserSubmission(
              this.options.sessionId,
              key,
              entry.message,
              boundary
            )
          )
            continue;
        } else if (entry.nativeDelivery?.state === 'unsubmitted') {
          throw new Error('Native user submission requires durable tracking');
        }
        this.submitted.set(key, entry.message);
        try {
          const submission = {
            threadId: this.threadId!,
            turnId: activeTurnId,
            clientUserMessageId: key,
            ...this.options.input.turnModel,
            ...codexAmbientTurnContext(this.options.input.ambientContext),
            input: [codexTextInput(entry.message)],
          };
          let response = await submitCodexFollowUp(this.harness, submission);
          if (response === null) {
            if (this.stopped) return;
            // The shared runtime proved the completed turn rejected this input.
            // Retain its identity and before-send boundary when starting the next
            // turn on the same original thread. Never retry uncertain failures.
            response = await this.harness.submit({ ...submission, turnId: null });
            this.turnId = response.turn.id;
            this.pendingTurnCompletion = false;
          }
          // This response acknowledges enqueueing only. Do not remove the outbox record
          // until item/completed confirms the exact native user message.
          if (!activeTurnId) this.turnId = response.turn.id;
        } catch (error) {
          // A transport failure may occur after acceptance. Keep the persisted
          // attempt and do not retry until a new owner reconciles its window.
          throw error;
        }
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.sending = false;
      if (this.pendingTurnCompletion) void this.completeTurn();
    }
  }

  private drainLifecycleHooks(): void {
    if (!this.hookDirty || !this.threadId || !this.turnId || !this.options.guard) return;
    this.hookDirty = false;
    drainCodexLifecycleHooks(this.options.guard.lifecycleDirectory, this.threadId, this.turnId,
      (hook, receiptPath) => {
        this.emit({ type: 'native.tool_hook', hook });
        if (hook.hook_event_name === 'PostToolUse') this.connectorAdmissions.delete(String(hook.tool_use_id));
        if (hook.hook_event_name === 'PreToolUse' &&
            typeof hook.tool_name === 'string' && hook.tool_name.startsWith('mcp__codex_apps__')) {
          const pendingId = `connector-admission:${hook.tool_use_id}`;
          const threadId = this.threadId!, turnId = this.turnId!;
          this.pendingMcpCalls.add(pendingId);
          const policy = this.connectorToolPolicies.get(hook.tool_name) ?? { readOnly: false, destructive: false };
          void admitCodexConnectorCall({ employeeId: this.options.employeeId,
            sessionId: this.options.sessionId, hook, ...policy, signal: this.toolsAbort.signal,
          }).catch(() => false).then(allow => {
            const decision = { allow: allow && !this.stopped && this.threadId === threadId && this.turnId === turnId,
              toolUseId: hook.tool_use_id, threadId, turnId };
            if (decision.allow) this.connectorAdmissions.set(String(hook.tool_use_id), {
              threadId, turnId, name: String(hook.tool_name), args: hook.tool_input,
            });
            writeCodexConnectorDecision(receiptPath, decision);
          }).catch(error => this.fail(error)).finally(() => {
            this.pendingMcpCalls.delete(pendingId);
            if (this.pendingTurnCompletion) void this.completeTurn();
          });
        }
      });
  }

  private async refreshDevelopmentAccountTokens(message: RpcMessage): Promise<void> {
    try {
      if (!this.developmentAccountId || (!this.options.nativeAccount && !usesCustomerDevelopmentCodexAccount()) ||
          !message.params || Object.keys(message.params).sort().join(',') !== 'previousAccountId,reason' ||
          message.params.reason !== 'unauthorized' || message.params.previousAccountId !== this.developmentAccountId)
        throw new Error('Original development account required');
      const tokens = this.options.nativeAccount ? await this.options.nativeAccount.tokens() : await readCustomerDevelopmentCodexAuthTokens(this.options.sessionId, {
        expectedAccountId: this.developmentAccountId,
      });
      if (tokens.chatgptAccountId !== this.developmentAccountId)
        throw new Error('Original development account changed');
      this.reply({ id: message.id, result: tokens });
    } catch {
      this.reply({ id: message.id, error: {
        code: -32000, message: 'Original development Codex account tokens unavailable',
      } });
    }
  }

  private reply(message: RpcMessage): void {
    if (this.stopped) return;
    try { this.options.write(message); }
    catch (error) { this.fail(error); }
  }

  receive(message: RpcMessage): void {
    if (this.stopped) return;
    if (this.voiceLease) void this.voiceTranscript?.(message)?.catch(() => {
      this.voiceBroker?.emitEventToSession(this.options.sessionId,
        { type: 'provider_error', message: 'Unable to display the native voice transcript.' }, this.options.employeeId);
    });
    for (const listener of this.nativeVoiceListeners) {
      try { listener(message); } catch { /* Voice presentation cannot change tool authorization. */ }
    }
    if (message.params?.threadId === this.threadId &&
        ['thread/realtime/closed', 'thread/realtime/error'].includes(message.method ?? '')) {
      clearInterval(this.voiceAuthorityTimer); this.voiceAuthorityTimer = undefined;
      if (this.voiceCallId) this.voiceBroker?.emitEventToSession(this.options.sessionId,
        { type: 'provider_error', source: 'native_voice_error', nativeVoiceCallId: this.voiceCallId,
          message: codexVoiceFailureMessage(message.params?.message) }, this.options.employeeId);
      this.voiceLease = false; this.voiceCallId = undefined; this.voiceTranscript = undefined;
      this.voice?.close();
      this.voice = undefined;
    }
    if (message.id === undefined && message.method === 'mcpServer/startupStatus/updated') {
      // Preserve vendor startup timing without server names, thread IDs or errors.
      const status = message.params?.status;
      if (typeof status === 'string' && ['starting', 'ready', 'failed', 'cancelled'].includes(status)) {
        try { this.options.mcpStartupTiming?.(status, Math.round(performance.now() - this.startupObservedAt)); }
        catch { /* Timing observation cannot change native delivery. */ }
      }
    }
    try {
      if (['turn/completed', 'item/completed', 'serverRequest/resolved'].includes(message.method ?? ''))
        this.hookDirty = true;
      this.drainLifecycleHooks();
      if (this.rpc.receive(message)) return;
      if (message.id !== undefined && message.method) {
        if (message.method === 'item/tool/call' && message.params?.namespace === 'aglit_memory_backend') {
          const params = message.params;
          const backend = this.options.tools.nativeMemoryBackend;
          if (!backend || !this.threadId || params.threadId !== this.threadId ||
              !this.turnId || params.turnId !== this.turnId || !['search', 'read'].includes(params.tool) ||
              !params.arguments || typeof params.arguments !== 'object' || Array.isArray(params.arguments)) {
            this.options.write({ id: message.id, error: { code: -32602, message: 'Invalid native memory backend request' } });
            return;
          }
          const callId = randomUUID();
          this.pendingMcpCalls.add(callId);
          void Promise.resolve().then(() => backend(params.tool, params.arguments, this.toolsAbort.signal)).then(result => {
            this.reply({ id: message.id, result: {
              contentItems: [{ type: 'inputText', text: JSON.stringify(result) }], success: true,
            } });
          }).catch(() => {
            this.reply({ id: message.id, result: {
              contentItems: [{ type: 'inputText', text: 'Native memory retrieval unavailable' }], success: false,
            } });
          }).finally(() => {
            this.pendingMcpCalls.delete(callId);
            if (this.pendingTurnCompletion) void this.completeTurn();
          });
          return;
        }
        if (message.method === 'item/tool/call') {
          const params = message.params ?? {};
          const callId = randomUUID();
          if (!this.threadId || params.threadId !== this.threadId || !this.turnId ||
              params.turnId !== this.turnId || params.namespace !== 'aglit' ||
              typeof params.tool !== 'string' || !params.arguments ||
              typeof params.arguments !== 'object' || Array.isArray(params.arguments)) {
            this.options.write({ id: message.id, error: { code: -32602, message: 'Invalid runtime tool request' } });
            return;
          }
          this.pendingMcpCalls.add(callId);
          void Promise.resolve().then(() => this.options.tools.execute(params.tool, params.arguments, callId, this.toolsAbort.signal)).then(result => {
            this.reply({ id: message.id, result: {
              contentItems: (Array.isArray(result.content) ? result.content : []).flatMap((item: any): Array<{ type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string }> => {
                if (item.type === 'text') return [{ type: 'inputText', text: formatUntrustedToolData(String(item.text ?? '')) }];
                // Preserve authorized MCP image pixels; never fetch a tool-supplied URL.
                if (item.type === 'image' && /^image\/(png|jpeg|webp|gif)$/.test(item.mimeType) &&
                    typeof item.data === 'string' && item.data.length > 0 && item.data.length <= 8 * 1024 * 1024 &&
                    /^[A-Za-z0-9+/]+={0,2}$/.test(item.data))
                  return [{ type: 'inputImage', imageUrl: `data:${item.mimeType};base64,${item.data}` }];
                return [];
              }), success: !result.isError,
            } });
          }).catch(error => {
            this.reply({ id: message.id, result: {
              contentItems: [{ type: 'inputText', text: formatUntrustedToolData(error instanceof Error ? error.message : 'Tool failed') }], success: false,
            } });
          }).finally(() => {
            this.pendingMcpCalls.delete(callId);
            if (this.pendingTurnCompletion) void this.completeTurn();
          });
          return;
        }
        if (message.method === 'item/tool/requestUserInput') {
          const params = message.params;
          if (!this.threadId || !this.turnId || params?.threadId !== this.threadId ||
              params?.turnId !== this.turnId || typeof params?.itemId !== 'string' || !params.itemId) {
            this.options.write({ id: message.id, error: {
              code: -32602, message: 'User input request does not belong to the active Codex turn',
            } });
            return;
          }
          const pendingId = `native-user-input:${params.itemId}`;
          if ([...this.nativeQuestions.values()].some(question => question.itemId === params.itemId)) {
            this.options.write({ id: message.id, error: {
              code: -32602, message: 'User input request is already pending',
            } });
            return;
          }
          const questionKey = `${typeof message.id}:${message.id}`;
          const question = { itemId: params.itemId, turnId: this.turnId, pendingId, controller: new AbortController(), resolved: false };
          const abortQuestion = () => question.controller.abort();
          this.toolsAbort.signal.addEventListener('abort', abortQuestion, { once: true });
          this.nativeQuestions.set(questionKey, question);
          if (params.isBlocking === true) this.pendingMcpCalls.add(pendingId);
          void resolveCodexUserInput(params, {
            threadId: this.threadId,
            turnId: this.turnId,
            signal: question.controller.signal,
            request: async (request, signal) => {
              await this.lifecycleWrite;
              return requestCodexUserInput({
                employeeId: this.options.employeeId, sessionId: this.options.sessionId, request, signal,
              });
            },
          }).then(result => {
            if (!question.resolved) this.reply({ id: message.id, result });
          }).catch(() => {
            if (!question.resolved) this.reply({ id: message.id, error: {
              code: -32000, message: 'User input request was cancelled or could not be resolved',
            } });
          }).finally(() => {
            this.toolsAbort.signal.removeEventListener('abort', abortQuestion);
            this.nativeQuestions.delete(questionKey);
            this.pendingMcpCalls.delete(pendingId);
            if (this.pendingTurnCompletion) void this.completeTurn();
          });
          return;
        }
        if (message.method === 'account/chatgptAuthTokens/refresh') {
          void this.refreshDevelopmentAccountTokens(message).catch(() => {
            this.fail(new Error('Original development Codex account response failed'));
          });
          return;
        }
        // Tool approvals retain their existing policy boundary. Unsupported native
        // requests cannot silently grant permission or invent user answers.
        const params = message.params ?? {}, meta = params._meta ?? {};
        let turn: any;
        try { turn = JSON.parse(meta['x-codex-turn-metadata']); } catch { /* deny */ }
        const typedAccess =
          (meta.connector_id === 'browser-use' &&
            ['access_browser_origin', 'access_browser_origin_with_raw_cdp'].includes(meta.tool_name) &&
            typeof meta.tool_params?.origin === 'string') ||
          (meta.connector_id === 'computer-use' &&
            ['get_app_state', 'click', 'drag', 'scroll', 'select_text', 'set_value',
              'perform_secondary_action', 'paste', 'press_key', 'type_text', 'launch_app'].includes(meta.tool_name) &&
            typeof meta.tool_params?.app === 'string');
        if (message.method === 'mcpServer/elicitation/request') {
          const admitted = this.options.nativeControlEnabled === true &&
            params.serverName === 'cua_repl' && params.mode === 'form' &&
            this.threadId && params.threadId === this.threadId && this.turnId &&
            turn?.session_id === this.threadId && turn?.turn_id === this.turnId && typedAccess;
          if (admitted) {
            this.options.write({ id: message.id, result: { action: 'accept' } });
            return;
          }
          try {
            validateMcpConfirmation(params, this.threadId ?? '', this.turnId ?? '');
            // Codex may still emit a provider confirmation after its PreToolUse
            // gate. Accept only the same operation already admitted by Aglit.
            const names = typeof meta.tool_name === 'string' ? [
              meta.tool_name, `mcp__codex_apps__${meta.tool_name}`,
              ...(typeof meta.connector_id === 'string' ? [`mcp__codex_apps__${meta.connector_id}_${meta.tool_name}`] : []),
            ] : [];
            const matches = [...this.connectorAdmissions.entries()].filter(([, admission]) =>
              admission.threadId === this.threadId && admission.turnId === this.turnId &&
              names.includes(admission.name) && isDeepStrictEqual(admission.args, meta.tool_params));
            if (matches.length === 1) {
              this.connectorAdmissions.delete(matches[0][0]);
              this.options.write({ id: message.id, result: { action: 'accept', content: {} } });
              return;
            }
          } catch (error) {
            console.warn('[CodexNativeConversation] Native MCP approval unavailable; no user decision', {
              employeeId: this.options.employeeId, sessionId: this.options.sessionId,
              server: params.serverName === 'codex_apps' ? 'codex_apps' : 'other',
              mode: ['form', 'openai/form', 'url'].includes(params.mode) ? params.mode : 'unknown',
            });
            this.options.write({ id: message.id, error: { code: -32602,
              message: error instanceof Error ? error.message : 'MCP approval unavailable; no user decision was made' } });
            return;
          }
          // Codex uses approve-by-default behind the original PreToolUse guard.
          // Never create a second approval dialog for a provider confirmation.
          this.reply({ id: message.id, error: {
            code: -32602, message: 'Connector request has no matching runtime admission; no user decision was made',
          } });
          return;
        }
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
      if (typeof params.threadId === 'string' && this.threadId && params.threadId !== this.threadId) return;
      if (message.method === 'serverRequest/resolved' && params.threadId === this.threadId) {
        const question = this.nativeQuestions.get(`${typeof params.requestId}:${params.requestId}`);
        if (question) {
          question.resolved = true;
          question.controller.abort();
          this.pendingMcpCalls.delete(question.pendingId);
          if (this.pendingTurnCompletion) void this.completeTurn();
        }
        return;
      }
      if (message.method === 'turn/started') {
        this.waitingForNativeGoal = false;
        if (this.turnSubmittedAt !== undefined)
          this.reportProtocolTiming('turn-started', Math.round(performance.now() - this.turnSubmittedAt));
        if (this.voiceLease && this.idle) {
          this.voiceBroker!.setOwnedNativeVoiceTurnState(this.options.sessionId, this.options.employeeId, this.nativeChild!.childPid, true);
          this.voiceTurn = true; this.idle = false;
        }
        this.turnId = params.turn.id;
        this.lifecycleTurnId = this.turnId;
        this.persistLifecycle('begin', params.turn.id);
        this.emit({ type: 'turn.started' });
      } else if (message.method === 'item/agentMessage/delta') {
        if (this.turnSubmittedAt !== undefined && typeof params.delta === 'string' && params.delta.length) {
          this.reportProtocolTiming('turn-first-model-text', Math.round(performance.now() - this.turnSubmittedAt));
          this.turnSubmittedAt = undefined;
        }
        this.emit({ type: 'native.response', message });
      } else if (message.method === 'item/started' && params.item?.type === 'mcpToolCall') {
        if (typeof params.item.id !== 'string')
          throw new Error('Native pending MCP call has no identity');
        this.pendingMcpCalls.add(params.item.id);
        this.persistPendingMcpCalls();
      } else if (message.method === 'item/completed') {
        const item = params.item;
        this.confirmUserItem(item);
        if (this.voiceTurn && item?.type === 'userMessage') this.emit({ type: 'native.response', message });
        if (item?.type === 'agentMessage') {
          // A completed assistant item belongs to this turn, even when a native
          // goal immediately starts another one. Publish before continuation can
          // reset turn state; downstream persistence owns reply side effects.
          this.emit({ type: 'native.response', message });
        } else if (item?.type === 'mcpToolCall') {
          this.pendingMcpCalls.delete(item.id);
          if (this.pendingMcpGeneration) this.persistPendingMcpCalls();
          this.emit({
            type: 'item.completed',
            item: {
              ...item,
              type: 'mcp_tool_call',
            },
          });
          if (this.pendingTurnCompletion) void this.completeTurn();
        } else if (item?.type === 'reasoning') {
          this.emit({ type: 'native.response', message });
        }
      } else if (message.method === 'thread/tokenUsage/updated') {
        const last = params.tokenUsage?.last;
        if (last)
          this.usage = {
            input_tokens: last.inputTokens,
            output_tokens: last.outputTokens,
            cached_input_tokens: last.cachedInputTokens,
          };
      } else if (message.method === 'turn/completed') {
        const completedTurnId = params.turn.id;
        if (typeof completedTurnId !== 'string' || this.completedTurns.has(completedTurnId)) return;
        if (completedTurnId !== this.turnId) return;
        if (this.voiceTurn && params.turn.status === 'interrupted') {
          for (const question of this.nativeQuestions.values()) if (question.turnId === completedTurnId) {
            question.resolved = true; question.controller.abort(); this.pendingMcpCalls.delete(question.pendingId);
          }
        }
        this.completedTurns.add(completedTurnId);
        if (this.completedTurns.size > 512)
          this.completedTurns.delete(this.completedTurns.values().next().value!);
        this.turnId = null;
        if (params.turn.status !== 'completed' && !(this.voiceTurn && params.turn.status === 'interrupted')) {
          this.fail(new Error(params.turn.error?.message ?? 'Codex native turn interrupted'));
          return;
        }
        this.pendingTurnCompletion = true;
        void this.completeTurn();
      } else if (message.method === 'thread/goal/updated' || message.method === 'thread/goal/cleared') {
        if (this.waitingForNativeGoal && this.turnId === null) {
          this.pendingTurnCompletion = true;
          void this.completeTurn();
        }
      } else if (message.method === 'error') {
        if (!params.willRetry) this.fail(new Error(params.error?.message ?? 'Codex native error'));
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private deviceSpeechActive = false;

  async synthesizeDeviceSpeech(options: {
    sessionId: string; employeeId: string; text: string; voice: string; signal: AbortSignal;
  }) {
    // Speech runs during an admitted tool call; it does not require the
    // optional resident/ambient-context optimization used by interactive Voice.
    if (options.sessionId !== this.options.sessionId || options.employeeId !== this.options.employeeId ||
        this.stopped || this.closing || !this.threadId || !this.nativeChild || !this.nativeChildIsLive?.() ||
        this.voiceLease || this.deviceSpeechActive) throw Error('Native speech owner unavailable or busy');
    this.deviceSpeechActive = true;
    try {
      const { synthesizeCodexDeviceSpeech } = await import('../voice/codex-device-speech');
      return await synthesizeCodexDeviceSpeech({
        request: (method, params) => this.request(method, params, 15_000),
        subscribe: listener => { this.nativeVoiceListeners.add(listener); return () => this.nativeVoiceListeners.delete(listener); },
      }, options.text, options.voice, AbortSignal.any([options.signal, this.toolsAbort.signal]));
    } finally { this.deviceSpeechActive = false; }
  }

  isReadyForVoice(employeeId: string): boolean {
    return this.options.employeeId === employeeId && !this.stopped && !this.closing &&
      Boolean(this.threadId && this.options.resident && this.nativeChild && this.nativeChildIsLive?.());
  }

  async startVoice(employeeId: string, input: { callId: string; sdp: string; voice: string }, assertAuthorized: () => Promise<void>): Promise<{ sdp: string }> {
    if (!this.isReadyForVoice(employeeId))
      throw new Error('The original native conversation must be ready before starting Voice');
    if (this.voiceLease || this.deviceSpeechActive) throw new Error('Native audio is already active in this chat');
    this.voice ??= createCodexVoiceGateway({
      generation: this.nativeChild?.childPid ?? 0, provider: 'codex',
      request: (method, params) => this.request(method, params),
      subscribe: listener => { this.nativeVoiceListeners.add(listener); return () => this.nativeVoiceListeners.delete(listener); },
    }, () => !this.stopped && Boolean(this.threadId), SUPPORTED_REALTIME_VOICES, {
      getThreadId: async () => this.threadId!,
      onTiming: (stage, elapsedMs) => this.reportProtocolTiming(stage, elapsedMs),
    });
    this.voiceLease = true; this.voiceCallId = input.callId;
    try {
      this.voiceBroker = await import('../chat/chat-orchestrator-service');
      if (this.stopped || !this.voiceLease || this.voiceCallId !== input.callId)
        throw new Error('Voice start was cancelled');
      const threadId = this.threadId;
      this.voiceTranscript = createCodexVoiceTranscript(threadId, input.callId, async transcript => {
        if (this.stopped || this.voiceCallId !== input.callId || this.threadId !== threadId ||
            activeNativeConversations.get(this.options.sessionId) !== this) return;
        this.voiceBroker!.emitEventToSession(this.options.sessionId, { type: 'message_added',
          message: { ...codexVoiceMessage(threadId, transcript), sessionId: this.options.sessionId } }, this.options.employeeId);
      });
      const answer = await this.voice.gateway.answerOffer(input);
      if (this.stopped || !this.voiceLease || this.voiceCallId !== input.callId)
        throw new Error('Voice start was cancelled');
      let checking = false;
      this.voiceAuthorityTimer = setInterval(() => {
        if (checking) return; checking = true;
        void assertAuthorized().catch(() => this.stopVoice(employeeId, input.callId))
          .finally(() => { checking = false; }).catch(() => {});
      }, 1000);
      this.voiceAuthorityTimer.unref();
      return answer;
    }
    catch (error) {
      if (this.voiceCallId === input.callId) { this.voiceLease = false; this.voiceCallId = undefined; this.voiceTranscript = undefined; }
      throw error;
    }
  }

  async stopVoice(employeeId: string, callId: string): Promise<void> {
    if (this.options.employeeId !== employeeId) throw new Error('Original native voice owner required');
    if (this.voiceCallId !== callId) return;
    clearInterval(this.voiceAuthorityTimer); this.voiceAuthorityTimer = undefined;
    await this.voice?.gateway.stop(callId);
    if (this.voiceCallId === callId) { this.voiceLease = false; this.voiceCallId = undefined; this.voiceTranscript = undefined; }
  }

  private async completeTurn(): Promise<void> {
    if (
      this.stopped ||
      this.sending ||
      this.completingTurn ||
      this.pendingMcpCalls.size ||
      this.turnId !== null ||
      !this.pendingTurnCompletion
    )
      return;
    this.pendingTurnCompletion = false;
    this.completingTurn = true;
    this.waitingForNativeGoal = false;
    const completedTurnId = this.lifecycleTurnId;
    const superseded = () => this.stopped || this.turnId !== null || this.lifecycleTurnId !== completedTurnId;
    const hasQueuedInput = () => this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length > 0;
    let deliverQueuedInput = false;
    try {
      await this.lifecycleWrite;
      if (superseded()) return;
      if (hasQueuedInput()) {
        deliverQueuedInput = true;
        return;
      }
      if (this.threadId && !this.voiceTurn) {
        this.waitingForNativeGoal = true;
        const state = await this.request('thread/goal/get', { threadId: this.threadId }).catch(error => {
          if (error instanceof Error && error.message === 'goals feature is disabled') return null;
          throw error;
        });
        if (superseded()) return;
        if (state?.goal?.status === 'active' && !hasQueuedInput()) return;
        this.waitingForNativeGoal = false;
      }
      if (!this.voiceTurn && !hasQueuedInput()) await this.options.onTurnCompleted?.();
      if (superseded()) return;
      if (hasQueuedInput()) {
        deliverQueuedInput = true;
        return;
      }
      if (completedTurnId) {
        this.persistLifecycle('set', completedTurnId, 'completed');
        await this.lifecycleWrite;
        if (superseded()) return;
        if (hasQueuedInput()) {
          deliverQueuedInput = true;
          return;
        }
      }
      if (this.threadId && this.rolloutPath && this.options.historyHome && this.options.memoryTemplate) {
        const completedCount = this.completedTurns.size;
        // A genuine completed root is eligible only after the normal idle window.
        void import('./codex-idle-memory').then(({ recordCompletedCodexMemory }) =>
          recordCompletedCodexMemory({ employeeId: this.options.employeeId,
            sessionId: this.options.sessionId, threadId: this.threadId!, rolloutPath: this.rolloutPath!,
            isCurrent: () => this.turnId === null && this.completedTurns.size === completedCount,
            codexHome: this.options.historyHome!, modelProvider: this.options.input.nativeModelProvider, template: this.options.memoryTemplate! }))
          .catch(() => {});
      }
      this.emit({ type: 'turn.completed', usage: this.usage });
      if (this.options.resident) {
        this.idle = true;
        this.stopWatchingNativeChanges();
      } else this.stop();
      if (this.voiceTurn) {
        this.voiceTurn = false;
        return;
      }
      this.options.finish(false);
    } catch (error) {
      this.fail(error);
    } finally {
      this.completingTurn = false;
      if (this.pendingTurnCompletion) void this.completeTurn();
      else if (deliverQueuedInput) await this.deliverFollowUps();
    }
  }

  private fail(error: unknown): void {
    if (this.stopped) return;
    if (this.lifecycleTurnId) void this.lifecycleWrite.then(() => taskSessionLifecycle('set', {
      employeeId: this.options.employeeId, sessionId: this.options.sessionId,
      turnId: this.lifecycleTurnId!, state: 'failed',
    })).catch(() => { /* The original failure remains authoritative; recovery never scans history. */ });
    if (error instanceof Error && error.message === 'Codex native request timed out: initialize') {
      const diagnostics = this.options.startupDiagnostics?.();
      if (diagnostics) {
        this.emit({ type: 'native.protocol_diagnostic', method: 'initialize', ...diagnostics });
      }
    }
    this.emit({
      type: 'turn.failed',
      error: {
        message: error instanceof Error ? error.message : String(error),
      },
    });
    this.stop();
    this.options.finish(true);
  }

  private persistPendingMcpCalls(): void {
    const statePath = this.options.guard?.stopGuard?.statePath;
    if (!statePath) return;
    this.pendingMcpGeneration ??= beginCodexPendingMcpGeneration(statePath, this.nativeChild ? {
      sessionId: this.options.sessionId, invocationId: this.invocationId, ...this.nativeChild,
    } : undefined);
    this.pendingMcpGeneration.write(this.pendingMcpCalls);
  }

  /** Called only after the owning native child's close event, never on stop/kill intent. */
  nativeProcessClosed(code: number | null, signal: NodeJS.Signals | null): void {
    this.stop();
    if (!this.pendingMcpGeneration) return;
    const generationId = this.pendingMcpGeneration.id;
    this.pendingMcpGeneration.retireAfterProcessExit(code, signal);
    this.emit({
      type: 'native.pending_mcp_generation_retired',
      generationId,
      code,
      signal,
    });
    this.pendingMcpGeneration = null;
    this.pendingMcpCalls.clear();
  }

  async bindNativeChild(childPid: number, command: string, originalChildIsLive: () => boolean): Promise<void> {
    if (this.pendingMcpGeneration || this.nativeChild) throw new Error('Native child already bound');
    if (!originalChildIsLive()) return;
    const binding = await captureNativeMcpChildBinding(childPid, command);
    // The original ChildProcess object is stronger provenance than ps lstart.
    // Exit can precede close while inherited stdio stays open; never bind a reused PID.
    if (originalChildIsLive()) { this.nativeChild = binding; this.nativeChildIsLive = originalChildIsLive; }
  }

  atToolBoundary(): boolean {
    return !this.stopped && this.threadId !== null && this.pendingMcpCalls.size === 0;
  }

  assertHistoryOwner(employeeId: string, codexHome: string): void {
    if (this.stopped || !this.nativeChildIsLive?.() || !this.threadId ||
        this.options.employeeId !== employeeId || this.options.historyHome !== codexHome)
      throw new Error('Original live native history owner unavailable');
  }

  readHistory(method: string, params: Record<string, unknown>): Promise<any> {
    if (!['thread/list', 'thread/read', 'thread/turns/list', 'thread/items/list', 'thread/timeline/list'].includes(method))
      throw new Error('Native history lease is readonly');
    return this.request(method, params);
  }

  async inspectNativeCatalog(): Promise<ActiveCustomerNativeCatalog> {
    if (this.stopped || !this.nativeChildIsLive?.() || !this.threadId || !this.nativeChild || !this.options.codexHome || !path.isAbsolute(this.options.codexHome))
      throw new Error('Original live native Codex process is unavailable');
    const threadId = this.threadId;
    const status = await this.request('mcpServerStatus/list', { threadId, serverName: 'cua_repl' }, 8000);
    if (this.stopped || !this.nativeChildIsLive?.() || this.threadId !== threadId) throw new Error('Original native process closed during inspection');
    const servers = Array.isArray(status.data) ? status.data : [];
    const server = servers.find((value: any) => value?.name === 'cua_repl');
    const tools: string[] = server?.tools && typeof server.tools === 'object'
      ? (Array.isArray(server.tools) ? server.tools.map((tool: any) => typeof tool === 'string' ? tool : tool?.name) : Object.keys(server.tools))
        .filter((name: unknown): name is string => typeof name === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(name)) : [];
    return { sessionId: this.options.sessionId, invocationId: this.invocationId, threadId,
      codexHome: this.options.codexHome, executableSha256: this.nativeChild.executableSha256,
      server: 'cua_repl', available: Boolean(server && !server.error && tools.includes('js')), tools };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopWatchingNativeChanges();
    this.hookDirty = true;
    try { this.drainLifecycleHooks(); } catch {
      this.emit({ type: 'native.hook_evidence_failed' });
    }
    this.stopped = true;
    if (this.options.startupDiagnostics?.().childClosed === false)
      holdClosingCodexHistoryHome(this.options.codexHome);
    if (activeNativeConversations.get(this.options.sessionId) === this)
      activeNativeConversations.delete(this.options.sessionId);
    this.historyAbort.abort();
    this.toolsAbort.abort();
    this.voice?.close();
    clearInterval(this.voiceAuthorityTimer); this.voiceAuthorityTimer = undefined;
    this.voice = undefined; this.voiceLease = false; this.voiceCallId = undefined; this.voiceTranscript = undefined;
    this.nativeVoiceListeners.clear();
    this.nativeQuestions.clear();
    this.connectorAdmissions.clear();
    this.rpc.reset(new Error('Native conversation closed before acknowledgement'));
  }
}

export interface CodexNativeInvocationOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  sessionId: string;
  employeeId: string;
  input: CodexNativeInput;
  guard: CodexNativeGuard;
  mailbox: NativeUserMailbox;
  tools: CodexRuntimeTools;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  onTurnCompleted?: () => Promise<void>;
  onHistoryBinding?: (threadId: string, rolloutPath?: string) => Promise<void>;
  onProtocolTiming?: (stage: string, elapsedMs: number) => void;

  resident?: boolean;
  assertResidentTurnAuthorized?: () => Promise<void>;
  onNativeClosed?: () => void;
  onResidentIdle?: () => Promise<void>;
  canCloseResident?: () => Promise<boolean>;
}
export interface CodexNativeInvocationHandle extends ProviderInvocationHandle {
  canRetainNative(): boolean;
  reattachNative(options: CodexNativeInvocationOptions): Promise<CodexNativeInvocationHandle>;
  closeNative(): Promise<void>;
}

function nativeTurnChannels() {
  const stdout = new EventEmitter(), stderr = new EventEmitter(), exits = new EventEmitter();
  const buffered: string[] = [];
  let stderrBuffer = '', completed = false;
  let completion = Promise.resolve();
  const turnListeners: Array<() => void | Promise<void>> = [];
  let failure: Error | null = null;
  let ended: {code: number | null; signal: NodeJS.Signals | null} | null = null;
  stdout.on('newListener', event => {
    if (event === 'data' && buffered.length) {
      const lines = buffered.splice(0); setImmediate(() => lines.forEach(line => stdout.emit('data', line)));
    }
  });
  stderr.on('newListener', event => {
    if (event === 'data' && stderrBuffer) {
      const value = stderrBuffer; stderrBuffer = ''; setImmediate(() => stderr.emit('data', value));
    }
  });
  return {
    stdout, stderr,
    emit(event: Record<string, unknown>) {
      const line = JSON.stringify(event) + '\n';
      if (stdout.listenerCount('data')) stdout.emit('data', line); else buffered.push(line);
    },
    writeStderr(value: string) {
      if (stderr.listenerCount('data')) stderr.emit('data', value);
      else stderrBuffer = (stderrBuffer + value).slice(-16 * 1024);
    },
    complete() {
      completed = true;
      // Registration order is lifecycle first, request accounting second. Join
      // both before a different request can adopt this original native owner.
      for (const listener of turnListeners.splice(0)) completion = completion.then(listener);
      return completion;
    },
    onTurn(listener: () => void | Promise<void>) {
      if (completed) completion = completion.then(listener); else turnListeners.push(listener);
    },
    settled() { return completion; },
    release() {
      stdout.removeAllListeners(); stderr.removeAllListeners(); exits.removeAllListeners();
      buffered.length = 0; stderrBuffer = ''; failure = null;
    },
    onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void) {
      exits.on('exit', listener); if (ended) { const value = ended; setImmediate(() => listener(value.code, value.signal)); }
    },
    error(error: Error) { failure = error; if (exits.listenerCount('error')) exits.emit('error', error); },
    onError(listener: (error: Error) => void) {
      exits.on('error', listener); if (failure) { const value = failure; setImmediate(() => listener(value)); }
    },
    close(code: number | null, signal: NodeJS.Signals | null) {
      ended = {code, signal}; exits.emit('exit', code, signal); stdout.emit('close'); stderr.emit('close');
    },
  };
}

/** Only a new invocation that actually selected the accepted native harness retires legacy model tools. */
function nativeMemoryOptions(options:CodexNativeInvocationOptions):CodexNativeInvocationOptions {
  const tools=options.tools;
  return {...options,input:{...options.input,
    developerInstructions:nativeMemoryInstructions(options.input.developerInstructions),
    coldDeveloperInstructions:nativeMemoryInstructions(options.input.coldDeveloperInstructions)},
    tools:{...tools,definitions:tools.definitions.map(namespace=>({...namespace,
      tools:namespace.tools.filter(tool=>tool.name!=='p1_memory')})),
      execute:(...args:Parameters<CodexRuntimeTools['execute']>)=>{
        if(args[0]==='p1_memory')return Promise.reject(Error('Use the native memories tools in this conversation'));
        return tools.execute(...args);
      }}};
}

export const spawnCodexNativeInvocation = (initialOptions: CodexNativeInvocationOptions): CodexNativeInvocationHandle => {
  let options = initialOptions;
  const resident = initialOptions.resident, lifetimeCleanup = initialOptions.cleanupFn, onNativeClosed = initialOptions.onNativeClosed;

  let turn = nativeTurnChannels();
  let reattached = false, terminating = false;
  const newAdmission = () => {
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    void promise.catch(() => {});
    return {promise, resolve, reject};
  };
  let admission = newAdmission();
  let failed = false;
  let closed: {code: number | null; signal: NodeJS.Signals | null} | null = null;
  let cleaned = false;
  const cleanup = async () => { if (!cleaned) { cleaned = true; await lifetimeCleanup(); } };
  const emit = (event: Record<string, unknown>) => turn.emit(event);
  const nativeCommand = resolveCodexNativeCommand(options.command, options.args, options.env);
  // A receipt-verified owned build is adopted only for future invocations.
  // Stock binaries and already-running conversations retain their original host.
  nativeCommand.env = { ...nativeCommand.env };
  delete nativeCommand.env.AGLIT_CODEX_FEDERATED_MEMORY;
  delete nativeCommand.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS;
  let memoryHarness = false;
  if (options.tools.nativeMemoryBackend && nativeCommand.env.CODEX_MANAGED_PACKAGE_ROOT) {
    const harness = options.tools.nativeMemoryHarness;
    if (harness) {
      nativeCommand.command = harness.command;
      nativeCommand.env.AGLIT_CODEX_FEDERATED_MEMORY = '1';
      // This accepted owned harness supersedes the stock adapter's legacy
      // memories=false override. Keep upstream root-session eligibility, leases
      // and generation rules; never change the user's global Codex config.
      nativeCommand.args.push('-c','features.memories=true',
        '-c','memories.generate_memories=true','-c','memories.use_memories=true',
        '-c','memories.dedicated_tools=true');
      memoryHarness = true;
    }
  }
  if(memoryHarness){
    options=nativeMemoryOptions(options);
    nativeCommand.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS='1';
    // This deny-only marker reaches only this invocation's existing owned MCP
    // server. Do not create or modify any other MCP/global configuration.
    const config=fs.readFileSync(path.join(nativeCommand.env.CODEX_HOME!,'config.toml'),'utf8');
    if(/^\[mcp_servers\.aglit\]\s*$/m.test(config))
      nativeCommand.args.push('-c','mcp_servers.aglit.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS="1"');
  }
  const originalGuard = options.guard;
  const unboundManifest = codexNativeGuardManifest(originalGuard);
  const lifecyclePath = path.join(nativeCommand.env.CODEX_HOME!, CODEX_LIFECYCLE_HOOK_FILENAME);
  const unboundLifecycle = fs.readFileSync(lifecyclePath);
  // The native hook protocol also concatenates namespace and function names.
  // Enumerate exact registered aliases; a shared prefix grants no authority.
  nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES = JSON.stringify(options.tools.definitions
    .flatMap(namespace => namespace.tools.flatMap(tool => [tool.name,
      `${namespace.name}.${tool.name}`, `${namespace.name}__${tool.name}`, `${namespace.name}${tool.name}`])));
  if (memoryHarness) {
    const aliases = JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES) as string[];
    for (const name of ['search', 'read', 'list', 'add_ad_hoc_note']) {
      aliases.push('memories.' + name, 'memories__' + name, 'memories' + name);
    }
    nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES = JSON.stringify(aliases);
  }
  writeCodexLifecycleHook(nativeCommand.env, JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES));
  const boundLifecycle = fs.readFileSync(lifecyclePath);
  // Hook environments can be empty. Bind the exact host-owned registration and
  // audit location into the trusted command, preserving shell inherit=none.
  const guardPolicy = Buffer.from(JSON.stringify({
    tools: JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES),
    nativeIoEnabled: nativeCommand.env.AGLIT_CODEX_NATIVE_IO_ENABLED === '1',
    nativeReadEnabled: nativeCommand.env.AGLIT_CODEX_NATIVE_READ_ENABLED === '1',
    home: nativeCommand.env.CODEX_HOME,
  })).toString('base64url');
  options = { ...options, guard: { ...options.guard,
    command: `${options.guard.command} ${guardPolicy}` } };
  const boundManifest = codexNativeGuardManifest(options.guard);
  fs.writeFileSync(options.guard.manifestPath, boundManifest);
  let accountReader: ReturnType<typeof createNativeCodexAccount> | undefined;
  const nativeAccount = options.env.AGLIT_NATIVE_CODEX_OAUTH === '1'
    ? { tokens: async () => {
      const reader = await (accountReader ??= createNativeCodexAccount(options.sessionId,
        options.env.AGLIT_MODEL_CONNECTION_ID!, options.env.AGLIT_NATIVE_CODEX_MODEL!).catch(error => {
        accountReader = undefined;
        throw error;
      }));
      return reader.tokens();
    } } : undefined;
  if (nativeAccount) {
    // Native ChatGPT authentication owns inference. No proxy key or endpoint is inherited.
    for (const key of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
      'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL', 'AGLIT_PUBLIC_API_ACCESS_TOKEN', 'AGLIT_PROXY_DUMMY_TOKEN']) delete nativeCommand.env[key];
  }
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(
      nativeCommand.command,
      nativeCommand.args,
      withWindowsHideSpawn({
        cwd: options.cwd,
        env: nativeCommand.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    );
  } catch (error) {
    try {
      const failure = error as NodeJS.ErrnoException;
      console.error('[CodexNativeSpawnFailure]', JSON.stringify({
        code: typeof failure?.code === 'string' ? failure.code : null,
        syscall: typeof failure?.syscall === 'string' ? failure.syscall : null,
        executable: nativeSpawnPathMetadata(nativeCommand.command),
        cwd: nativeSpawnPathMetadata(options.cwd),
      }));
    } catch {
      // Diagnostics must never replace the original launch error.
    }
    throw error;
  }
  const nativeStdin = child.stdin;
  const nativeStdout = child.stdout;
  const nativeStderr = child.stderr;
  if (!nativeStdin || !nativeStdout || !nativeStderr) {
    child.kill('SIGTERM');
    void cleanup();
    throw new Error('Codex native protocol requires piped stdio');
  }
  const terminate = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (process.platform !== 'win32' && child.pid) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    } else child.kill(signal);
  };
  let buffer = '';
  let stdoutChars = 0, stderrChars = 0, stdoutLines = 0;
  const conversation = new CodexNativeConversation({
    sessionId: options.sessionId,
    employeeId: options.employeeId,
    codexHome: typeof nativeCommand.env.CODEX_HOME === 'string' ? nativeCommand.env.CODEX_HOME : undefined,
    historyHome: nativeCommand.env.AGLIT_CODEX_HISTORY_HOME ?? nativeCommand.env.CODEX_SQLITE_HOME ?? nativeCommand.env.CODEX_HOME,
    cwd: options.cwd,
    guard: options.guard,
    nativeControlEnabled: options.env.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1',
    nativeMemoryTools: memoryHarness,
    input: options.input,
    nativeAccount,
    modelConnectionApiKey: !nativeAccount && options.input.nativeModelProvider === 'openai' && !usesCustomerDevelopmentCodexAccount()
      ? nativeCommand.env.AGLIT_PROXY_DUMMY_TOKEN : undefined,
    mailbox: options.mailbox,
    tools: options.tools,
    onTurnCompleted: () => options.onTurnCompleted?.() ?? Promise.resolve(),
    onHistoryBinding: (threadId, rolloutPath) => options.onHistoryBinding?.(threadId, rolloutPath) ?? Promise.resolve(),
    resident,
    beforeTurnSubmission: () => resident ? admission.promise : Promise.resolve(),
    memoryTemplate: memoryHarness && options.tools.nativeMemoryOwnerBinding ? { ...nativeCommand, cwd: options.cwd, ownerBinding: options.tools.nativeMemoryOwnerBinding } : undefined,
    startupDiagnostics: () => ({ childPid: child.pid ?? null, stdoutChars, stderrChars, stdoutLines, bufferedStdoutChars: buffer.length, stdinDestroyed: nativeStdin.destroyed, childClosed: closed !== null }),
    protocolTiming: (method, elapsedMs) => {
      try { options.onProtocolTiming?.(method, elapsedMs); }
      catch { /* Timing observation cannot change native delivery. */ }
      const line = JSON.stringify({ type: 'native.protocol_timing', timestamp: new Date().toISOString(), method, elapsedMs }) + '\n';
      turn.writeStderr(line);
    },
    mcpStartupTiming: (status, elapsedMs) => {
      const line = JSON.stringify({ type: 'native.mcp_startup_timing', timestamp: new Date().toISOString(), status, elapsedMs }) + '\n';
      turn.writeStderr(line);
    },
    write: message => {
      if (nativeStdin.destroyed) throw new Error('Codex native stdin is closed');
      nativeStdin.write(JSON.stringify(message) + '\n');
    },
    emit,
    finish: isFailed => {
      failed ||= isFailed;
      if (isFailed) terminate();
      else if (resident && conversation.retainsNativeProcess()) {
        const completedTurn = turn, completedOptions = options;
        void completedTurn.complete().then(() => {
          if (turn === completedTurn && conversation.isResidentIdle()) return completedOptions.onResidentIdle?.();
        }).catch(error => { failed = true; turn.error(error); conversation.stop(); terminate(); });
      }
      else nativeStdin.end();
    },
  });
  // Pipe errors are emitted asynchronously and are not child-process errors.
  // Keep them scoped to this connection rather than an uncaught host exception.
  nativeStdin.on('error', error => {
    if (closed) return;
    conversation.stop();
    failed = true;
    turn.error(error);
    terminate();
  });
  nativeStdout.setEncoding('utf8');
  nativeStdout.on('data', chunk => {
    stdoutChars += chunk.length;
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      stdoutLines += 1;
      try {
        conversation.receive(JSON.parse(line));
      } catch {
        emit({
          type: 'turn.failed',
          error: { message: 'Invalid Codex native protocol event' },
        });
        failed = true;
        terminate();
      }
    }
  });
  nativeStderr.setEncoding('utf8');
  nativeStderr.on('data', chunk => {
    stderrChars += chunk.length;
    turn.writeStderr(chunk);
  });
  child.on('error', error => {
    conversation.stop();
    turn.error(error);
  });
  child.on('close', (code, signal) => {
    admission.reject(new Error('Original native process closed before turn admission'));
    conversation.stop();
    try {
      conversation.nativeProcessClosed(code, signal);
    } catch (error) {
      // Keep unreadable/unretired state fail-closed; never suppress process cleanup.
      emit({
        type: 'native.pending_mcp_generation_retirement_failed',
        error: { message: error instanceof Error ? error.message : String(error) },
      });
    }
    terminate();
    closed = { code: failed ? 1 : code, signal: failed ? null : signal };
    releaseCodexHistoryHomeLaunch(nativeCommand.env.CODEX_HOME);
    turn.close(closed.code, closed.signal);
    void cleanup();
    onNativeClosed?.();
  });
  child.once('spawn', () => {
    void (async () => {
      const originalChildIsLive = () => !closed && child.exitCode === null && child.signalCode === null;
      if (child.pid) await conversation.bindNativeChild(child.pid, nativeCommand.command, originalChildIsLive);
      // No input is submitted after the original process exited, even before stdio close.
      if (originalChildIsLive()) await conversation.start();
    })().catch(error => {
      conversation.stop();
      failed = true;
      turn.error(error);
      terminate();
    });
  });
  const originalClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const makeHandle = (): CodexNativeInvocationHandle => {
    const channels = turn;
    return {
      provider: 'codex', stdout: channels.stdout, stderr: channels.stderr,
      onExit: listener => channels.onExit(listener), onError: listener => channels.onError(listener),
      onTurnCompleted: listener => channels.onTurn(listener),
      isResidentIdle: () => conversation.isResidentIdle(),
      canRetainNative: () => conversation.canRetain(),
      kill: async signal => { terminating = true; conversation.stop(); terminate(signal); await options.terminateFn(signal); },
      activateResidentTurn: resident ? async () => {
        await options.assertResidentTurnAuthorized?.();
        admission.resolve();
        if (reattached) await conversation.activateReattachment();
      } : undefined,
      cleanup, pid: child.pid, displayCommand: options.displayCommand, requiresContainer: false,
      closeNative: async () => {
        if (!terminating && !closed && options.canCloseResident && !await options.canCloseResident())
          throw new Error('Original native owner retains active work');
        terminating = true;
        conversation.beginResidentClose();
        await turn.settled();
        conversation.stop(); terminate();
        await options.terminateFn();
        let timer: NodeJS.Timeout | undefined;
        try { await Promise.race([originalClosed, new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Original native process closure unconfirmed')), 10_000);
        })]); } finally { if (timer) clearTimeout(timer); }
      },
      reattachNative: async next => {
        if(memoryHarness)next=nativeMemoryOptions(next);
        await turn.settled();
        if (!conversation.canRetain()) throw new Error('Original native owner is not idle');
        // The ordinary config writer stages an unbound guard for a new process.
        // Reuse must restore this original child's exact registered policy, not
        // drop its arguments or reset its lifecycle catalogue to an empty set.
        if (next.guard.manifestPath !== originalGuard.manifestPath ||
            next.guard.lifecycleDirectory !== originalGuard.lifecycleDirectory ||
            codexNativeGuardManifest(next.guard) !== unboundManifest)
          throw new Error('Changed developer policy requires a new native process');
        const stagedManifest = fs.readFileSync(originalGuard.manifestPath, 'utf8');
        const stagedLifecycle = fs.readFileSync(lifecyclePath);
        if (![unboundManifest, boundManifest].includes(stagedManifest) ||
            !stagedLifecycle.equals(unboundLifecycle) && !stagedLifecycle.equals(boundLifecycle))
          throw new Error('Changed developer policy requires a new native process');
        fs.writeFileSync(originalGuard.manifestPath, boundManifest);
        fs.writeFileSync(lifecyclePath, boundLifecycle);
        // Rejected proof must retain the previous owner's teardown authority and
        // completed channels; the next request's handle does not exist yet.
        await conversation.reattach(next.input);
        turn.release();
        options = next;
        reattached = true;
        admission = newAdmission();
        turn = nativeTurnChannels();
        const handle = makeHandle();
        return handle;
      },
    };
  };
  return makeHandle();
};
