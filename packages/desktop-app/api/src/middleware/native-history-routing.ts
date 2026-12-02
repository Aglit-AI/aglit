import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import type { Request, Response } from 'express';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { NativeHistoryAccessError, isNativeHistoryDeliveryTarget, resolveNativeSessionHistory } from '../services/provider/codex-session-history';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readSessionConfigText } from '@aglit-ai/runtime-api/node/conversations/session-config-cache';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import path from 'node:path';
import type { RemoteAccessRequest } from './remote-api-access-security-middleware';

type Binding = NonNullable<Awaited<ReturnType<typeof resolveNativeSessionHistory>>>;
const requests = new WeakMap<object, Map<string, Binding>>();
const projected = new WeakSet<object>();
const nativeIpcRequests = new WeakSet<object>();
/** Called by the admitted host IPC dispatcher, never from request JSON. */
export const bindNativeHistoryIpcRequest = (req: Request): void => { nativeIpcRequests.add(req); };
export const isNativeHistoryIpcRequest = (req: Request): boolean => nativeIpcRequests.has(req);
export const nativeHistoryRequestBinding = (request: object, sourceSessionId: string): Binding | undefined => requests.get(request)?.get(sourceSessionId);

/** A user-only legacy history grant does not grant the whole employee catalogue. */
export async function assertNativeHistoryRequestAccess(req: Request, storage: FileStorageManager,
  scope?: { employeeId: string; sourceSessionId?: string }): Promise<void> {
  const admitted = req as Request & { registeredDeviceTarget?: unknown; employeeId?: string };
  const local = customerGuestConsoleReceipt(req);
  await local?.assertCurrent();
  if (local || nativeIpcRequests.has(req) || admitted.registeredDeviceTarget && admitted.employeeId ||
      req.socket && isSourceDevelopmentSdkOperator(req, storage.userDataPath)) return;
  const remote = req as RemoteAccessRequest;
  const admittedScope = remote.authorizedSessionEventScope;
  if (scope && admittedScope?.deviceId === getLocalSessionDeviceId()) {
    const owner = await readComputerUseHistoryOwner(storage.userDataPath, admittedScope.deviceId, scope.employeeId) ??
      await readInstalledDesktopOwner(storage, admittedScope.deviceId, scope.employeeId);
    if (remote.authorizedSessionEventScope !== admittedScope) throw new NativeHistoryAccessError('Remote history authority changed');
    if (owner && owner.email === remote.remoteUser?.email?.trim().toLowerCase()) return;
    if (scope.sourceSessionId && admittedScope.canAccessAttention?.({ employeeId: scope.employeeId,
        sessionId: scope.sourceSessionId, recipientEmails: [] })) return;
  }
  throw new NativeHistoryAccessError('Authorized native employee history access required');
}

/** Called only inside/after consolidated admission. The pointer is a lookup, not
 * permission: the original installation, employee, account and chat are rechecked. */
export async function normalizeNativeHistorySelectors(req: Request, storage: FileStorageManager, authorizedEmployeeId?: string, operationId?: string): Promise<void> {
  let bindings = requests.get(req);
  if (!bindings) { bindings = new Map(); requests.set(req, bindings); }
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  const sources = [req.params, req.query, body, body?.context, body?.target, body?.params?.context].filter(Boolean) as Record<string, unknown>[];
  for (const source of sources) {
    for (const key of ['sessionId', 'session_id', 'targetSessionId', 'chatSessionId', 'conversationSessionId']) {
      const id = source[key];
      if (typeof id !== 'string') continue;
      const native = await resolveNativeSessionHistory(storage, id, authorizedEmployeeId,
        { readOnly: operationId === 'getChat' });
      if (!native) continue;
      await assertNativeHistoryRequestAccess(req, storage, {
        employeeId: native.scope.catalogueEmployeeId ?? native.scope.employeeId,
        sourceSessionId: native.scope.sourceSessionId,
      });
      await native.scope.assertCurrent();
      if (operationId !== 'getChat' && !isNativeHistoryDeliveryTarget(native.scope, native.binding))
        throw new NativeHistoryAccessError('This native fork is read-only because another thread owns its delivery alias');
      const alias = native.scope.sourceSessionId;
      const existing = bindings.get(alias);
      if (existing && existing.binding.threadId !== native.binding.threadId) throw Error('Conflicting native threads in one request');
      bindings.set(alias, native);
      source[key] = alias;
    }
  }
}

