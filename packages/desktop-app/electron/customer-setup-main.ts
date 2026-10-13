import path from 'node:path';
import { app, ipcMain, BrowserWindow, dialog } from 'electron';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../api/src/services/core/oauth-storage-schema';
import { readCustomerHostOwner } from '../api/src/services/user/customer-host-owner';
import type { CustomerHostPrincipal } from '../api/src/services/user/customer-host-session-service';
import { readLocalGuestSetup, saveLocalGuestSetup } from '../api/src/services/user/local-guest-setup-service';
import { resolveCodexNativeCommand } from '../api/src/services/provider/codex-native-command';
import type { mountCustomerLocalAccounts } from './customer-local-accounts';
import { isCustomerHostRuntime } from './customer-host-session';
import { CustomerMacGuestCustody } from './customer-mac-guest-custody';
import { NativeCustomerMacGuestAuthority } from './customer-mac-guest-authority';
import type { LocalMacGuestOptions, LocalMacGuestStatus } from './local-mac-guest';
import { startCustomerGuestClaude } from './customer-guest-claude';
import { startCustomerGuestModelTransport } from './customer-guest-model-transport';
import { readCustomerFleetPublicKeys } from './customer-fleet-public-keys';

// Internal first-party IPC contract. The read-only task inspection preload does
// not expose this channel. No principals, file paths or launch commands are inputs.
export const customerSetupRequestSchema = {
  actions: ['state', 'save', 'connect-provider', 'create-vm', 'open-vm-setup', 'vm-instructions', 'enroll-vm', 'activate-vm', 'stop-vm', 'open-devices'] as const,
  fields: ['action', 'input'] as const,
  providers: ['codex', 'grok', 'gemini', 'claude'] as const,
  connectionSources: ['new-login', 'existing-login'] as const,
};

