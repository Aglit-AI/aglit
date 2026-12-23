import { BrowserWindow, dialog, type WebContents } from 'electron';
import type { Request } from 'express';
import { container } from 'tsyringe';
import type { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import type { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { SystemSettingsService } from '../system-settings-service';
import { requireBiometricToolApproval } from '../tool/first-party-providers/system/tools/biometric-approval';
import { requireApplicationAuthorization } from '../user/account-server-service';

type Review = (entry: PendingApprovalEntry, approvals: PausedToolService) => Promise<void>;
// Main and source-API bundles may load separate copies inside the original native process.
const native = globalThis as typeof globalThis & { __aglitAccessReviews?: WeakMap<Request, Review> };
export const nativeAccessReviews = native.__aglitAccessReviews ??= new WeakMap<Request, Review>();

export async function confirmNativeAccessChange(input: {
  enable: boolean;
  email: string;
  settings: SystemSettingsService;
  approvalId: string;
  beforeDecision(): Promise<void>;
  parent?: BrowserWindow;
  signal?: AbortSignal;
  /** Terminal setup bounds the window so its timeout can name it (setup-readiness.cjs announces the wait). */
  timeoutMs?: number;
}): Promise<boolean> {
  const verb = input.enable ? 'Enable' : 'Disable';
  const message = verb + ' Anywhere Access on this computer?';
  // Window and outcome only: never the signed-in account, a code or a token.
  const log = (event: string) => console.info('[setup-approval] “' + message + '” window ' + event);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  input.signal?.addEventListener('abort', cancel, { once: true });
  if (input.signal?.aborted) cancel();
  let timedOut = false;
  const timer = input.timeoutMs ? setTimeout(() => { timedOut = true; cancel(); }, input.timeoutMs) : undefined;
  const options: Electron.MessageBoxOptions = {
    type: 'question', buttons: ['Cancel', verb], defaultId: 0, cancelId: 0, signal: controller.signal,
    message,
    detail: 'Signed in as ' + input.email + '. ' + (input.enable
      ? 'Approved devices will be able to connect remotely.' : 'Remote connections will be disabled.'),
  };
  try {
    await input.beforeDecision();
    log('opened' + (input.timeoutMs ? '; waiting ' + input.timeoutMs / 60_000 + ' minutes' : ''));
    const result = await (input.parent ? dialog.showMessageBox(input.parent, options) : dialog.showMessageBox(options));
    if (timedOut) {
      log('timed out');
      throw Error('Timed out waiting for the “' + message + '” window on this computer\'s own desktop. Nobody answered it within ' +
        input.timeoutMs! / 60_000 + ' minutes. On a virtual machine it opens on the VM\'s own screen. Open that screen, run the command again and choose “' + verb + '”.');
    }
    if (result.response !== 1) {
      log(controller.signal.aborted ? 'closed because the request stopped' : 'answered: cancel');
      return false;
    }
    log('answered: ' + verb);
  } finally {
    if (timer) clearTimeout(timer);
    input.signal?.removeEventListener('abort', cancel);
  }
  await input.beforeDecision();
  // Asks only on a Mac with Touch ID approval turned on; each attempt waits 20 seconds.
  const biometric = await requireBiometricToolApproval({ cacheKey: input.approvalId, reason: verb + ' Anywhere Access',
    systemSettingsService: input.settings });
  if (!biometric.success) {
    log('Touch ID check was not confirmed');
    throw Error('Touch ID for “' + verb + ' Anywhere Access” was not confirmed on this computer. It waits about 20 seconds after you choose “' +
      verb + '”. Run the command again and confirm Touch ID or your password when macOS asks.');
  }
  await input.beforeDecision();
  return true;
}

export async function prepareNativeAccessReview(contents: WebContents, ownsFrame: () => boolean,
  employeeId: string, sessionId: string, enable: boolean): Promise<Review> {
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const settings = container.resolve<SystemSettingsService>('SystemSettingsService');
  const employees = container.resolve<EmployeeManagementService>('EmployeeManagementService');
  const identity = async () => {
    if (!ownsFrame()) throw Error('Open Anywhere Access in the original app window.');
    const auth = await requireApplicationAuthorization(storage);
    const deviceId = (await settings.getSettings()).remoteAccessDeviceId;
    const owner = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
    if (!deviceId || (owner && (owner.userId !== auth.session.user.id || owner.deviceId !== deviceId)) ||
        (await employees.getInstalledEmployee()).id !== employeeId)
      throw Error('Original Computer Use owner required.');
    return { email: auth.session.user.email, binding: JSON.stringify([auth.origin, auth.session.user.id,
      auth.credentials.sessionId, deviceId, employeeId]) };
  };
  const original = await identity();
  const action = enable ? 'enable_anywhere_access' : 'disable_anywhere_access';
  return async (entry, approvals) => {
    const pending = approvals.getPendingApproval(entry.id);
    const check = async () => {
      if (!pending || approvals.getPendingApproval(entry.id) !== pending || !approvals.hasExecutionOwner(entry.id) ||
          pending.sessionId !== sessionId || pending.employeeId !== employeeId || pending.toolName !== 'p1_system' ||
          pending.arguments.action !== action || pending.riskScore !== 85 || pending.isRemoteSession ||
          (await identity()).binding !== original.binding || !ownsFrame()) throw Error('Access request changed.');
    };
    try {
      await check();
      const parent = BrowserWindow.fromWebContents(contents);
      if (!parent || parent.isDestroyed()) throw Error('Original application window unavailable.');
      if (!await confirmNativeAccessChange({ enable, email: original.email, settings, approvalId: entry.id,
        beforeDecision: check, parent })) {
        await employees.rejectPendingTool(employeeId, entry.id, 'Cancelled in local settings.');
        return;
      }
      await employees.approvePendingTool(employeeId, entry.id, undefined, {
        beforeDecision: check, validate: current => {
          if (current !== pending || !ownsFrame()) throw Error('Original access request unavailable.');
        },
      });
    } catch {
      if (pending && approvals.getPendingApproval(entry.id) === pending)
        await employees.rejectPendingTool(employeeId, entry.id, 'Anywhere Access was not approved in local settings.');
    }
  };
}
