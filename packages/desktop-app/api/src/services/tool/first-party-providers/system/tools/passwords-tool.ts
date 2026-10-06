import { container } from 'tsyringe';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { getManagedWorkspaceDeviceAssignments } from '../../../../workspace/workspace-service';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeInventoryAssignments,
} from '../../../../devices/registered-device-service';
import { resolveWorkspaceScope } from './workspace-scope';
import { ChromeExtensionService } from '../../../../core/browser/chrome-extension-service';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { allowsGoogleAppPasswordTransfer, autologinScope, exactHttpsOrigin, selectAutologinCredential } from './managed-autologin';
import registeredDeviceCatalog from '../../../../../../../../public-api/src/worker/registered-device-catalog.json';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const DEFAULT_IPHONE_USERNAME = 'iphone';

/** Keep policy diagnostics in audited metadata, with an actionable visible result. */
const passwordResultText = (result: Record<string, unknown>): string => {
  if (result.success === true) return JSON.stringify(result);
  switch (result.reason) {
    case 'credential_not_configured':
      return 'No saved credential is configured for this account. Save a credential for this account or sign in manually.';
    case 'credential_policy_denied':
      return 'No usable saved credential is available for this account in this workspace. Sign in manually to continue.';
    case 'authenticated_credential_scope_required':
      return 'Sign in to Aglit and select the account’s workspace before using saved credentials.';
    case 'credential_transfer_policy_denied':
      return 'App-password transfer is not configured for this account and these browser tabs. Configure the account’s transfer access before retrying.';
    case 'execution_cancelled':
      return 'Password action cancelled. No credential was used.';
    case 'invalid_login_target':
    case 'invalid_transfer_target':
      return 'Choose the account’s HTTPS sign-in page and its exact browser tab before retrying.';
    default:
      return 'The password action could not finish. Check the sign-in page and retry, or sign in manually.';
  }
};

type CredentialRecord = {
  email?: unknown;
  username?: unknown;
  login?: unknown;
  password?: unknown;
  providers?: Record<string, unknown>;
};

type IosDeviceCredentialRecord = {
  name?: unknown;
  udid?: unknown;
  bundleId?: unknown;
  passcode?: unknown;
};

type ManagedDeviceCredentialRecord = {
  deviceId?: unknown;
  deviceName?: unknown;
  iosDevices?: unknown;
};

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeWebsite = (value: unknown): string | null => {
  const raw = toNonEmptyString(value);
  if (!raw) {
    return null;
  }
  const lower = raw.toLowerCase();
  if (
    lower === 'google' ||
    lower === 'gmail' ||
    lower === 'docs' ||
    lower === 'sheets' ||
    lower === 'drive' ||
    lower.includes('accounts.google.') ||
    lower.includes('gmail.') ||
    lower.includes('docs.google.') ||
    lower.includes('sheets.google.') ||
    lower.includes('drive.google.')
  ) {
    return 'google';
  }
  if (lower === 'github' || lower.includes('github.')) {
    return 'github';
  }
  if (lower === 'vercel' || lower.includes('vercel.')) {
    return 'vercel';
  }
  return lower.replace(/^https?:\/\//, '').split('/')[0] || lower;
};

const credentialUsername = (record: CredentialRecord): string | null =>
  toNonEmptyString(record.email) ??
  toNonEmptyString(record.username) ??
  toNonEmptyString(record.login);

const findSingleAccountsFile = (root: string): string | null => {
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const accountsFiles = entries
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(root, entry.name, 'accounts.json'))
      .filter(candidate => fs.existsSync(candidate));
    return accountsFiles.length === 1 ? accountsFiles[0] : null;
  } catch {
    return null;
  }
};

const resolveDeviceId = (): string =>
  toNonEmptyString(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) ??
  toNonEmptyString(process.env.AGLIT_MANAGED_DEVICE_ID) ??
  crypto
    .createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

