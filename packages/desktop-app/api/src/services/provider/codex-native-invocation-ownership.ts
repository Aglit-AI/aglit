import type { CodexHistoryOwner } from '@aglit-ai/runtime-api/provider/codex-history';
import { type CodexAmbientContext } from './codex-native-ambient-context';
import type { CodexTurnModelOptions } from '@aglit-ai/runtime-api/provider/codex-adapter';
import fs from 'fs';
import { scopedCodexHistoryRequest } from '@aglit-ai/runtime-api/provider/codex-scoped-history';
import path from 'path';
import type {
  PendingUserMessageEntry,
  NativeUserSubmissionBoundary,
} from '../chat/pending-user-message-service';
import { CodexNativeConversation } from './codex-native-invocation-conversation';

// Error-only launch metadata: never include arguments, environment or prompt content.
export function nativeSpawnPathMetadata(value: string) {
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

export type NativeStartupDiagnostics = {
  childPid: number | null;
  stdoutChars: number;
  stderrChars: number;
  stdoutLines: number;
  bufferedStdoutChars: number;
  stdinDestroyed: boolean;
  childClosed: boolean;
};

export const activeNativeConversations = new Map<string, CodexNativeConversation>();
/** The caller must first persist the matching provider lease as releasing. */
export function requestDeferredCodexProviderRelease(sessionId: string, employeeId: string, pid: number): void {
  activeNativeConversations.get(sessionId)?.requestProviderRelease(employeeId, pid);
}

const pendingNativeVoiceOffers = new Map<string, { employeeId: string; callId: string; abort: AbortController }>();

export function hasPendingVoiceOffer(sessionId: string, employeeId: string): boolean {
  const offer = pendingNativeVoiceOffers.get(sessionId);
  return offer?.employeeId === employeeId && !offer.abort.signal.aborted;
}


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
  while ((!owner || owner.isPreparingVoiceOwner()) && !signal.aborted && Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 100));
    owner = activeNativeConversations.get(sessionId);
  }
  return signal.aborted || owner?.isPreparingVoiceOwner() ? undefined : owner;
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
    while (current && !current.isPreparingVoiceOwner() && !current.isReadyForVoice(options.employeeId) &&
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
    const broker = await import('../chat/chat-orchestrator-service');
    await options.assertAuthorized();
    if (pending.abort.signal.aborted) throw new Error('Voice start was cancelled');
    if (activeNativeConversations.get(options.sessionId) !== owner)
      throw new Error('The original native chat owner changed');
    starting = true;
    const answer = await owner.startVoice(options.employeeId, options.input, options.assertAuthorized, broker);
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
    if (pendingNativeVoiceOffers.get(options.sessionId) === pending) {
      pendingNativeVoiceOffers.delete(options.sessionId);
      activeNativeConversations.get(options.sessionId)?.releaseVoiceOwner();
    }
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
