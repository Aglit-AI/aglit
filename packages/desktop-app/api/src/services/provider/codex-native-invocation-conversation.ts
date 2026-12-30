import { projectCodexResponse } from '@aglit-ai/runtime-api/provider/codex-response-stream';
import { holdClosingCodexHistoryHome, releaseCodexHistoryHomeLaunch } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import { createCodexVoiceGateway, createCodexVoiceTranscript, codexVoiceMessage } from '@aglit-ai/runtime-api/provider/codex-voice';
import { SUPPORTED_REALTIME_VOICES } from '@aglit-ai/types';
import type { CodexRuntimeTools } from './codex-runtime-tools';
import { codexAmbientTurnContext, readCodexGoalSnapshot, type CodexGoalSnapshot } from './codex-native-ambient-context';
import { type NativeCodexTokens } from './codex-model-account';
import { CodexAdapter, codexTextInput } from '@aglit-ai/runtime-api/provider/codex-adapter';
import { ProviderRpc, type ProviderRpcMessage as RpcMessage } from '@aglit-ai/runtime-api/provider/rpc';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  PendingUserMessageEntry,
  NativeUserSubmissionBoundary,
} from '../chat/pending-user-message-service';
import type { CodexNativeGuard } from './codex-native-hooks';
import {
  beginCodexPendingMcpGeneration,
  type CodexPendingMcpGeneration,
} from './codex-pending-mcp-guard';
import { captureNativeMcpChildBinding } from './codex-pending-mcp-ownership';
import { NativeUserHistory } from './codex-native-user-history';
import { taskSessionLifecycle } from '../task/task-session-lifecycle';
import { setTimeout as delay } from 'node:timers/promises';
import { codexRuntimeApprovalConfig } from '@aglit-ai/runtime-api/provider/approval-policy';
import {
  FOLLOW_UP_CONTINUATION_PROMPT,
  isNativeMailboxContinuation,
} from '../chat/native-mailbox-continuation';
import {
  readCustomerDevelopmentCodexAuthTokens,
  usesCustomerDevelopmentCodexAccount,
} from './customer-development-codex-account';
import { activeNativeConversations, hasPendingVoiceOffer } from './codex-native-invocation-ownership';
import type { CodexNativeInput, NativeUserMailbox, NativeStartupDiagnostics, ActiveCustomerNativeCatalog } from './codex-native-invocation-ownership';
import { nativeTurnEventMethods, type NativeTurnEventMethodsContext } from './codex-native-invocation-turn-events';

/** Codex's native conversation protocol owns user input, independently of tool execution. */
export class CodexNativeConversation {
  private readonly harness = new CodexAdapter((method, params) =>
    method === 'thread/resume' && this.options.input.deviceNativeExecution
      ? this.resumeDeviceThread(params)
      : this.request(method, params)
  );
  private developmentAccountId: string | null = null;
  private ambientContextSupported = false;
  private batchConfigSupported = false;
  private goalSnapshot: CodexGoalSnapshot | null | undefined;
  private coldFallback = false;
  private voiceOnlyOwner = false;
  private startupObservedAt = performance.now();
    private readonly rpc = new ProviderRpc(message => this.options.write(message));
  private threadId: string | null = null;
  private rolloutPath: string | null = null;
  private turnId: string | null = null;
  private turnSettings?: { id: string; model: CodexNativeInput['turnModel'] };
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
  private connectorToolPolicies?: Promise<Map<string, { readOnly: boolean; destructive: boolean }>>;
  private readonly connectorAdmissions = new Map<string, { threadId: string; turnId: string; name: string; args: unknown }>();
  private readonly nativeVoiceListeners = new Set<(message: RpcMessage) => void>();
  private voice: ReturnType<typeof createCodexVoiceGateway> | undefined;
  private voiceLease = false;
  private preparingVoiceOwner = false;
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
  private providerReleaseRequested = false;