const resolveAccountsPath = (deviceId: string): string | null => {
  const explicitAccountFile = toNonEmptyString(process.env.AGLIT_MANAGED_DEVICE_ACCOUNTS_FILE);
  if (explicitAccountFile) {
    return path.resolve(explicitAccountFile);
  }

  const accountRoot = toNonEmptyString(process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT);
  if (accountRoot) {
    return path.join(path.resolve(accountRoot), deviceId, 'accounts.json');
  }

  const secretRoot = toNonEmptyString(process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT);
  if (secretRoot) {
    return path.join(path.resolve(secretRoot), 'accounts', deviceId, 'accounts.json');
  }

  const appDataRoot =
    toNonEmptyString(process.env.AGLIT_USER_DATA_PATH) ??
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI')
      : process.platform === 'win32'
        ? path.join(
            process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
            'Aglit AI'
          )
        : path.join(os.homedir(), '.config', 'Aglit AI'));
  const runtimeAccountsPath = path.join(appDataRoot, 'managed-accounts', deviceId, 'accounts.json');
  if (fs.existsSync(runtimeAccountsPath)) {
    return runtimeAccountsPath;
  }
  const singleRuntimeAccountsPath = findSingleAccountsFile(
    path.join(appDataRoot, 'managed-accounts')
  );
  if (singleRuntimeAccountsPath) {
    return singleRuntimeAccountsPath;
  }

  return null;
};

const resolveManagedDeviceRegistryPath = (): string | null => {
  const explicitPath = toNonEmptyString(process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE);
  if (explicitPath) {
    return path.resolve(explicitPath);
  }

  let current = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(
      current,
      'packages',
      'public-api',
      'src',
      'worker',
      'managed-device-registry.json'
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
};

/** Tool execution authentication is enforced before this adapter. Resolve device
 * credentials only within the persisted session workspace and code assignment. */
const readManagedIosPasscode = async (
  requestedUsername: string,
  context?: ToolExecutionContext
): Promise<{ username: string; password: string; source: string } | null> => {
  if (!context?.agentId || !context.sessionId) return null;
  const storage = container.resolve(FileStorageManager);
  const scope = await resolveWorkspaceScope(storage, {}, context);
  // Default workspace selection is presentation convenience, not secret scope.
  if (scope.workspaceIdSource !== 'session' || !scope.workspaceId) return null;
  const hostDeviceId = resolveDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  const deviceScope = {
    workspaceId: scope.workspaceId,
    agentId: context.agentId,
    primaryLaptopDeviceId: hostDeviceId,
  };
  const inventory = resolveEmployeeDeviceInventory(
    registeredDeviceCatalog,
    selectEmployeeInventoryAssignments(assignments, deviceScope),
    deviceScope
  );
  const catalog = normalizeRegisteredDeviceCatalog(registeredDeviceCatalog);
  const requested = requestedUsername.toLowerCase();
  const candidates = inventory.devices.flatMap(device => {
    if (device.platform !== 'ios') return [];
    const registration = catalog.runtimeRegistrations.find(
      entry => entry.deviceId === device.deviceId
    );
    const connection = registration?.connection;
    if (
      !connection ||
      connection.transport !== 'ios_bridge' ||
      connection.hostDeviceId !== hostDeviceId
    )
      return [];
    if (
      requested !== DEFAULT_IPHONE_USERNAME &&
      ![device.deviceId, device.displayName, connection.udid].some(
        value => value.toLowerCase() === requested
      )
    )
      return [];
    return [{ device, connection }];
  });
  // Generic 'iphone' is safe only when exactly one assigned iPhone is eligible.
  if (candidates.length !== 1) return null;
  const { device, connection } = candidates[0];
  const envUdid = toNonEmptyString(process.env.AGLIT_IOS_DEVICE_UDID);
  const envPasscode = toNonEmptyString(process.env.AGLIT_IOS_DEVICE_PASSCODE);
  if (envPasscode && envUdid === connection.udid) {
    return { username: device.displayName, password: envPasscode, source: 'environment' };
  }
  // Legacy registry remains a private credential store during migration. It no
  // longer supplies device selection, employee assignment, or transport routing.
  const registryPath = resolveManagedDeviceRegistryPath();
  if (!registryPath || !fs.existsSync(registryPath)) return null;
  const payload: unknown = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  const records = Array.isArray(payload) ? (payload as ManagedDeviceCredentialRecord[]) : [];
  const secrets = records.flatMap(record => {
    if (toNonEmptyString(record.deviceId) !== hostDeviceId) return [];
    const entries = Array.isArray(record.iosDevices)
      ? (record.iosDevices as IosDeviceCredentialRecord[])
      : [];
    return entries.filter(entry => toNonEmptyString(entry.udid) === connection.udid);
  });
  if (secrets.length !== 1) return null;
  const passcode = toNonEmptyString(secrets[0].passcode);
  return passcode
    ? {
        username: device.displayName,
        password: passcode,
        source: 'registered-device:' + device.deviceId,
      }
    : null;
};

const readManagedCredential = (
  website: string,
  requestedUsername: string
): { username: string; password: string; source: string } | null => {
  const deviceId = resolveDeviceId();
  const accountsPath = resolveAccountsPath(deviceId);
  if (!accountsPath || !fs.existsSync(accountsPath)) {
    return null;
  }

  const payload = JSON.parse(fs.readFileSync(accountsPath, 'utf8')) as {
    deviceId?: unknown;
    accounts?: unknown;
    providerAccounts?: unknown;
  };
  const normalizedRequestedUsername = requestedUsername.toLowerCase();
  const records: CredentialRecord[] = [];

  const pushRecord = (key: string | null, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return;
    }
    const record = value as CredentialRecord;
    if (key && key.includes('@') && !credentialUsername(record)) {
      records.push({ ...record, email: key });
      return;
    }
    records.push(record);
  };

  const collect = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        pushRecord(null, entry);
      }
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        pushRecord(key, entry);
      }
    }
  };

  collect(payload.accounts);
  collect(payload.providerAccounts);

  for (const record of records) {
    const topLevelUsername = credentialUsername(record);
    const providerRecordRaw = record.providers?.[website];
    const providerRecord =
      providerRecordRaw &&
      typeof providerRecordRaw === 'object' &&
      !Array.isArray(providerRecordRaw)
        ? (providerRecordRaw as CredentialRecord)
        : null;
    const username = credentialUsername(providerRecord ?? {}) ?? topLevelUsername;
    if (!username || username.toLowerCase() !== normalizedRequestedUsername) {
      continue;
    }
    const password =
      toNonEmptyString(providerRecord?.password) ?? toNonEmptyString(record.password);
    if (!password) {
      continue;
    }
    return {
      username,
      password,
      source: `managed-device-account:${toNonEmptyString(payload.deviceId) ?? deviceId}`,
    };
  }

  return null;
};

