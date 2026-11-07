import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { matchRoute } from '@aglit-ai/types';
import { container } from 'tsyringe';
import type { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { getAuthenticatedRemoteChannel } from './remote-channel-principal';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';

type TerminalOperation = 'stream' | 'read' | 'input' | 'resize';
type Terminal = NonNullable<ReturnType<TerminalService['getSession']>>;
type Receipt = Readonly<{ windowId: string; operation: TerminalOperation; terminal: Terminal;
  employeeId: string; sessionId: string; deviceId: string;
  principal: 'local-sdk-operator' | 'remote-viewer'; actorEmail?: string }>;
const receipts = new WeakMap<Request, Receipt>();
const operations: Record<string, TerminalOperation> = {
  streamSetupTerminal: 'stream', streamSetupTerminalSystem: 'stream',
  readSetupTerminalHistory: 'read', readSetupTerminalHistorySystem: 'read',
  inputSetupTerminal: 'input', inputSetupTerminalSystem: 'input',
  resizeSetupTerminal: 'resize', resizeSetupTerminalSystem: 'resize',
  streamTerminalSessionPublic: 'stream', streamTerminalSessionPublicPost: 'stream',
  sendTerminalInputPublic: 'input', resizeTerminalSessionPublic: 'resize',
};

/** Generated route metadata is the source of truth for the protected operation. */
export function getTerminalOperation(method: string, routePath: string) {
  const matched = matchRoute(method, routePath);
  const operation = matched ? operations[matched.operationId] : undefined;
  return operation && matched?.params.windowId ? { operation, windowId: matched.params.windowId, ...(matched.operationId.includes('Setup') ? { setup: true } : {}) } : null;
}

async function bindStoredTerminal(req: Request, target: { windowId: string; operation: TerminalOperation; setup?: boolean },
  principal: Receipt['principal'], deviceId: string, authorizedEmployeeId?: string, actorEmail?: string): Promise<void> {
  if (!deviceId || deviceId !== getLocalSessionDeviceId()) throw new Error('Terminal runtime denied');
  const terminal = (container.resolve('TerminalService') as TerminalService).getSession(target.windowId);
  if (!terminal?.employeeId || !terminal.sessionId ||
      (authorizedEmployeeId && authorizedEmployeeId !== terminal.employeeId)) throw new Error('Terminal owner denied');
  for (const source of [req.body, req.query]) {
    if (!source || typeof source !== 'object') continue;
    if (source.employeeId !== undefined && source.employeeId !== terminal.employeeId) throw new Error('Conflicting terminal actor selector');
    if (source.sessionId !== undefined && source.sessionId !== terminal.sessionId) throw new Error('Conflicting terminal chat selector');
    if (source.deviceId !== undefined && source.deviceId !== deviceId) throw new Error('Conflicting terminal runtime selector');
  }
  assertCanonicalChatScope({ userDataPath: container.resolve(FileStorageManager).userDataPath,
    sessionId: terminal.sessionId, authorizedEmployeeId: terminal.employeeId,
    requirePersistedScope: true, authorizedDeviceId: deviceId, ...(target.setup ? { requiredPurpose: 'setup-terminal' as const } : {}) });
  const terminalService = container.resolve('TerminalService') as TerminalService;
  if (!terminal.profileId) throw new Error('Stored terminal has no canonical profile admission');
  const context = { id: `terminal-ui-${randomUUID()}`, employeeId: terminal.employeeId,
    sessionId: terminal.sessionId, persistExecution: true, source: 'terminal_ui',
    metadata: { userInitiated: true, localSdkOperator: principal === 'local-sdk-operator',
      ...(actorEmail ? { remoteAuth: { userEmail: actorEmail } } : {}) } };
  const nativeAdmission = await terminalService.admitRegistryTerminal(context, terminal.profileId);
  await terminalService.refreshRegistryTerminalAdmission(target.windowId, context, nativeAdmission.receipt);
  receipts.set(req, Object.freeze({ ...target, terminal, employeeId: terminal.employeeId,
    sessionId: terminal.sessionId, deviceId, principal, ...(actorEmail ? { actorEmail } : {}) }));
}

/** Called only by consolidated local SDK authorization after credential validation. */
export async function admitLocalTerminalOperation(req: Request, target: { windowId: string; operation: TerminalOperation; setup?: boolean }): Promise<void> {
  if (!isAuthenticatedLocalSdkRequest(req)) throw new Error('Authenticated local operator required');
  await bindStoredTerminal(req, target, 'local-sdk-operator', getLocalSessionDeviceId());
}

/** Called after encrypted remote-channel and registered runtime/workspace admission. */
export async function admitRemoteTerminalOperation(req: Request, target: { windowId: string; operation: TerminalOperation; setup?: boolean },
  scope: { deviceId: string; workspaceId: string; authorizedEmployeeId: string; actorEmail: string }): Promise<void> {
  if (target.setup) throw new Error('Setup terminals require the authenticated local operator transport');
  if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !scope.actorEmail ||
      !scope.workspaceId || !scope.authorizedEmployeeId) throw new Error('Authenticated remote viewer required');
  await bindStoredTerminal(req, target, 'remote-viewer', scope.deviceId, scope.authorizedEmployeeId, scope.actorEmail);
}

/** A JSON field or copied ID can never fabricate this request-object receipt. */
export function requireTerminalOperation(req: Request, terminalService: TerminalService,
  windowId: string, operation: TerminalOperation): Receipt {
  const receipt = receipts.get(req);
  const terminal = receipt ? terminalService.getSession(windowId) : undefined;
  if (!receipt || receipt.windowId !== windowId || receipt.operation !== operation ||
      terminal !== receipt.terminal || terminal.employeeId !== receipt.employeeId ||
      terminal.sessionId !== receipt.sessionId || receipt.deviceId !== getLocalSessionDeviceId()) {
    throw new Error('Authorized terminal operation required');
  }
  return receipt;
}
