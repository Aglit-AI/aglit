import { customerPhoneScope } from '../../../../devices/customer-phone-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { container } from 'tsyringe';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { isDeviceCredentialService, readLocalSharedDeviceCredential, readTeamDeviceCredential,
  shareKeychainDeviceCredential, type DeviceCredentialService } from '../../../../devices/team-device-credentials';
import { currentEnrollmentTeam } from '../../../../remote/team-enrollment-trust';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeInventoryAssignments,
} from '../../../../devices/registered-device-service';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';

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
      return 'No usable saved credential is available for this account on this device. Sign in manually to continue.';
    case 'authenticated_credential_scope_required':
      return 'Sign in to Aglit on the enrolled device before using saved credentials.';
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

/** Tool execution authentication is enforced before this adapter. Resolve device
 * credentials only within the current enrolled employee attachment inventory. */
const readManagedIosPasscode = async (
  requestedUsername: string,
  context?: ToolExecutionContext
): Promise<{ username: string; password: string; source: string } | null> => {
  if (!context?.employeeId || !context.sessionId) return null;
  const storage = container.resolve(FileStorageManager);
  const local = await customerPhoneScope(storage, context.employeeId);
  if (!local) return null;
  const hostDeviceId = getLocalSessionDeviceId();
  const inventory = resolveEmployeeDeviceInventory(local.registry, local.assignments, local.scope);
  const catalog = normalizeRegisteredDeviceCatalog(local.registry);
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
    await local.scope.assertCurrent();
    return { username: device.displayName, password: envPasscode, source: 'environment' };
  }
  const shared = await readTeamDeviceCredential(storage, context, 'phone-passcode');
  await local.scope.assertCurrent();
  return shared ? { username: device.displayName, ...shared } : null;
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
const readLocalManagedSystemCredential = async (
  requestedUsername: string | null,
  context?: ToolExecutionContext
): Promise<{ username: string; password: string; source: string } | null> => {
  if (!context?.employeeId || !context.sessionId) return null;
  const storage = container.resolve(FileStorageManager);
  const local = await customerPhoneScope(storage, context.employeeId);
  if (!local) return null;
  const deviceId = getLocalSessionDeviceId();
  await local.scope.assertCurrent();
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
  await local.scope.assertCurrent();
  return { ...matches[0], source: `managed-device-system:${deviceId}` };
};

/** Explicit team defaults still resolve only the executing OS account. Native
 * prompt callers use this same path; sharing never selects another computer. */
export const readManagedSystemCredential = async (
  requestedUsername: string | null, context?: ToolExecutionContext
): Promise<{ username: string; password: string; source: string } | null> => {
  const localCredential = await readLocalManagedSystemCredential(requestedUsername, context);
  if (localCredential) return localCredential;
  if (!context?.employeeId || !context.sessionId) return null;
  const username = os.userInfo().username;
  if (requestedUsername && requestedUsername !== username) return null;
  const storage = container.resolve(FileStorageManager);
  const local = await customerPhoneScope(storage, context.employeeId);
  if (!local) return null;
  const shared = await readTeamDeviceCredential(storage, context, 'system');
  await local.scope.assertCurrent();
  return shared ? { username, ...shared } : null;
};