/** System credentials belong only to the executing employee's local VM. */
const readManagedSystemCredential = async (
  requestedUsername: string | null,
  context?: ToolExecutionContext
): Promise<{ username: string; password: string; source: string } | null> => {
  if (!context?.agentId || !context.sessionId) return null;
  const storage = container.resolve(FileStorageManager);
  const scope = await resolveWorkspaceScope(storage, {}, context);
  if (scope.workspaceIdSource !== 'session' || !scope.workspaceId) return null;
  const deviceId = resolveDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
  if (!assignments.some(assignment =>
    assignment.agentId === context.agentId && assignment.primaryLaptopDeviceId === deviceId
  )) return null;
  const catalog = normalizeRegisteredDeviceCatalog(registeredDeviceCatalog);
  if (!catalog.devices.some(device => device.descriptor.deviceId === deviceId &&
    device.workspaceIds.includes(scope.workspaceId!) &&
    ['mac', 'win', 'linux'].includes(device.descriptor.platform ?? ''))) return null;
  const username = os.userInfo().username;
  if (requestedUsername && requestedUsername !== username) return null;
  const accountsPath = resolveAccountsPath(deviceId);
  if (!accountsPath || !fs.existsSync(accountsPath)) return null;
  const payload = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
  if (payload?.deviceId !== deviceId) return null;
  const records = [payload.accounts, payload.providerAccounts].flatMap(value =>
    Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []
  );
  const matches = records.flatMap(record => {
    const provider = record?.providers?.system;
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) return [];
    const configuredUsername = credentialUsername(provider) ?? credentialUsername(record);
    const password = toNonEmptyString(provider.password);
    return configuredUsername === username && password ? [{ username, password }] : [];
  });
  if (matches.length !== 1) return null;
  return { ...matches[0], source: `managed-device-system:${deviceId}` };
};

const readEnvCredential = (
  website: string,
  requestedUsername: string
): { username: string; password: string; source: string } | null => {
  const prefix = website.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const username =
    toNonEmptyString(process.env[`AGLIT_E2E_${prefix}_EMAIL`]) ??
    toNonEmptyString(process.env[`${prefix}_EMAIL`]) ??
    toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_EMAIL) ??
    toNonEmptyString(process.env.GOOGLE_EMAIL);
  const password =
    toNonEmptyString(process.env[`AGLIT_E2E_${prefix}_PASSWORD`]) ??
    toNonEmptyString(process.env[`${prefix}_PASSWORD`]) ??
    (website === 'google'
      ? (toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_PASSWORD) ??
        toNonEmptyString(process.env.GOOGLE_PASSWORD))
      : null);

  if (!password || !username || username.toLowerCase() !== requestedUsername.toLowerCase()) {
    return null;
  }

  return {
    username,
    password,
    source: 'environment',
  };
};

export class PasswordsTool extends BaseTool {
  get id(): string {
    return 'p1_passwords';
  }