  constructor(
    private readonly options: {
      sessionId: string;
      employeeId: string;
      codexHome?: string;
      historyHome?: string;
      modelConnectionApiKey?: string;
      nativeAccount?: { tokens(): Promise<NativeCodexTokens> };
      cwd?: string;
      localGuardDirectory?: string;
      guard?: CodexNativeGuard;
      nativeControlEnabled?: boolean;
      nativeMemoryTools?: boolean;
      input: CodexNativeInput;
      mailbox: NativeUserMailbox;
      tools: CodexRuntimeTools;
      history?: NativeUserHistory;
      write: (message: RpcMessage) => void;
      emit: (event: Record<string, unknown>) => void;
      finish: (failed: boolean, released?: boolean) => void;
      waitForTurnAccounting: () => Promise<void>;
      onTurnCompleted?: () => Promise<void>;
      onHistoryBinding?: (threadId: string, rolloutPath?: string) => Promise<void>;
      resident?: boolean;
      beforeTurnSubmission?: () => Promise<void>;
      memoryTemplate?: { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; ownerBinding: string };
      startupDiagnostics?: () => NativeStartupDiagnostics;
      protocolTiming?: (method: string, elapsedMs: number, detail?: string) => void;
      mcpStartupTiming?: (status: string, elapsedMs: number) => void;
    }
  ) {}

  private reportProtocolTiming(stage: string, elapsedMs: number, detail?: string): void {
    try { this.options.protocolTiming?.(stage, elapsedMs, detail); }
    catch { /* Timing observation cannot change native delivery. */ }
  }

