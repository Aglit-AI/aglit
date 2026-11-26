import { randomUUID } from 'node:crypto';
import { customerPhoneScope } from '../../../../devices/customer-phone-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { container } from 'tsyringe';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { isDeviceCredentialService, readLocalSharedDeviceCredential, readTeamDeviceCredential,
  shareKeychainDeviceCredential, shareFileCredential, shareVerifiedRemoteDesktopPin, exportKeychainCredentials,
  listLocalCredentials, deleteLocalCredential } from '../../../../devices/team-device-credentials';
import { currentEnrollmentTeam } from '../../../../remote/team-enrollment-trust';
import { PathManager } from '../../../../../utils/path-manager';
import { readPrivateCredentialFile } from '../../../../devices/private-credential-file';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeInventoryAssignments,
} from '../../../../devices/registered-device-service';
import * as fs from 'fs';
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

export const normalizeWebsite = (value: unknown): string | null => {
  const raw = toNonEmptyString(value);
  if (!raw) {
    return null;
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith('app:')) return lower;
  if (/^https?:\/\//.test(lower)) {
    try {
      const url = new URL(lower);
      if (url.username || url.password) return null;
      if (url.hostname === 'accounts.google.com' || ['mail.google.com', 'docs.google.com',
        'sheets.google.com', 'drive.google.com'].includes(url.hostname)) return 'google';
      if (url.hostname === 'github.com' || url.hostname === 'vercel.com') return url.hostname.split('.')[0];
      return url.host;
    } catch { return null; }
  }
  if (
    lower === 'google' ||
    lower === 'gmail' ||
    lower === 'docs' ||
    lower === 'sheets' ||
    lower === 'drive' ||
    ['accounts.google.com', 'mail.google.com', 'gmail.com', 'docs.google.com',
      'sheets.google.com', 'drive.google.com'].includes(lower)
  ) {
    return 'google';
  }
  if (lower === 'github' || lower === 'github.com') {
    return 'github';
  }
  if (lower === 'vercel' || lower === 'vercel.com') {
    return 'vercel';
  }
  return lower.replace(/^https?:\/\//, '').split('/')[0] || lower;
};

const credentialUsername = (record: CredentialRecord): string | null =>
  toNonEmptyString(record.email) ??
  toNonEmptyString(record.username) ??
  toNonEmptyString(record.login);

const resolveDeviceId = (): string => getLocalSessionDeviceId();

const sharedCredentialReasons = new Set(['Original employee session required', 'Authenticated credential owner required',
  'Current enrolled team required', 'Credential owner sign-in changed', 'Credential device identity changed',
  'Credential team changed', 'Credential team computers changed', 'Model account owner sign-in required',
  'Original enrolled computer identity changed', 'Personal enrollment team unavailable', 'Enrolled private device identity changed',
  'Invalid personal enrollment roster', 'Configured local credential required', 'Shared credential limit reached',
  'Credential sharing grant changed', 'Private credential file unavailable; check its ownership, permissions and format']);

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

  return path.join(PathManager.getUserDataPath(), 'managed-accounts', deviceId, 'accounts.json');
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

function readManagedAccountRecords() {
  const deviceId = resolveDeviceId();
  const accountsPath = resolveAccountsPath(deviceId);
  if (!accountsPath || !fs.existsSync(accountsPath)) {
    return { deviceId, records: [] };
  }

  const payload = readPrivateCredentialFile<{
    deviceId?: unknown;
    accounts?: unknown;
    providerAccounts?: unknown;
  }>(accountsPath);
  if (!payload || payload.deviceId !== deviceId) return { deviceId, records: [] };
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

  return { deviceId, records };
}

const readManagedCredential = (
  website: string,
  requestedUsername: string
): { username: string; password: string; source: string } | null => {
  const { deviceId, records } = readManagedAccountRecords();
  const normalizedRequestedUsername = requestedUsername.toLowerCase();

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
    // A password is scoped to its explicit provider, never every requested site.
    const password = toNonEmptyString(providerRecord?.password);
    if (!password) {
      continue;
    }
    return {
      username,
      password,
      source: `managed-device-account:${deviceId}`,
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
  const payload = readPrivateCredentialFile<any>(accountsPath);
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
  const phones = inventory.devices.filter(device => (device.platform === 'ios' || device.platform === 'android') &&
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

// The human settings route returns metadata here and resolves one exact row on reveal.
export function listLocalSettingsPasswords(): { website: string; username: string }[] {
  const entries = new Map<string, { website: string; username: string }>();
  const add = (website: string, username: string) => entries.set(JSON.stringify([website, username.toLowerCase()]), { website, username });
  for (const record of readManagedAccountRecords().records) {
    for (const [website, provider] of Object.entries(record.providers ?? {})) {
      if (isDeviceCredentialService(website) || !provider || typeof provider !== 'object' || Array.isArray(provider)) continue;
      const username = credentialUsername(provider as CredentialRecord) ?? credentialUsername(record);
      if (username && toNonEmptyString((provider as CredentialRecord).password)) add(website, username);
    }
  }
  for (const website of ['google', 'github', 'vercel']) {
    const prefix = website.toUpperCase();
    const username = toNonEmptyString(process.env['AGLIT_E2E_' + prefix + '_EMAIL']) ??
      toNonEmptyString(process.env[prefix + '_EMAIL']) ??
      toNonEmptyString(process.env.AGLIT_E2E_GOOGLE_EMAIL) ?? toNonEmptyString(process.env.GOOGLE_EMAIL);
    if (username && readEnvCredential(website, username)) add(website, username);
  }
  return [...entries.values()];
}

export function readLocalSettingsPassword(website: string, username: string) {
  return readManagedCredential(website, username) ?? readEnvCredential(website, username);
}

type SavedCredential = { username: string; password: string; source: string };
type SearchablePassword = {
  website: string;
  username: string;
  source_device_id: string;
};

function passwordSearchMetadata(credential: SearchablePassword) {
  const labels: Record<string, { description: string; tags: string[] }> = {
    'chrome-remote-desktop': { description: 'Chrome Remote Desktop PIN', tags: ['remote desktop', 'pin', 'device access'] },
    'remotedesktop.google.com': { description: 'Chrome Remote Desktop PIN', tags: ['chrome-remote-desktop', 'remote desktop', 'pin', 'device access'] },
    'managed-vm-login': { description: 'Managed VM sign-in password', tags: ['virtual machine', 'login', 'device access'] },
    system: { description: 'Device sign-in password', tags: ['system', 'login', 'device access'] },
    'windows-pin': { description: 'Windows sign-in PIN', tags: ['windows', 'pin', 'device access'] },
    'phone-passcode': { description: 'Phone passcode', tags: ['phone', 'passcode', 'device access'] },
  };
  const label = Object.hasOwn(labels, credential.website) ? labels[credential.website] : {
    description: 'Saved password for ' + credential.website,
    tags: ['password', credential.website],
  };
  return { ...credential, ...label };
}

type CredentialLookup = (context: ToolExecutionContext) => Promise<SavedCredential | null>;
const references = new Map<string, {
  employeeId: string; sessionId: string; userId: string | undefined;
  website: string; expiresAt: number; lookup: CredentialLookup;
}>();
const referenceLifetimeMs = 5 * 60_000;
const maxReferences = 512;

function createCredentialReference(website: string, lookup: CredentialLookup, context: ToolExecutionContext): string {
  const now = Date.now();
  for (const [id, entry] of references) {
    if (entry.expiresAt <= now) references.delete(id);
  }
  if (references.size >= maxReferences) throw Error('Too many saved credential references. Try again shortly.');
  const id = randomUUID();
  references.set(id, { employeeId: context.employeeId!, sessionId: context.sessionId!,
    userId: context.userId, expiresAt: now + referenceLifetimeMs, website, lookup });
  return id;
}

export function resolveCredentialReference(id: string, context: ToolExecutionContext) {
  const entry = references.get(id);
  if (!entry) return;
  if (entry.expiresAt <= Date.now()) {
    references.delete(id);
    return;
  }
  if (entry.employeeId !== context.employeeId || entry.sessionId !== context.sessionId ||
      entry.userId !== context.userId) return;
  return {
    website: entry.website,
    async consume() {
      context.abortSignal?.throwIfAborted();
      if (references.get(id) !== entry || entry.expiresAt <= Date.now()) return null;
      references.delete(id);
      return entry.lookup(context);
    },
  };
}

async function readWebsiteCredential(website: string, username: string, context: ToolExecutionContext): Promise<SavedCredential | null> {
  if (!username) return null;
  const local = readManagedCredential(website, username) ?? readEnvCredential(website, username);
  if (local) return local;
  const shared = await readTeamDeviceCredential(container.resolve(FileStorageManager), context, website, username);
  return shared ? { username, ...shared } : null;
}

export class PasswordsTool extends BaseTool {
  private async lookupReference(website: string, username: string, lookup: CredentialLookup,
    context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!context?.employeeId || !context.sessionId)
      return this.createErrorResult('Original employee session required to use a saved credential');
    try {
      context.abortSignal?.throwIfAborted();
      const credential = await lookup(context);
      context.abortSignal?.throwIfAborted();
      const result = credential
        ? { success: true, website, username: credential.username,
            credential_id: createCredentialReference(website, lookup, context) }
        : { success: false, website, username, reason: 'credential_not_configured' };
      return { content: [{ type: 'text', text: passwordResultText(result) }], isError: false,
        _meta: { toolName: this.name, result } };
    } catch (error) {
      // Nothing is saved on this computer, and a team computer that might hold a
      // shared copy could not be asked. Say so instead of a generic failure.
      if (error instanceof Error && error.message.startsWith('Enrolled credential source unavailable'))
        return this.createErrorResult('No saved credential for this account is on this computer, and at least one team computer could not be asked for a shared copy (it is offline or not paired with this computer). Treat the credential as not saved here: use another sign-in route, save it on this computer, or retry when that computer is reachable.');
      return this.createErrorResult('Saved credential unavailable. Check its configuration and enrolled source connection.');
    }
  }

  get id(): string {
    return 'p1_passwords';
  }

  get isReadOnly(): string[] {
    return ['get', 'get_shared', 'list'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const permittedKeys = new Set(['action', 'website', 'username', 'keychain_item', 'keychain_account', 'team_id', 'credential_source', 'source_username', 'query',
      'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request',
      'x_aglit_ai_final_response', 'x_aglit_ai_tool_approval_image']);
    if (!args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !permittedKeys.has(key)) ||
        (args.action !== undefined && !['get', 'list', 'create', 'update', 'delete', 'share_keychain', 'share_file', 'export_keychain', 'get_shared'].includes(args.action)) ||
        (args.website !== undefined && typeof args.website !== 'string') ||
        (args.username !== undefined && typeof args.username !== 'string')) {
      return this.createErrorResult('Invalid password tool input');
    }
    const website = normalizeWebsite(args.website);
    if (args.website !== undefined && !website) return this.createErrorResult('Invalid credential website');
    const action = args.action ?? 'get';
    const query = toNonEmptyString(args.query);
    if (args.query !== undefined && (action !== 'list' || !query || query.length > 200))
      return this.createErrorResult('Password search requires a query of up to 200 characters with list.');

    const writing = action === 'create' || action === 'update';
    const keychainWrite = writing && args.credential_source === 'keychain';
    const verifiedRemoteDesktopShare = args.credential_source === 'verified_remote_desktop_share';
    const sourceAccount = toNonEmptyString(args.source_username);
    if (verifiedRemoteDesktopShare
      ? action !== 'create' || website !== 'remotedesktop.google.com' || !sourceAccount || sourceAccount.length > 128
      : args.source_username !== undefined) return this.createErrorResult('Invalid existing Remote Desktop share input');
    const item = toNonEmptyString(args.keychain_item), account = toNonEmptyString(args.keychain_account);
    const teamId = toNonEmptyString(args.team_id);
    if ((writing && (!website || !toNonEmptyString(args.username) ||
          !['private_file', 'keychain', 'verified_remote_desktop_share'].includes(args.credential_source) ||
          (isDeviceCredentialService(website) && (website !== 'system' || keychainWrite)) ||
          (keychainWrite && (!item || !account || account !== args.username || item.length > 300 || account.length > 300)))) ||
        (!writing && args.credential_source !== undefined) ||
        (action === 'delete' && (!website || (isDeviceCredentialService(website)
          ? args.username !== undefined : !toNonEmptyString(args.username)))) ||
        (action === 'list' && args.username !== undefined && (!website || isDeviceCredentialService(website))) ||
        (action === 'share_keychain' && (!website || !item || !account ||
          item.length > 300 || account.length > 300 || args.username !== undefined || args.team_id !== undefined)) ||
        (action === 'share_file' && (!website || !toNonEmptyString(args.username))) ||
        (action === 'export_keychain' && (args.website !== undefined || args.username !== undefined)) ||
        (action === 'get_shared' && (!website || !teamId || teamId.length > 255 ||
          (isDeviceCredentialService(website) ? args.username !== undefined : !toNonEmptyString(args.username)))) ||
        (action !== 'share_keychain' && !keychainWrite && (args.keychain_item !== undefined || args.keychain_account !== undefined)) ||
        (action !== 'get_shared' && args.team_id !== undefined)) return this.createErrorResult('Invalid password tool input');
    if (action !== 'get') {
      // Team computers fetch a shared credential over the signed channel, which has
      // no chat. A caller with a chat never needs the value: it uses get and a
      // protected fill. Refusing here keeps it out of that chat altogether.
      if (action === 'get_shared' && context?.sessionId)
        return this.createErrorResult('get_shared serves team computers only. Use get for a credential_id, then a protected fill.');
      if (!context?.employeeId || (!context.sessionId &&
          (action !== 'get_shared' || !context.userId)))
        return this.createErrorResult('Original employee session required');
      const storage = container.resolve(FileStorageManager);
      try {
        if (action === 'list' || action === 'delete') {
          let details;
          if (action === 'list') {
            const listed = await listLocalCredentials(storage, context, website ?? undefined, toNonEmptyString(args.username) ?? undefined);
            const terms = query?.toLowerCase().split(/\s+/) ?? [];
            const credentials = listed.credentials.map(passwordSearchMetadata).filter(entry => {
              const searchable = [entry.website, entry.username, entry.source_device_id,
                entry.description, ...entry.tags].join(' ').toLowerCase();
              return terms.every(term => searchable.includes(term));
            });
            details = { ...listed, credentials };
          } else {
            details = await deleteLocalCredential(storage, context, website!, toNonEmptyString(args.username) ?? undefined);
          }
          const result = { success: true, website: website ?? '', username: args.username ?? '', ...details };
          return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false,
            _meta: { toolName: this.name, result } };
        }
        if (writing) {
          const requested = toNonEmptyString(args.username)!;
          let details;
          if (verifiedRemoteDesktopShare) {
            details = await shareVerifiedRemoteDesktopPin(storage, context, sourceAccount!, requested);
          } else if (keychainWrite) {
            details = await shareKeychainDeviceCredential(storage, context, website!, item!, account!, action);
          } else {
            const credential = website === 'system'
              ? await readLocalManagedSystemCredential(requested, context)
              : readManagedCredential(website!, requested);
            if (!credential) return this.createErrorResult('No matching credential in the original private account file');
            details = await shareFileCredential(storage, context, website!, credential.username, credential.password, action);
          }
          const result = { success: true, website, username: requested, ...details };
          return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false,
            _meta: { toolName: this.name, result } };
        }
        if (action === 'export_keychain') {
          const migration = await exportKeychainCredentials(storage, context);
          const result = { success: migration.unavailable === 0, website: '', username: '', ...migration };
          return { content: [{type:'text', text:JSON.stringify(result)}], isError:false,
            _meta:{toolName:this.name,result} };
        }
        if (action === 'share_keychain') {
          const sharing = await shareKeychainDeviceCredential(storage, context, website!, item!, account!);
          const result = { success: true, website, username: isDeviceCredentialService(website) ? '' : account!, ...sharing };
          return { content: [{type:'text', text:JSON.stringify(result)}], isError:false,
            _meta:{toolName:this.name,result} };
        }
        if (action === 'share_file') {
          const requested = toNonEmptyString(args.username)!;
          const credential = website === 'system'
            ? await readLocalManagedSystemCredential(requested, context)
            : readManagedCredential(website!, requested);
          if (!credential) return this.createErrorResult('No matching credential in the original private account file');
          const sharing = await shareFileCredential(storage, context, website!, credential.username, credential.password);
          const result = { success: true, website, username: credential.username, ...sharing };
          return { content: [{type:'text', text:JSON.stringify(result)}], isError:false,
            _meta:{toolName:this.name,result} };
        }
        const requested = toNonEmptyString(args.username) ?? undefined;
        const credential = await readLocalSharedDeviceCredential(storage, context, website!, teamId!, requested);
        const result = credential ? { success:true, website, username:requested ?? '', ...credential,
          team_id:teamId, source_device_id:getLocalSessionDeviceId() } :
          {success:false, website, username:requested ?? '', reason:'credential_not_configured'};
        // The requesting computer reads the value from the structured result on the
        // signed channel. The result text does not repeat it. Chat callers are refused
        // above, and recorded copies of sensitive results drop secret fields.
        const { password: _withheld, ...visible } = result as typeof result & { password?: string };
        const text = credential
          ? JSON.stringify({ ...visible, shared: true, next: 'Use action get for a credential_id, then a protected fill.' })
          : passwordResultText(result);
        return {content:[{type:'text',text}],isError:false,
          _meta:{toolName:this.name,...(credential?{sensitive:true}:{}),result}};
      } catch (error) {
        // Name the failed scope check. Only these fixed messages are shown; others can carry secret bytes.
        const message = error instanceof Error ? error.message : '';
        const reason = sharedCredentialReasons.has(message) || /^Registered private devices are unavailable \(HTTP \d{3}\)$/.test(message)
          ? ` (${message})` : '';
        return this.createErrorResult(`Shared credential unavailable${reason}. Check the private credential file, team enrollment and source connection.`);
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
            // Legacy website entries explicitly keyed by the target device ID
            // may be held by another trusted computer in this same team.
            const shared = await readTeamDeviceCredential(storage, context, website, undefined, username)
              ?? await readTeamDeviceCredential(storage, context, 'remotedesktop.google.com', username);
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
      const requested = toNonEmptyString(args.username);
      return this.lookupReference(website, requested ?? '', ctx => readManagedSystemCredential(requested, ctx), context);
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
    return this.lookupReference(website, username, ctx => readWebsiteCredential(website, username, ctx), context);
  }
}