export function mountCustomerSetup(deps: {
  storage: FileStorageManager;
  accounts: ReturnType<typeof mountCustomerLocalAccounts>;
  window: () => BrowserWindow | null;
  origin: string;
  status(): LocalMacGuestStatus;
  startGuest(options: LocalMacGuestOptions): Promise<unknown>;
  stopGuest(): Promise<unknown>;
}) {
  const entry = new URL('/setup/local-employee', deps.origin).href;
  let owner: Readonly<CustomerHostPrincipal> | undefined;
  let closed = false;
  let configurationSaving = false;
  let vmOperationPending = false;
  const active = new Set<AbortController>();
  const principal = async (): Promise<Readonly<CustomerHostPrincipal>> => {
    if (closed || !isCustomerHostRuntime()) throw new Error('Customer setup unavailable');
    {
      const store = await deps.storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
      const candidates = Object.values(store?.userSessions ?? {}).filter(session =>
        session.session.isActive && store?.activeSessionIndex[session.user.email] === session.sessionId);
      if (candidates.length !== 1) throw new Error('Sign in to your Aglit account first');
      const session = candidates[0];
      const candidate = Object.freeze({ ownerId: session.user.id,
        ownerEmail: session.user.email.toLowerCase(), oauthSessionId: session.sessionId });
      await readCustomerHostOwner(deps.storage, candidate);
      if (owner && (owner.ownerId !== candidate.ownerId || owner.ownerEmail !== candidate.ownerEmail))
        throw new Error('Restart the app after switching Aglit accounts');
      owner = candidate;
    }
    await readCustomerHostOwner(deps.storage, owner);
    return owner;
  };
  const custody: CustomerMacGuestCustody = new CustomerMacGuestCustody({
    storage: deps.storage, profile: app.getPath('userData'),
    appBundle: path.resolve(process.resourcesPath, '..', '..'), principal,
    assertRuntime: () => { if (!isCustomerHostRuntime()) throw new Error('Packaged customer VM setup required'); },
    startModelTransport: async (enrollment, sshArgs, destination, signal) => {
      const current = await principal();
      if (current.ownerId !== enrollment.owner.ownerId || current.oauthSessionId !== enrollment.owner.oauthSessionId)
        throw new Error('Customer VM owner changed');
      const setup = await readLocalGuestSetup(deps.storage, current.ownerId);
      if (!setup || !['codex', 'grok', 'gemini', 'claude'].includes(setup.provider) || setup.providerAccountIds.length !== 1)
        throw new Error('Select one connected account for this VM');
      if (setup.provider === 'claude') return startCustomerGuestClaude({
        sshArgs, destination, enrollmentVMId: enrollment.options.vmId, signal,
        assertLive: () => custody.assertLive(enrollment),
        assertOwner: () => readCustomerHostOwner(deps.storage, current),
        ownerId: current.ownerId, ownerEmail: current.ownerEmail,
        employeeName: setup.employeeName, systemPrompt: setup.systemPrompt, model: setup.model,
        selectedAccountId: setup.providerAccountIds[0],
        credential: () => deps.accounts.credential(current.ownerId, setup.providerAccountIds[0], 'claude'),
      });
      const node = path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node');
      const launcher = path.join(process.resourcesPath, 'app.asar', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      const command = resolveCodexNativeCommand(node, [launcher], { PATH: '/usr/bin:/bin' });
      if (command.command === node || command.args.length) throw new Error('Reviewed native Codex executable unavailable');
      return startCustomerGuestModelTransport({ sshArgs, destination, enrollmentVMId: enrollment.options.vmId,
        signal, assertLive: () => custody.assertLive(enrollment), ownerId: current.ownerId,
        selectedAccountId: setup.providerAccountIds[0], provider: setup.provider, model: setup.model, codexCliPath: command.command,
        ownerEmail: current.ownerEmail, employeeName: setup.employeeName, systemPrompt: setup.systemPrompt,
        assertOwner: () => readCustomerHostOwner(deps.storage, current),
        isManagedHost: () => !isCustomerHostRuntime(), fleetPublicKeys: readCustomerFleetPublicKeys(),
        accounts: deps.accounts });
    },
  });
  const authority = new NativeCustomerMacGuestAuthority(custody);
  ipcMain.handle('customer-first-party-setup', async (event, request: unknown) => {
    const window = deps.window();
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== entry ||
        event.sender.getURL() !== entry || !request || typeof request !== 'object' || Array.isArray(request))
      throw new Error('Customer setup requires its own local window');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !customerSetupRequestSchema.fields.includes(key as 'action' | 'input')) ||
        !customerSetupRequestSchema.actions.some(action => action === fields.action) ||
        (!['save', 'connect-provider', 'enroll-vm'].includes(fields.action as string) && fields.input !== undefined))
      throw new Error('Invalid customer setup request');
    const scope = await principal();
    const assertOwner = async () => {
      if (window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.getURL() !== entry)
        throw new Error('Customer setup window closed');
      await principal();
    };
    if (fields.action === 'state') {
      const accounts = deps.accounts.list(scope.ownerId).map(account => ({ ...account, ownerEmail: scope.ownerEmail }));
      const setup = await readLocalGuestSetup(deps.storage, scope.ownerId);
      const vm = { ...await custody.current(), runtime: deps.status() };
      await assertOwner();
      return { ownerEmail: scope.ownerEmail, configurationAvailable: true, accounts, setup, vm };
    }
    if (fields.action === 'open-devices') {
      await assertOwner();
      const devices = new BrowserWindow({ title: 'Aglit AI — My devices', width: 1100, height: 800,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
      const consoleOrigin = 'https://console.aglit.ai';
      devices.webContents.on('will-navigate', (navigation, target) => {
        try { if (new URL(target).origin !== consoleOrigin) navigation.preventDefault(); }
        catch { navigation.preventDefault(); }
      });
      devices.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      try { await devices.loadURL(consoleOrigin + '/'); devices.show(); }
      catch { devices.destroy(); throw new Error('My devices unavailable'); }
      return { success: true };
    }
    if (fields.action === 'create-vm') {
      if (!await readLocalGuestSetup(deps.storage, scope.ownerId)) throw new Error('Save your VM configuration first');
      const result = await custody.create(); await assertOwner(); return result;
    }
    if (fields.action === 'vm-instructions') return custody.setupInstructions();
    if (fields.action === 'open-vm-setup') {
      if (configurationSaving || vmOperationPending || deps.status().state !== 'stopped')
        throw new Error('Finish the current VM operation before opening its setup window');
      vmOperationPending = true;
      const controller = new AbortController();
      const abort = () => controller.abort();
      active.add(controller);
      window.webContents.once('destroyed', abort);
      try { const result = await custody.openSetup(controller.signal); await assertOwner(); return result; }
      catch (error) { controller.abort(); throw error; }
      finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); vmOperationPending = false; }
    }
    if (fields.action === 'enroll-vm') {
      if (!fields.input || typeof fields.input !== 'object' || Array.isArray(fields.input) ||
          Object.keys(fields.input).join(',') !== 'sshUser' ||
          typeof (fields.input as Record<string, unknown>).sshUser !== 'string')
        throw new Error('Enter the account username you created inside the VM');
      return custody.enroll((fields.input as { sshUser: string }).sshUser);
    }
    if (fields.action === 'activate-vm') {
      if (configurationSaving || vmOperationPending) throw new Error('Wait for the current VM operation to finish');
      vmOperationPending = true;
      try { return await deps.startGuest(await custody.options()); }
      finally { vmOperationPending = false; }
    }
    if (fields.action === 'stop-vm') return deps.stopGuest();
    if (fields.action === 'save') {
      if (configurationSaving || vmOperationPending || deps.status().state !== 'stopped')
        throw new Error('Stop the VM runtime before changing its configuration');
      const input = fields.input as Record<string, unknown> | null;
      if (!input || input.executionTarget !== 'vm' ||
          (Array.isArray(input.skillIds) && input.skillIds.length) ||
          (Array.isArray(input.requestedSharedFolders) && input.requestedSharedFolders.length))
        throw new Error('Choose a virtual machine; skill imports and shared folders are not available yet');
      if (!['codex', 'grok', 'gemini', 'claude'].includes(input.provider as string) || !Array.isArray(input.providerAccountIds) ||
          input.providerAccountIds.length !== 1)
        throw new Error('Choose a provider and exactly one connected account for this VM');
      configurationSaving = true;
      try {
        return await saveLocalGuestSetup(deps.storage, scope.ownerId, scope.ownerEmail, input, {
          accounts: id => deps.accounts.list(id), assertOwner: async () => {
            await assertOwner();
            if (deps.status().state !== 'stopped') throw new Error('Stop the VM runtime before changing its configuration');
          },
        });
      } finally { configurationSaving = false; }
    }
    if (!fields.input || typeof fields.input !== 'object' || Array.isArray(fields.input) ||
        Object.keys(fields.input).some(key => !['provider', 'source'].includes(key)) ||
        !customerSetupRequestSchema.providers.includes((fields.input as { provider: 'codex' | 'grok' | 'gemini' | 'claude' }).provider) ||
        !customerSetupRequestSchema.connectionSources.includes(
          ((fields.input as Record<string, unknown>).source === undefined ? 'new-login' : (fields.input as Record<string, unknown>).source) as 'new-login' | 'existing-login'))
      throw new Error('Unsupported provider connection');
    const source = (fields.input as { source?: 'new-login' | 'existing-login' }).source ?? 'new-login';
    const provider = (fields.input as { provider: 'codex' | 'grok' | 'gemini' | 'claude' }).provider;
    if (provider !== 'codex' && source !== 'existing-login') throw new Error('Import an existing provider login');
    if (source === 'existing-login') {
      const approval = await dialog.showMessageBox(window, {
        type: 'question', title: 'Use your existing model login?',
        message: `Allow Aglit to reuse the ${provider === 'claude' ? 'Claude Code' : provider === 'grok' ? 'Grok' : provider === 'gemini' ? 'Gemini CLI' : 'Codex'} login saved on this Mac?`,
        detail: provider === 'claude' ? 'Aglit will read only the standard Claude Code login from your Keychain (macOS may ask you to approve access), or ~/.claude/.credentials.json if that item is absent, store an encrypted OAuth copy for your signed-in account, and send it over the enrolled private connection to Claude Code inside your VM after its owner signs in. The original file is not changed. Custom-folder logins are not supported yet. Independent login refresh may require signing in again.' : provider === 'grok' ? 'Aglit will read only ~/.grok/auth.json and store an encrypted copy of its default xAI OAuth login for your signed-in Aglit account. Codex inside your VM will use it through a private, owner-authorized model connection. The original file will not change. Custom folders, enterprise issuers and API keys are not imported. Independent login refresh may require signing in again.' : provider === 'gemini' ? 'Aglit will read only ~/.gemini/oauth_creds.json and store an encrypted Google OAuth copy for your signed-in Aglit account. Codex inside your VM will use your already configured Gemini CLI account through a private connection. The isolated model worker cannot run tools, read your settings, use API keys or open a sign-in browser. Custom folders, Keychain storage and Cloud project setup are not supported yet. The original login is unchanged; independent refresh may require signing in again.' : 'Aglit will read ~/.codex/auth.json when present, or ask macOS for the standard Codex CLI Keychain item for ~/.codex when the file is absent. Only ChatGPT OAuth is copied into encrypted storage for your signed-in Aglit account. Your VM uses it through a private model connection. The original login is unchanged; no Keychain search is performed. Custom folders and other Keychain formats require a new sign-in. Independent refresh may require signing in again.',
        buttons: ['Cancel', 'Use existing login'], defaultId: 0, cancelId: 0, noLink: true,
      });
      await assertOwner();
      if (approval.response !== 1) throw new Error('Provider connection cancelled');
    }
    let command: { command: string; args: readonly string[] } = { command: '', args: [] };
    if (provider === 'codex') {
      const resources = process.resourcesPath;
      command = resolveCodexNativeCommand(
        path.join(resources, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node'),
        [path.join(resources, 'app.asar', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')],
        { PATH: '/usr/bin:/bin' },
      );
      if (command.command === path.join(resources, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node') || command.args.length)
        throw new Error('Reviewed native Codex executable unavailable');
    }
    const controller = new AbortController();
    active.add(controller);
    const abort = () => controller.abort();
    window.webContents.once('destroyed', abort);
    try {
      const account = await deps.accounts.enrollProvider(scope, { command: command.command, args: command.args }, controller.signal, assertOwner, source, provider);
      await assertOwner();
      return account;
    } finally {
      window.webContents.removeListener('destroyed', abort);
      active.delete(controller);
    }
  });
  const dispose = () => {
    closed = true;
    for (const controller of active) controller.abort();
    active.clear();
    custody.dispose();
    ipcMain.removeHandler('customer-first-party-setup');
  };
  app.once('will-quit', dispose);
  return { principal, custody, authority, dispose };
}