  private async resumeDeviceThread(params: Record<string, unknown>): Promise<any> {
    const deadline = performance.now() + 120_000;
    const backoff = [250, 500, 1000, 2000];
    const conflict = `thread ${params.threadId} already has an active writer`;
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error('Codex native request timed out: thread/resume');
      try {
        return await this.request('thread/resume', params, remaining);
      } catch (error) {
        const waitMs = backoff[attempt];
        if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'number' ||
            error.message !== conflict || waitMs === undefined || performance.now() + waitMs >= deadline)
          throw error;
        await delay(waitMs, undefined, { signal: this.historyAbort.signal });
      }
    }
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (this.stopped) return Promise.reject(new Error('Native conversation closed'));
    const startedAt = performance.now();
    if (method === 'turn/start') {
      this.turnSubmittedAt = startedAt;
      this.reportProtocolTiming('turn-submit', 0);
    }
    // Opening a fresh synced project also reads instructions and skills over
    // SMB. Keep its startup budget aligned with resume, never with turn/start.
    const projectStart = method === 'thread/start' && !!this.options.localGuardDirectory;
    const startup = projectStart || method === 'initialize' || method === 'thread/resume' || method === 'hooks/list';
    return this.rpc.request(method, params, {
      timeoutMs: timeoutMs ?? (startup ? 120_000 : 30_000),
      timeoutMessage: 'Codex native request timed out: ' + method,
    }).finally(() => {
      this.reportProtocolTiming(method, Math.round(performance.now() - startedAt));
    });
  }

  async start(windowsStartup?: {
    bind: () => Promise<void>;
    isLive: () => boolean;
    resumeOutput: () => void;
  }): Promise<void> {
    if (this.stopped) return;
    try {
      const initialize = () => this.request('initialize', {
        clientInfo: { name: 'aglit_native_conversation', version: '1' },
        capabilities: { experimentalApi: true },
      });
      let initialized;
      if (windowsStartup) {
        // Only the static hello can overlap Windows image measurement. Its
        // elapsed time includes the pipe wait, so these timings overlap.
        [initialized] = await Promise.all([
          initialize(),
          windowsStartup.bind().then(() => {
            if (this.stopped || !windowsStartup.isLive()) throw new Error('Native child closed during startup');
            // A live pipe alone cannot prove ownership on the next turn. Never
            // create an unretirable generation or park a child we cannot reattach.
            if (this.options.resident && !this.nativeChild) {
              throw new Error('Windows could not verify the Codex process. No turn was submitted. Please retry.');
            }
            this.persistPendingMcpCalls();
            windowsStartup.resumeOutput();
          }),
        ]);
        if (this.stopped || !windowsStartup.isLive()) return;
      } else {
        this.persistPendingMcpCalls();
        initialized = await initialize();
      }
      // Keep Voice and imported histories on their existing lifetimes. Only
      // managed text chats may retain a Mac 0.177.3 owner between turns.
      const version = typeof initialized?.userAgent === 'string' && initialized.userAgent.length <= 1024
        ? /^[A-Za-z0-9._-]+\/(\d+\.\d+\.\d+)(?:\s|$)/.exec(initialized.userAgent)?.[1] : undefined;
      const windowsDesktop = process.platform === 'win32' && version === '0.177.3';
      this.batchConfigSupported = windowsDesktop;
      const macText = process.platform === 'darwin' && version === '0.177.3' &&
        this.options.resident === true && !this.options.input.deviceNativeExecution &&
        !!this.options.input.prompt && !hasPendingVoiceOffer(this.options.sessionId, this.options.employeeId);
      this.ambientContextSupported = windowsDesktop || macText ||
        ['0.155.0', '0.155.1', '0.159.2', '0.166.0'].includes(version ?? '');
      this.options.write({ method: 'initialized', params: {} });
      if (this.options.resident && !this.ambientContextSupported) {
        // Compatibility qualifies the optimization, never the user's model access.
        // A Voice-only owner uses cold instructions and cannot accept text reattachment.
        this.voiceOnlyOwner = process.platform === 'darwin' && version === '0.177.3' &&
          !this.options.input.prompt && !this.options.input.imagePath &&
          hasPendingVoiceOffer(this.options.sessionId, this.options.employeeId);
        this.options.resident = this.voiceOnlyOwner;
        this.coldFallback = true;
        this.options.input = {...this.options.input, ambientContext: undefined,
          developerInstructions: this.options.input.coldDeveloperInstructions ?? this.options.input.developerInstructions};
      }
      this.options.protocolTiming?.('native-auth-mode', 0, this.options.nativeAccount || usesCustomerDevelopmentCodexAccount()
        ? 'native-account' : this.options.modelConnectionApiKey ? 'broker' : 'configured');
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
      // A resumed thread can remember a directory inside a retired app generation.
      const workingDirectory = this.options.cwd ? { cwd: this.options.cwd } : {};
      const response = await this.harness.openThread({
        threadId: this.options.input.resumeSessionId,
        start: { ...workingDirectory, approvalPolicy: 'never', config: codexRuntimeApprovalConfig(), ...(this.options.nativeAccount ? { modelProvider: 'openai' } : {}), experimentalRawEvents: true, dynamicTools: this.options.tools.definitions, ...(this.coldFallback || this.options.nativeMemoryTools ? { developerInstructions: this.options.input.developerInstructions } : {}) },
        resume: {
          ...workingDirectory,
          approvalPolicy: 'never', config: codexRuntimeApprovalConfig(),
          ...(this.options.nativeAccount ? { modelProvider: 'openai' } : {}),
          ...(this.options.input.resumeRolloutPath ? { path: this.options.input.resumeRolloutPath } : {}),
          ...(this.options.input.developerInstructions !== undefined
            ? { developerInstructions: this.options.input.developerInstructions }
            : {}),
        },
      });
      const threadId: string = response.thread.id;
      this.threadId = threadId;
      const initialGoal = this.ambientContextSupported && resumed
        ? this.request('thread/goal/get', { threadId }, 2_000).catch(() => undefined)
        : undefined;
      if (this.ambientContextSupported && !resumed) this.goalSnapshot ??= null;
      this.reportProtocolTiming('thread-ready', 0);
      // Publish the original owner immediately to prevent duplicate launches.
      // Its empty startup turn still has to finish registering the parked process.
      this.preparingVoiceOwner = Boolean(this.options.resident && !this.options.input.prompt && !this.options.input.imagePath);
      activeNativeConversations.set(this.options.sessionId, this);
      releaseCodexHistoryHomeLaunch(this.options.codexHome);
      this.pendingMcpGeneration?.bindThread(this.threadId!);
      this.rolloutPath = response.thread.path ?? null;
      const historyBindingStarted = performance.now();
      await this.options.onHistoryBinding?.(this.threadId!, this.rolloutPath ?? undefined);
      this.reportProtocolTiming('native-history-binding', Math.round(performance.now() - historyBindingStarted));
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
      const goalState = await initialGoal;
      if (this.goalSnapshot === undefined) this.goalSnapshot = readCodexGoalSnapshot(goalState?.goal, threadId);
      const freshThread = !resumed && !response.thread.forkedFromId && !response.thread.turns?.length;
      await this.startInputTurn(resumed, Boolean(this.options.nativeAccount), freshThread);
      if (this.preparingVoiceOwner) {
        // A Voice lease makes isResidentIdle() false. Taking it while the
        // completion callbacks run can unregister the still-live process.
        await this.options.waitForTurnAccounting();
        this.preparingVoiceOwner = false;
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private async getConnectorToolPolicy(threadId: string, name: string): Promise<{ readOnly: boolean; destructive: boolean }> {
    // The permission hook waits for the native catalogue before admitting a connector call.
    // Text replies and other tools can start without it.
    const policies = await (this.connectorToolPolicies ??= this.loadConnectorToolPolicies(threadId));
    return policies.get(name) ?? { readOnly: false, destructive: false };
  }

  private async loadConnectorToolPolicies(threadId: string): Promise<Map<string, { readOnly: boolean; destructive: boolean }>> {
    const policies = new Map<string, { readOnly: boolean; destructive: boolean }>();
    const started = performance.now();
    try {
      const status = await this.request('mcpServerStatus/list', { threadId, serverName: 'codex_apps' }, 10_000);
      const server = status?.data?.find((entry: any) => entry?.name === 'codex_apps');
      for (const [key, tool] of Object.entries(server?.tools ?? {}) as Array<[string, any]>) {
        const name = typeof tool?.name === 'string' ? tool.name : key;
        const fullName = name.startsWith('mcp__codex_apps__') ? name : 'mcp__codex_apps__' + name;
        policies.set(fullName, {
          readOnly: tool?.annotations?.readOnlyHint === true,
          destructive: tool?.annotations?.destructiveHint === true,
        });
      }
    } catch { /* Unknown connector tools require runtime approval. */ }
    finally { this.reportProtocolTiming('connector-catalogue', Math.round(performance.now() - started)); }
    return policies;
  }

  retainsNativeProcess(): boolean { return this.options.resident === true; }

  isResidentIdle(): boolean {
    return this.options.resident === true && this.idle && !this.stopped && !this.voiceLease && !this.deviceSpeechActive &&
      this.nativeChildIsLive?.() === true && !this.turnId && !this.sending &&
      !this.pendingMcpCalls.size && !this.nativeQuestions.size && this.rpc.pendingCount === 0;
  }

  canRetain(): boolean { return !this.voiceOnlyOwner && !this.closing && this.isResidentIdle(); }

  private emit(event: Record<string, any>): void {
    if (!this.voiceTurn) {
      const turnModel = event.type === 'native.response' && this.turnSettings &&
        event.message?.params?.turnId === this.turnSettings.id ? this.turnSettings.model : undefined;
      this.options.emit(turnModel ? { ...event, turnModel } : event);
      return;
    }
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
    const current = await captureNativeMcpChildBinding(
      this.nativeChild.childPid, this.nativeChild.executablePath, this.nativeChildIsLive
    );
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
    try {
      await this.startInputTurn(true);
    } catch (error) {
      // Match cold startup failure handling. Retire this failed owner and
      // leave the existing mailbox acknowledgement boundary intact.
      this.fail(error);
    }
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

  private async startInputTurn(
    resumed: boolean,
    accountAlreadyInstalled = false,
    freshThread = false
  ): Promise<void> {
    await import('./codex-idle-memory').then(({ cancelIdleCodexMemory }) => cancelIdleCodexMemory(this.options.historyHome));
      await this.options.beforeTurnSubmission?.();
      if (this.options.nativeAccount && !accountAlreadyInstalled) await this.installAccountTokens();
      if (this.stopped || this.options.resident && !this.nativeChildIsLive?.()) throw new Error('Original native owner closed before turn admission');
      // The dispatcher can wake a brand-new thread with the same internal
      // continuation as a resume. Starting a model turn for that placeholder
      // would send the actual first message as a steer, sometimes seconds later.
      const { prompt, clientUserMessageId } = this.options.input;
      const mailboxWake = resumed
        ? isNativeMailboxContinuation(prompt)
        : freshThread && prompt === FOLLOW_UP_CONTINUATION_PROMPT && clientUserMessageId == null;
      if (
        mailboxWake &&
        !this.options.input.imagePath &&
        this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length
      ) {
        // Reuse the durable before-send boundary and exact confirmation protocol.
        await nativeTurnEventMethods.deliverFollowUps.call(
          this as unknown as NativeTurnEventMethodsContext, freshThread
        );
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
          ...codexAmbientTurnContext(this.options.input.ambientContext, this.goalSnapshot),
        });
        this.turnId = started.turn.id;
      }
      if (!this.options.input.prompt && !this.options.input.imagePath && !this.turnId &&
          this.options.resident && !this.options.mailbox.peekNativeUserEntries(this.options.sessionId).length) {
        // Empty-input Voice preparation opens the original thread, then parks
        // its registered owner without submitting a fictitious native turn.
        this.pendingTurnCompletion = true;
        await this.completeTurn(true);
        return;
      }
      this.watchNativeChanges();
      await this.deliverFollowUps();
  }

  private async reconcilePendingUserHistory(): Promise<void> {
    return nativeTurnEventMethods.reconcilePendingUserHistory.call(this as unknown as NativeTurnEventMethodsContext);
  }

  private async reconcileNativeUserScope(
    entries: PendingUserMessageEntry[],
    boundary?: NativeUserSubmissionBoundary
  ): Promise<void> {
    return nativeTurnEventMethods.reconcileNativeUserScope.call(this as unknown as NativeTurnEventMethodsContext, entries, boundary);
  }

  private readNativeUserHistory(
    cursor: string | undefined,
    boundary?: NativeUserSubmissionBoundary
  ): Promise<any> {
    return nativeTurnEventMethods.readNativeUserHistory.call(this as unknown as NativeTurnEventMethodsContext, cursor, boundary);
  }

  private async prepareGuard(): Promise<void> {
    return nativeTurnEventMethods.prepareGuard.call(this as unknown as NativeTurnEventMethodsContext, this.batchConfigSupported);
  }

  private confirmUserItem(item: any, pending?: PendingUserMessageEntry): void {
    return nativeTurnEventMethods.confirmUserItem.call(this as unknown as NativeTurnEventMethodsContext, item, pending);
  }

  async deliverFollowUps(): Promise<void> {
    return nativeTurnEventMethods.deliverFollowUps.call(this as unknown as NativeTurnEventMethodsContext);
  }

  private drainLifecycleHooks(): void {
    return nativeTurnEventMethods.drainLifecycleHooks.call(this as unknown as NativeTurnEventMethodsContext);
  }

  private async refreshDevelopmentAccountTokens(message: RpcMessage): Promise<void> {
    return nativeTurnEventMethods.refreshDevelopmentAccountTokens.call(this as unknown as NativeTurnEventMethodsContext, message);
  }

  private reply(message: RpcMessage): void {
    return nativeTurnEventMethods.reply.call(this as unknown as NativeTurnEventMethodsContext, message);
  }

  receive(message: RpcMessage): void {
    return nativeTurnEventMethods.receive.call(this as unknown as NativeTurnEventMethodsContext, message);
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

  isPreparingVoiceOwner(): boolean {
    return this.preparingVoiceOwner && !this.stopped && !this.closing;
  }

  isReadyForVoice(employeeId: string): boolean {
    if (this.preparingVoiceOwner) return false;
    return this.options.employeeId === employeeId && !this.stopped && !this.closing &&
      Boolean(this.threadId && this.nativeChild && this.nativeChildIsLive?.() &&
        (this.options.resident || (this.turnId && !this.providerReleaseRequested && !this.completingTurn)));
  }

  async startVoice(
    employeeId: string, input: { callId: string; sdp: string; voice: string },
    assertAuthorized: () => Promise<void>, broker: typeof import('../chat/chat-orchestrator-service')
  ): Promise<{ sdp: string }> {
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
    // Desktop text turns normally exit when complete. An authorized Voice
    // offer can share that exact running turn without launching a second writer.
    this.voiceBroker = broker;
    this.voiceLease = true; this.voiceCallId = input.callId;
    try {
      if (this.stopped || !this.voiceLease || this.voiceCallId !== input.callId)
        throw new Error('Voice start was cancelled');
      const threadId = this.threadId;
      if (!threadId) throw new Error('Voice thread is unavailable');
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

  releaseVoiceOwner(): void {
    if (this.voiceLease || this.stopped) return;
    if (!this.options.resident) {
      // A call ending mid-task must never interrupt that task. If the text
      // turn already finished under Voice, resume its ordinary exit instead.
      if (this.idle && !this.turnId && !this.sending && !this.pendingMcpCalls.size && !this.nativeQuestions.size) {
        this.stop();
        this.options.finish(false);
      }
      return;
    }
    if (!this.voiceOnlyOwner) return;
    this.providerReleaseRequested = true;
    if (this.idle) this.releaseAtTurnBoundary();
  }

  async stopVoice(employeeId: string, callId: string): Promise<void> {
    if (this.options.employeeId !== employeeId) throw new Error('Original native voice owner required');
    if (this.voiceCallId !== callId) return;
    clearInterval(this.voiceAuthorityTimer); this.voiceAuthorityTimer = undefined;
    try {
      await this.voice?.gateway.stop(callId);
    } finally {
      if (this.voiceCallId === callId) {
        this.voiceLease = false;
        this.voiceCallId = undefined;
        this.voiceTranscript = undefined;
        this.releaseVoiceOwner();
      }
    }
  }

  requestProviderRelease(employeeId: string, pid: number): void {
    if (this.options.employeeId !== employeeId || this.nativeChild?.childPid !== pid ||
        activeNativeConversations.get(this.options.sessionId) !== this) return;
    this.providerReleaseRequested = true;
    this.releaseAtTurnBoundary();
  }
  private releaseAtTurnBoundary(): boolean {
    if (!this.providerReleaseRequested || this.stopped || this.sending || this.turnId !== null ||
        this.pendingMcpCalls.size || this.nativeQuestions.size || this.voiceLease) return false;
    // Fence before yielding so an active goal cannot retain the source writer.
    this.stop();
    this.options.finish(false, true);
    return true;
  }
  private async completeTurn(voicePreparation = false): Promise<void> {
    if (this.releaseAtTurnBoundary()) return;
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
      this.emit({ type: 'turn.completed', usage: this.usage, ...(voicePreparation && !completedTurnId ? { voicePreparation: true } : {}) });
      if (!this.options.resident && !this.voiceLease) {
        this.stop();
        this.options.finish(false);
        return;
      }
      this.idle = true;
      this.stopWatchingNativeChanges();
      if (!this.options.resident) {
        // Keep this process only for this call. Never make a standalone
        // text owner available for a later text reattachment.
        if (!this.voiceTurn) {
          this.voiceBroker!.setOwnedNativeVoiceTurnState(
            this.options.sessionId, this.options.employeeId, this.nativeChild!.childPid, false
          );
        }
        this.voiceTurn = false;
        return;
      }
      if (this.voiceOnlyOwner && !this.voiceLease &&
          !hasPendingVoiceOffer(this.options.sessionId, this.options.employeeId)) {
        this.releaseVoiceOwner();
        return;
      }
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
    const started = performance.now();
    const binding = await captureNativeMcpChildBinding(childPid, command, originalChildIsLive);
    this.reportProtocolTiming('native-child-binding', Math.round(performance.now() - started),
      binding?.processRole ?? 'unverified');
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
