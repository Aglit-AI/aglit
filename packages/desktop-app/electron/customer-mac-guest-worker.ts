import os from 'node:os';
import path from 'node:path';
import { createCustomerMacGuestModelWorker as createWorker } from './customer-mac-guest-models';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';
import type { CustomerGuestWorkerComposition } from './customer-guest-service-contract';

/** Separately bundled verified generation; never imported by the native broker. */
export async function createCustomerMacGuestModelWorker(composition: CustomerGuestWorkerComposition) {
  let phase: 'native-resources' | 'codex-resolution' | 'factory' = 'native-resources';
  try {
    if (process.platform !== 'darwin' || !path.isAbsolute(process.resourcesPath ?? '')) throw new Error('Actual native guest resources required');
    const nodePath = path.join(process.resourcesPath, 'app.asar.unpacked/dist-electron/runtime/node');
    phase = 'codex-resolution';
    const command = resolveCodexNativeCommand(nodePath, [path.join(process.resourcesPath, 'app.asar.unpacked/node_modules/@openai/codex/bin/codex.js')], process.env);
    if (command.command === nodePath || command.args.length) throw new Error('Reviewed native guest Codex unavailable');
    phase = 'factory';
    return await createWorker({ ...composition, profile: path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile'),
      nodePath, codexCliPath: command.command });
  } catch (error) {
    // This export is refreshed with each admitted worker generation, including
    // when its long-lived broker still has the previous diagnostics implementation.
    // Only fixed messages select closed reasons; no exception text or stack is logged.
    try {
      const reasons = {
        'Actual native guest resources required': 'native-resources-unavailable',
        'Reviewed native guest Codex unavailable': 'native-codex-unavailable',
        'Unsupported native launcher metadata': 'native-launcher-metadata-invalid',
        'Invalid package install identity': 'native-launcher-identity-invalid',
        'Unsupported native launcher ancestor depth': 'native-launcher-depth-invalid',
        'Native Mac VM required': 'native-mac-required',
        'Fixed native guest profile required': 'guest-profile-mismatch',
        'Original native guest enrollment changed': 'guest-owner-changed',
        'Private guest directory required': 'guest-directory-unavailable',
        'Fixed guest private file required': 'guest-file-scope-invalid',
        'Native guest private parents required': 'guest-parent-unavailable',
        'Original guest private file required': 'guest-file-unavailable',
        'Guest private file changed': 'guest-file-changed',
        'Original copied guest account required': 'copied-account-unavailable',
        'Copied guest account changed': 'copied-account-changed',
        'Original guest ChatGPT session unavailable': 'codex-session-unavailable',
        'Native guest models unavailable': 'model-worker-unavailable',
        'Canonical capture Node required': 'capture-node-unavailable',
        'Original capture migration receipt required': 'capture-receipt-invalid',
        'Original development permission receipt required': 'development-permission-receipt-invalid',
        'Protected capture helper directory required': 'capture-helper-unavailable',
        'Capture migration custody changed': 'capture-custody-changed',
        'Admitted capture migration source required': 'capture-source-unavailable',
        'Native capture migration completion unavailable': 'capture-migration-incomplete',
        'Native capture permission helper failed': 'capture-helper-failed',
        'Native capture scope unavailable': 'capture-scope-unavailable',
        'Original development permission scope required': 'development-permission-scope-unavailable',
        'Original development permission image changed': 'development-permission-image-changed',
      } as const;
      const message = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'message')?.value : undefined;
      const reason = typeof message === 'string' && Object.hasOwn(reasons, message) ? reasons[message as keyof typeof reasons] : 'unclassified';
      const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
      const nativeCode = ['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'ENOENT', 'EIO', 'EROFS', 'EBADF', 'EAGAIN', 'EWOULDBLOCK', 'ETIMEDOUT', 'ECONNREFUSED', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED', 'CUSTOMER_CODEX_LEGACY_SESSION_PRESERVED', 'CUSTOMER_GROK_LEGACY_SESSION_PRESERVED'].includes(code) ? code : null;
      const category = error instanceof TypeError ? 'type' : error instanceof SyntaxError ? 'syntax' :
        error instanceof RangeError ? 'range' : error instanceof Error ? 'error' : 'unknown';
      console.warn('[CustomerGuestModelWorker]', { kind: 'aglit-guest-worker-startup-failure-v1', layer: 'worker-export', phase, reason, category, nativeCode });
    } catch { /* Diagnostics cannot replace the original admission failure. */ }
    throw error;
  }
}