  get isReadOnly(): string[] {
    return ['get'];
  }

  private async executeAutologin(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const origin = exactHttpsOrigin(args.website);
    const username = toNonEmptyString(args.username) ?? '';
    const tabId = args.tab_id;
    const action = args.action as 'autofill' | 'login';
    const result: Record<string, unknown> = {
      success: false, action, website: origin ?? '', username,
      ...(Number.isInteger(tabId) ? { tab_id: tabId } : {}),
    };
    const finish = (reason: string) => {
      result.reason = reason;
      return { content: [{ type: 'text' as const, text: passwordResultText(result) }],
        isError: false, _meta: { toolName: this.name, result } };
    };
    if (!origin || !username || !Number.isSafeInteger(tabId) || tabId < 1) return finish('invalid_login_target');
    // Runtime dispatch owns tool approval; approvedExecution only marks resumed
    // deferred calls and is absent on ordinary permitted executions.
    if (context?.abortSignal?.aborted) return finish('execution_cancelled');
    if (!context?.agentId || !context.sessionId) return finish('authenticated_credential_scope_required');
    try {
      const storage = container.resolve(FileStorageManager);
      const sessionPath = storage.getFullFilePath([
        'agents', context.agentId, 'sessions', context.sessionId, 'session-config.json',
      ], { ensureParent: false });
      const scope = autologinScope(JSON.parse(fs.readFileSync(sessionPath, 'utf8')));
      if (!scope) return finish('authenticated_credential_scope_required');
      const deviceId = resolveDeviceId();
      const accountsPath = resolveAccountsPath(deviceId);
      const credential = accountsPath ? selectAutologinCredential(
        JSON.parse(fs.readFileSync(accountsPath, 'utf8')), deviceId, scope, username, origin, action === 'login'
      ) : null;
      if (!credential) return finish('credential_policy_denied');
      const bridge = container.resolve(ChromeExtensionService);
      const authorize = () => {
        if (context.abortSignal?.aborted || !accountsPath) return false;
        const currentScope = autologinScope(JSON.parse(fs.readFileSync(sessionPath, 'utf8')));
        if (!currentScope || currentScope.userEmail !== scope.userEmail || currentScope.workspaceId !== scope.workspaceId) return false;
        const current = selectAutologinCredential(JSON.parse(fs.readFileSync(accountsPath, 'utf8')),
          deviceId, currentScope, username, origin, action === 'login');
        return current?.username === credential.username && current.password === credential.password;
      };
      const outcome = await bridge.autofillManagedLogin({
        tabId, origin, username: credential.username, password: credential.password, submit: action === 'login',
      }, authorize);
      // Copy an explicit result allowlist; never trust arbitrary page/transport output.
      result.success = outcome.success === true;
      result.filled_username = outcome.filledUsername === true;
      result.filled_password = outcome.filledPassword === true;
      result.submitted = outcome.submitted === true;
      return finish(outcome.success ? 'form_step_completed' : 'login_form_unavailable_or_unsafe');
    } catch {
      // Exception messages can contain page content or credentials. Keep them local.
      return finish('local_autologin_unavailable');
    }
  }