/**
 * Device-wide activity already passed authorization for the live delivery session.
 * Use only its selected thread and an exact reciprocal pointer. Catalogue forks
 * and foreign profiles never inherit activity from the delivery session.
 */
export function readNativeActivityThreadId(
  storage: FileStorageManager, employeeId: string, sourceSessionId: string
): string | undefined {
  const safeId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
  if (!safeId.test(employeeId) || !safeId.test(sourceSessionId)) return;
  try {
    const sourcePath = getAgentSessionPath(storage, employeeId, sourceSessionId, { ensureParent: false });
    const source = JSON.parse(readSessionConfigText(path.join(sourcePath, 'session-config.json')) ?? 'null');
    const binding = source?.nativeCodexHistory;
    const threadId = binding?.threadId;
    const deviceId = getLocalSessionDeviceId();
    if (!binding || !deviceId || source?.employeeId !== employeeId || source.deviceId !== deviceId ||
        binding.employeeId !== employeeId || binding.originalDeviceId !== deviceId ||
        typeof threadId !== 'string' || threadId === sourceSessionId || !safeId.test(threadId)) return;
    const pointerPath = storage.getFullFilePath(['sessions', threadId, 'session-config.json'], { ensureParent: false });
    const pointer = JSON.parse(readSessionConfigText(pointerPath) ?? 'null');
    const selected = pointer?.nativeCodexHistory;
    if (pointer?.sessionId === threadId && pointer.nativeHistorySourceSessionId === sourceSessionId &&
        pointer.employeeId === employeeId && pointer.deviceId === deviceId &&
        selected?.threadId === threadId && selected.employeeId === employeeId &&
        selected.originalDeviceId === deviceId && selected.accountNamespace === binding.accountNamespace &&
        selected.originalCodexHome === binding.originalCodexHome) return threadId;
  } catch { /* An unavailable presentation pointer leaves the original activity intact. */ }
}

function project(value: any, threadIdForSession: (sessionId: string) => string | undefined, conversation = false, depth = 0): any {
  if (!value || typeof value !== 'object' || depth > 6) return value;
  if (Array.isArray(value)) return value.map(item => project(item, threadIdForSession, conversation, depth + 1));
  const result = { ...value };
  for (const key of ['sessionId', 'session_id', 'chatSessionId', 'conversationSessionId']) {
    const threadId = typeof result[key] === 'string' ? threadIdForSession(result[key]) : undefined;
    if (threadId) result[key] = threadId;
  }
  if (conversation && typeof result.id === 'string') result.id = threadIdForSession(result.id) ?? result.id;
  for (const key of ['conversation', 'chat', 'summaries', 'defaultSummaries', 'sessions', 'message', 'messages', 'data', 'event', 'snapshot', 'pausedAction']) {
    if (result[key] !== undefined) result[key] = project(result[key], threadIdForSession,
      ['conversation', 'chat', 'summaries', 'defaultSummaries', 'sessions'].includes(key), depth + 1);
  }
  return result;
}

export function projectNativeActivity<T>(value: T, sourceSessionId: string, threadId: string): T {
  return project(value, sessionId => sessionId === sourceSessionId ? threadId : undefined);
}

/** Keep native public identities while the existing metadata/tool owner uses its
 * durable original chat key. No init, transcript replay or new conversation. */
export function projectNativeHistoryResponse(req: Request, res: Response): void {
  const bindings = requests.get(req);
  if (!bindings?.size || projected.has(res)) return;
  projected.add(res);
  const threadIdForSession = (sessionId: string) => bindings.get(sessionId)?.binding.threadId;
  const json = res.json.bind(res);
  res.json = ((value: unknown) => json(project(value, threadIdForSession))) as typeof res.json;
  const write = res.write.bind(res);
  res.write = ((chunk: any, ...args: any[]) => {
    if (typeof chunk === 'string' && chunk.startsWith('data:')) {
      const newline = chunk.indexOf('\n');
      const end = newline < 0 ? chunk.length : newline;
      try { chunk = 'data: ' + JSON.stringify(project(JSON.parse(chunk.slice(5, end)), threadIdForSession)) + chunk.slice(end); }
      catch { /* Non-JSON heartbeat/control data keeps the original transport path. */ }
    }
    return (write as any)(chunk, ...args);
  }) as typeof res.write;
}