async function readAssignedPhoneDefault(username: string | null, context: ToolExecutionContext) {
  const storage = container.resolve(FileStorageManager);
  const local = await customerPhoneScope(storage, context.employeeId!);
  if (!local) return null;
  const inventory = resolveEmployeeDeviceInventory(local.registry, local.assignments, local.scope);
  const phones = inventory.devices.filter(device => ['ios', 'android'].includes(device.platform) &&
    (!username || device.deviceId === username || device.displayName === username));
  if (phones.length !== 1) return null;
  const shared = await readTeamDeviceCredential(storage, context, 'phone-passcode');
  await local.scope.assertCurrent();
  return shared ? { username: phones[0].deviceId, ...shared } : null;
}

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
    return ['get', 'get_shared'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const permittedKeys = new Set(['action', 'website', 'username', 'keychain_item', 'keychain_account', 'team_id',
      'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request',
      'x_aglit_ai_final_response', 'x_aglit_ai_tool_approval_image']);
    if (!args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !permittedKeys.has(key)) ||
        (args.action !== undefined && !['get', 'share_keychain', 'get_shared'].includes(args.action)) ||
        (args.website !== undefined && typeof args.website !== 'string') ||
        (args.username !== undefined && typeof args.username !== 'string')) {
      return this.createErrorResult('Invalid password tool input');
    }
    const website = normalizeWebsite(args.website);
    const action = args.action ?? 'get';
    const item = toNonEmptyString(args.keychain_item), account = toNonEmptyString(args.keychain_account);
    const teamId = toNonEmptyString(args.team_id);
    if ((action === 'share_keychain' && (!isDeviceCredentialService(website) || !item || !account ||
          item.length > 300 || account.length > 300 || args.username !== undefined || args.team_id !== undefined)) ||
        (action === 'get_shared' && (!isDeviceCredentialService(website) || !teamId || teamId.length > 255 || args.username !== undefined)) ||
        (action !== 'share_keychain' && (args.keychain_item !== undefined || args.keychain_account !== undefined)) ||
        (action !== 'get_shared' && args.team_id !== undefined)) return this.createErrorResult('Invalid password tool input');
    if (action !== 'get') {
      if (!context?.employeeId || !context.sessionId) return this.createErrorResult('Original employee session required');
      const storage = container.resolve(FileStorageManager);
      try {
        if (action === 'share_keychain') {
          const sharing = await shareKeychainDeviceCredential(storage, context, website as DeviceCredentialService, item!, account!);
          const result = { success: true, website, username: '', ...sharing };
          return { content: [{type:'text', text:JSON.stringify(result)}], isError:false,
            _meta:{toolName:this.name,result} };
        }
        const credential = await readLocalSharedDeviceCredential(storage, context, website as DeviceCredentialService, teamId!);
        const result = credential ? { success:true, website, username:'', ...credential,
          team_id:teamId, source_device_id:getLocalSessionDeviceId() } :
          {success:false, website, username:'', reason:'credential_not_configured'};
        return {content:[{type:'text',text:passwordResultText(result)}],isError:false,
          _meta:{toolName:this.name,...(credential?{sensitive:true}:{}),result}};
      } catch {
        return this.createErrorResult('Shared credential unavailable. Check the original Keychain prompt, team enrollment and source connection.');
      }
    }
    if (website === 'phone-passcode' || website === 'windows-pin' || website === 'chrome-remote-desktop') {
      if (!context?.employeeId || !context.sessionId) return this.createErrorResult('Original employee session required');
      const storage = container.resolve(FileStorageManager);
      const username = toNonEmptyString(args.username);
      let credential: {username:string;password:string;source:string} | null = null;
      try {
        if (website === 'phone-passcode') credential = await readAssignedPhoneDefault(username, context);
        else if (website === 'windows-pin') {
          const currentUsername = os.userInfo().username;
          if (process.platform === 'win32' && (!username || username === currentUsername)) {
            const shared = await readTeamDeviceCredential(storage, context, website);
            if (shared) credential = {username:currentUsername,...shared};
          }
        } else if (username) {
          const team = await currentEnrollmentTeam(storage, getLocalSessionDeviceId(), true);
          if (team?.computers.some(peer => peer.deviceId === username)) {
            const shared = await readTeamDeviceCredential(storage, context, website);
            if (shared) credential = {username,...shared};
          }
        }
      } catch { return this.createErrorResult('Shared credential source unavailable. Check its existing team pairing and connection.'); }
      const result = credential ? {success:true,website,...credential} :
        {success:false,website,username:username??'',reason:'credential_not_configured'};
      return {content:[{type:'text',text:passwordResultText(result)}],isError:false,
        _meta:{toolName:this.name,...(credential?{sensitive:true}:{}),result}};
    }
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