  private async executeGeneratedTransfer(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const username = toNonEmptyString(args.username) ?? '';
    const senderEmail = toNonEmptyString(args.sender_email) ?? '';
    const result = { success: false, action: 'transfer_google_app_password', website: 'https://mail.google.com',
      username, sender_email: senderEmail,
      ...(Number.isSafeInteger(args.tab_id) && args.tab_id > 0 ? { tab_id: args.tab_id } : {}),
      ...(Number.isSafeInteger(args.source_tab_id) && args.source_tab_id > 0 ? { source_tab_id: args.source_tab_id } : {}),
      filled_password: false, submitted: false, reason: '' };
    const finish = (reason: string) => {
      result.reason = reason;
      return { content: [{ type: 'text' as const, text: passwordResultText(result) }], isError: false,
        _meta: { toolName: this.name, result } };
    };
    if (args.website !== result.website || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail) ||
        ![args.tab_id, args.source_tab_id].every(id => Number.isSafeInteger(id) && id > 0) ||
        args.tab_id === args.source_tab_id) return finish('invalid_transfer_target');
    if (!context?.agentId || !context.sessionId) return finish('authenticated_credential_scope_required');
    try {
      const storage = container.resolve(FileStorageManager);
      const sessionPath = storage.getFullFilePath([
        'agents', context.agentId, 'sessions', context.sessionId, 'session-config.json',
      ], { ensureParent: false });
      const scope = autologinScope(JSON.parse(fs.readFileSync(sessionPath, 'utf8')));
      const accountsPath = resolveAccountsPath(resolveDeviceId());
      if (!scope || !accountsPath) return finish('authenticated_credential_scope_required');
      const browser = container.resolve<BrowserService>('BrowserService');
      const authorize = async () => {
        if (context.abortSignal?.aborted) return false;
        const currentScope = autologinScope(JSON.parse(fs.readFileSync(sessionPath, 'utf8')));
        if (!currentScope || currentScope.userEmail !== scope.userEmail || currentScope.workspaceId !== scope.workspaceId) return false;
        const accounts = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
        // Both provider origins must be explicitly permitted for this account;
        // saved login authority alone does not grant a cross-origin handoff.
        if (!allowsGoogleAppPasswordTransfer(accounts, resolveDeviceId(), currentScope, username)) return false;
        return await browser.hasOwnedExtensionTarget(context.agentId!, context.sessionId!, args.source_tab_id) &&
          await browser.hasOwnedExtensionTarget(context.agentId!, context.sessionId!, args.tab_id);
      };
      if (!(await authorize())) return finish('credential_transfer_policy_denied');
      const outcome = await container.resolve(ChromeExtensionService).transferGoogleAppPassword({
        sourceTabId: args.source_tab_id, tabId: args.tab_id, username, senderEmail,
      }, authorize);
      result.success = outcome.success === true;
      result.filled_password = outcome.filledPassword === true;
      return finish(result.success ? 'credential_transferred_without_submission' : 'credential_transfer_unavailable_or_unsafe');
    } catch { return finish('local_credential_transfer_unavailable'); }
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const permittedKeys = new Set(['action', 'website', 'username', 'tab_id', 'source_tab_id', 'sender_email',
      'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request',
      'x_aglit_ai_final_response', 'x_aglit_ai_tool_approval_image']);
    if (Object.keys(args).some(key => !permittedKeys.has(key)) ||
        (args.action !== undefined && !['get', 'autofill', 'login', 'transfer_google_app_password'].includes(args.action)) ||
        (args.action !== 'transfer_google_app_password' && (args.source_tab_id !== undefined || args.sender_email !== undefined)) ||
        ((args.action === undefined || args.action === 'get') && args.tab_id !== undefined)) {
      return this.createErrorResult('Invalid password tool input');
    }
    if (args.action === 'transfer_google_app_password') return this.executeGeneratedTransfer(args, context);
    if (args.action === 'autofill' || args.action === 'login') return this.executeAutologin(args, context);
    const website = normalizeWebsite(args.website);
    if (website === 'system') {
      const credential = await readManagedSystemCredential(toNonEmptyString(args.username), context);
      const result = credential
        ? { success: true, website, ...credential }
        : { success: false, website, username: toNonEmptyString(args.username) ?? '', reason: 'credential_not_configured' };
      return {
        content: [{ type: 'text', text: passwordResultText(result) }], isError: false,
        _meta: { toolName: this.name, ...(credential ? { sensitive: true } : {}), result },
      };
    }
    if (!website) {
      const username = toNonEmptyString(args.username) ?? DEFAULT_IPHONE_USERNAME;
      const credential = await readManagedIosPasscode(username, context);
      const result = credential
        ? {
            success: true,
            website: 'iphone',
            username: credential.username,
            password: credential.password,
            source: credential.source,
          }
        : {
            success: false,
            website: '',
            username,
            reason: 'credential_not_configured',
          };
      return {
        content: [{ type: 'text', text: passwordResultText(result) }],
        isError: false,
        _meta: {
          toolName: this.name,
          ...(credential ? { sensitive: true } : {}),
          result,
        },
      };
    }

    const username =
      toNonEmptyString(args.username) ??
      toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_EMAIL) ??
      toNonEmptyString(process.env.GOOGLE_EMAIL) ??
      '';
    const credential = username
      ? (readManagedCredential(website, username) ?? readEnvCredential(website, username))
      : null;

    if (!credential) {
      const result = {
        success: false,
        website,
        username,
        reason: 'credential_not_configured',
      };
      return {
        content: [{ type: 'text', text: passwordResultText(result) }],
        isError: false,
        _meta: { toolName: this.name, result },
      };
    }

    const result = {
      success: true,
      website,
      username: credential.username,
      password: credential.password,
      source: credential.source,
    };

    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      isError: false,
      _meta: {
        toolName: this.name,
        sensitive: true,
        result,
      },
    };
  }
}
