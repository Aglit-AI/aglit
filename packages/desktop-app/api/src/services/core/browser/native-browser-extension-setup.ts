import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { browserExtensionRuntime } from '../../../utils/browser-extension-runtime';
import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../../agent/employee-management-service';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../../user/customer-guest-local-owner';
import { hasNativeBrowserExtensionFileAccess } from './native-browser-extension-file-access';

export class NativeBrowserExtensionDisabledError extends Error {
  constructor() { super('The bundled Aglit AI extension is disabled; its setting was preserved.'); }
}
export class NativeBrowserExtensionFileAccessRequiredError extends Error {
  constructor() { super('In Chrome, open Aglit AI extension Details and enable Allow access to file URLs.'); }
}

/** Startup uses the same admitted owner as tool execution. Installation belongs
 * to the existing bundled-extension installer, never to a tool request. */
export async function ensureConfiguredNativeBrowserExtension(expectedEmployeeId?: string): Promise<boolean> {
  const storage = container.resolve(FileStorageManager);
  const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(getLocalSessionDeviceId());
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ employeeId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  const employeeId = installed?.employeeId ?? (owner && matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) ? configuration?.employeeId : undefined);
  if (!employeeId || expectedEmployeeId !== undefined && employeeId !== expectedEmployeeId) return false;
  return ensureNativeBrowserExtension('', employeeId, true);
}

async function requireNativeBrowserInstallationOwner(employeeId: string) {
  const storage = container.resolve(FileStorageManager);
  const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(getLocalSessionDeviceId());
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ employeeId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  if (installed?.employeeId !== employeeId && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration?.employeeId !== employeeId))
    throw new Error('Original native browser setup owner is unavailable.');
}

/** Inspect the actual combined extension and its registered native transport.
 * No official-extension fallback, preference edits, or machine policy changes. */
export async function ensureNativeBrowserExtension(_source: string, employeeId: string, requireFileAccess = false): Promise<boolean> {
  const enrolled = process.env.AGLIT_LOCAL_GUEST === '1' ||
    readInstalledEmployeeIdentity(PathManager.getUserDataPath()) !== null;
  if (enrolled) await requireNativeBrowserInstallationOwner(employeeId);
  const userData = PathManager.getUserDataPath();
  const { host, nativeHost } = browserExtensionRuntime();
  const extension = host.inspect(userData);
  if (extension.disabled) throw new NativeBrowserExtensionDisabledError();
  if (!extension.installed || !extension.enabled) return false;
  const file = host.nativeManifest('chrome');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Original native browser registration required');
  const registration = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (registration.name !== nativeHost || registration.type !== 'stdio' ||
      !path.isAbsolute(registration.path) || !fs.statSync(registration.path).isFile() ||
      !Array.isArray(registration.allowed_origins) || !registration.allowed_origins.includes(`chrome-extension://${extension.id}/`))
    throw new Error('Register the bundled Aglit AI extension through browser setup.');
  if (requireFileAccess) {
    if (!extension.profile) throw new Error('Original installed browser profile is unavailable.');
    const profile = process.platform === 'darwin' ? path.join(process.env.HOME!, 'Library/Application Support/Google/Chrome', extension.profile)
      : process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA!, 'Google/Chrome/User Data', extension.profile)
      : path.join(process.env.HOME!, '.config/google-chrome', extension.profile);
    const allowed = ['Preferences', 'Secure Preferences'].some(name => {
      try { return hasNativeBrowserExtensionFileAccess(profile, path.join(profile, name), extension.id); }
      catch { return false; }
    });
    if (!allowed) throw new NativeBrowserExtensionFileAccessRequiredError();
  }
  if (enrolled) await requireNativeBrowserInstallationOwner(employeeId);
  return true;
}

export async function awaitNativeBrowserExtension(source: string, employeeId: string, assertLive: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted(); await assertLive();
  if (!await ensureNativeBrowserExtension(source, employeeId)) throw new Error('Install and enable the bundled Aglit AI extension before using browser tools.');
  signal?.throwIfAborted(); await assertLive();
}
