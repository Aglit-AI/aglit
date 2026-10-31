import { randomUUID } from 'node:crypto';
import { listPackageReferences, resolveManagedWorkspacePrimaryAgentId } from '../api/src/services/workspace/workspace-service';
import { app, dialog, shell } from 'electron';
import type { RemoteSessionSummary } from '@aglit-ai/types';
import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { BaseRouter } from '../api/src/utils/base-router';
import { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../api/src/services/core/oauth-storage-schema';
import { SystemSettingsService } from '../api/src/services/system-settings-service';
import { RemoteAccessService } from '../api/src/services/remote/remote-access-service';
import { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import { UserOAuthRouter } from '../api/src/routers/user-oauth-router';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../api/src/utils/public-api-client';
import { registerComputerUseNativeControl } from '../api/src/services/sdk/computer-use-control';
import { detectComputerUseProviders } from './computer-use-providers';
import { setComputerUseStartup } from './computer-use-startup';
import { configureBundledComputerUseHelper } from './computer-use-bundled-helper';
import { setupComputerUseBrowser, getComputerUseBrowserStatus } from './computer-use-browser-setup';

export const isComputerUse = (): boolean => process.argv.includes('--computer-use');
let headed = false;
export const isComputerUseHeaded = (): boolean => isComputerUse() && headed;

type NativeSetup = {
  permissions: () => Promise<unknown>;
  requestPermissions: () => Promise<unknown>;
  setWindowMode: (mode: 'headless' | 'headed') => Promise<void>;
  windowVisible: () => boolean;
};

export function initializeComputerUse(setup: NativeSetup): void {
  if (!isComputerUse()) return;
  if (process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_LOCAL_GUEST === '1')
    throw new Error('Computer Use cannot adopt an existing guest identity');
  const storage = container.resolve<FileStorageManager>('FileStorageManager');
  const profile = storage.userDataPath;
  const root = path.dirname(profile);
  if (path.basename(root) !== 'Aglit Computer Use' || path.basename(profile) !== 'profile' ||
      fs.realpathSync(root) !== root || fs.lstatSync(profile).isSymbolicLink())
    throw new Error('Dedicated Computer Use installation profile required');
  const installation = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
  if (installation.kind !== 'aglit-computer-use-installation-v1' ||
      fs.realpathSync(installation.executable) !== fs.realpathSync(app.getPath('exe')))
    throw new Error('Computer Use installed executable differs');
  configureBundledComputerUseHelper(process.resourcesPath);
  const settings = container.resolve(SystemSettingsService);
  const remote = container.resolve<RemoteAccessService>('RemoteAccessService');
  const local = (method: string, route: string) => BaseRouter.handleApiRequest({ method, path: route }, { isIpc: true });

  // Headless CLI mode has no App renderer to present local security challenges.
  // Keep codes in the native desktop prompt, never in CLI output or logs.
  const sessions = container.resolve(RemoteSessionService);
  let pending: RemoteSessionSummary['challenges'] = [];
  const shown = new Set<string>();
  let activePrompt: { id: string; controller: AbortController } | null = null;
  let quitting = false;
  async function showNextCode(): Promise<void> {
    if (quitting || headed || activePrompt) return;
    const challenge = pending.find(item => !shown.has(item.challengeId) && item.code &&
      item.status === 'pending' && Date.parse(item.expiresAt) > Date.now());
    if (!challenge) return;
    shown.add(challenge.challengeId);
    const controller = new AbortController();
    activePrompt = { id: challenge.challengeId, controller };
    const expiry = setTimeout(() => controller.abort(), Date.parse(challenge.expiresAt) - Date.now());
    try {
      await dialog.showMessageBox({
        type: 'info', title: 'Anywhere Access security code',
        message: `Security code: ${challenge.code}`,
        detail: `Enter this code only on the device you are connecting.
Request from: ${challenge.deviceLabel}
Account: ${challenge.userEmail}
Expires: ${new Date(challenge.expiresAt).toLocaleTimeString()}`,
        buttons: ['Close'], defaultId: 0, cancelId: 0, noLink: true,
        signal: controller.signal,
      });
    } catch {
      if (!controller.signal.aborted) console.warn('[ComputerUse] Unable to display the Anywhere Access security code window. A graphical desktop session is required.');
    } finally {
      clearTimeout(expiry);
      activePrompt = null;
      void showNextCode();
    }
  }
  const unsubscribeCodes = sessions.subscribe(summary => {
    pending = summary.challenges;
    const pendingIds = new Set(pending.map(item => item.challengeId));
    for (const id of shown) if (!pendingIds.has(id)) shown.delete(id);
    if (activePrompt && !pendingIds.has(activePrompt.id)) activePrompt.controller.abort();
    void showNextCode();
  });
  app.once('before-quit', () => {
    quitting = true;
    unsubscribeCodes();
    activePrompt?.controller.abort();
  });

  // Read the explicit current session again after refresh. Never select an account
  // by caller ID/email or use impersonation to register devices or invite people.
  async function account() {
    const token = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storage);
    const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    const current = data && OAuthStorageHelper.getExplicitCurrentSession(data);
    if (!token || !current?.session.isActive || current.tokens.accessToken !== token ||
        Date.parse(current.tokens.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(current.tokens.expiresAt)) ||
        Date.parse(current.session.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(current.session.expiresAt)))
      throw new Error('Sign in with aglit init first');
    const headers: Record<string, string> = current.publicApiSession?.sessionId
      ? { Cookie: `aglit_session_id=${encodeURIComponent(current.publicApiSession.sessionId)}`,
          ...(current.publicApiSession.csrfToken ? { 'X-AGLIT-CSRF': current.publicApiSession.csrfToken } : {}) }
      : createBearerAuthHeaders(token) as Record<string, string>;
    return { userId: current.user.id, email: current.user.email, headers };
  }

  async function publicRequest(route: string, input: Record<string, unknown>, method: 'GET' | 'POST' | 'DELETE' = 'GET') {
    const { headers, userId } = await account();
    if (method === 'DELETE' && route === '/users/me/devices/:deviceId') {
      const owner = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
      if (!owner || owner.userId !== userId || owner.deviceId !== input.deviceId)
        throw new Error('Sign in as this Computer Use installation owner to revoke its registration');
    }
    const client = createDesktopPublicApiClient();
    const url = client.resolveUrl(route as never, input as never);
    const body = Object.fromEntries(Object.entries(input).filter(([key]) => !route.includes(':' + key)));
    const response = await fetch(url, {
      method, headers: { ...headers, Origin: new URL(url).origin, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (response.status === 404 && method === 'DELETE' && route === '/users/me/devices/:deviceId') return { deleted: true, alreadyAbsent: true };
    if (!response.ok) throw new Error(`Account/team request denied (${response.status})`);
    return response.json();
  }

  async function status() {
    const config = await settings.getSettings();
    const access = await remote.getUserRemoteAccessInfo({ repairManagedTunnel: false });
    let email: string | null = null;
    try { email = (await account()).email; } catch { /* Signed out is a real status. */ }
    return {
      product: 'Aglit Computer Use', setupVersion: 2, version: app.getVersion(), running: true, pid: process.pid,
      mode: headed ? 'headed' : 'headless', windowVisible: setup.windowVisible(),
      email, name: config.remoteAccessDeviceName || null, deviceId: config.remoteAccessDeviceId || null,
      teamId: (await storage.get<{ teamId?: string }>('computer-use', 'team'))?.teamId || null,
      sharing: 'owner-account',
      enabled: config.enableAnywhereAccess === true,
      requireTwoFactor: await settings.isAnywhereAccessTwoFactorRequired(),
      connected: config.enableAnywhereAccess === true && access.enabled && Boolean(access.tunnelUrl),
      permissions: await setup.permissions(), provider: config.providerSettings?.chatProvider || null,
      consoleUrl: 'https://console.aglit.ai/',
      // This is intentionally not a security guarantee based on health/status.
      security: { transport: 'existing-device-bound-remote-access', endToEndAcceptance: 'requires-viewer-verification' },
    };
  }

  async function disable() {
    await settings.updateSettings({ enableAnywhereAccess: false });
    await container.resolve(RemoteSessionService).revokeAllSessions();
    await remote.stopComputerUseRemoteAccess();
    const config = await settings.getSettings();
    let cloudRevocation = 'not-registered';
    if (config.remoteAccessDeviceId && await storage.get('computer-use', 'registration-owner')) {
      try {
        await publicRequest('/users/me/devices/:deviceId', { deviceId: config.remoteAccessDeviceId }, 'DELETE');
        cloudRevocation = 'confirmed';
      } catch { cloudRevocation = 'pending'; }
    }
    return { enabled: false, cloudRevocation };
  }

  registerComputerUseNativeControl(async input => {
    switch (input.action) {
      case 'status': return status();
      case 'window': {
        const previous = headed;
        headed = input.mode === 'headed';
        try {
          await setup.setWindowMode(headed ? 'headed' : 'headless');
          if (headed) activePrompt?.controller.abort();
          else void showNextCode();
          return { mode: headed ? 'headed' : 'headless', windowVisible: setup.windowVisible() };
        } catch (error) { headed = previous; throw error; }
      }
      case 'login': {
        const result = await local('GET', '/oauth/google/auth-url') as { authUrl?: string };
        const url = new URL(result.authUrl || '');
        if (url.protocol !== 'https:' || url.hostname !== 'accounts.google.com') throw new Error('Unexpected sign-in URL');
        await shell.openExternal(url.href);
        return { opened: true };
      }
      case 'permissions': return setup.requestPermissions();
      case 'browser-setup': {
        await account();
        return setupComputerUseBrowser();
      }
      case 'browser-status': {
        await account();
        return getComputerUseBrowserStatus();
      }
      case 'enable': {
        await account();
        const config = await settings.getSettings();
        if (!config.remoteAccessDeviceName || !config.providerSettings?.chatProvider)
          throw new Error('Complete aglit init before enabling Anywhere Access');
        const permissions = await setup.permissions() as { supported?: boolean; screenRecording?: string; accessibility?: string };
        if (permissions.supported && (permissions.screenRecording !== 'granted' || permissions.accessibility !== 'granted'))
          throw new Error('Screen Recording and Accessibility permissions are required');
        return { ready: true };
      }
      case 'disable': return disable();
      case 'providers': {
        await account();
        return { preferred: (await settings.getSettings()).providerSettings?.chatProvider || null, providers: await detectComputerUseProviders() };
      }
      case 'configure': {
        await account();
        if (input.provider && !(await detectComputerUseProviders()).some(provider => provider.provider === input.provider && provider.authenticated))
          throw new Error('Selected provider has no usable local login. Sign in with that provider and rerun aglit init.');
        if (input.teamId) await publicRequest('/companies/teams/:teamId/access', { teamId: input.teamId });
        await settings.updateSettings({ remoteAccessDeviceName: input.name.trim() });
        if (input.provider) await settings.updateSettings({ providerSettings: { chatProvider: input.provider as 'codex' | 'claude', chatModel: 'system' } });
        // Selection is invitation context only. It cannot enroll a host in a team
        // or grant team members access to an independently owned computer.
        await storage.put('computer-use', 'team', { teamId: input.teamId || null });
        setComputerUseStartup(true);
        return status();
      }
      case 'open-teams': {
        await account();
        await shell.openExternal('https://teams.aglit.ai/');
        return { opened: true, url: 'https://teams.aglit.ai/' };
      }
      case 'teams': return publicRequest('/team/access', {});
      case 'setup-team': {
        const actor = await account();
        const config = await settings.getSettings();
        if (!config.remoteAccessDeviceId || !config.enableAnywhereAccess)
          throw new Error('Run aglit init and enable Anywhere Access first');
        const references = (await listPackageReferences(storage)).filter(reference =>
          reference.enabled !== false && (!input.workspaceId || reference.id === input.workspaceId));
        if (references.length !== 1) throw new Error('Select one installed workspace with --workspace; team setup does not create workspace records');
        const workspaceId = references[0].id;
        const managerAgentId = await resolveManagedWorkspacePrimaryAgentId(storage, workspaceId);
        if (!managerAgentId) throw new Error('The selected local workspace needs a primary assistant');
        const payload = {
          teamName: input.name.trim(), workspaceId, managerAgentId,
          managerDeviceId: config.remoteAccessDeviceId, deviceIds: [config.remoteAccessDeviceId],
          ...(input.teamId ? { teamId: input.teamId } : {}),
        };
        const signature = JSON.stringify([actor.userId, payload]);
        const pending = await storage.get<{ signature: string; requestId: string }>('computer-use', 'pending-team-setup');
        const requestId = pending?.signature === signature ? pending.requestId : randomUUID();
        await storage.put('computer-use', 'pending-team-setup', { signature, requestId });
        const team = await publicRequest('/team/setup', { ...payload, requestId }, 'POST') as { teamId: string };
        await storage.put('computer-use', 'team', { teamId: team.teamId });
        await storage.delete('computer-use', 'pending-team-setup');
        return { ...team, managementUrl: 'https://teams.aglit.ai/' };
      }
      case 'pipelines': {
        const current = await account();
        const catalog = await publicRequest('/remote-access/api/pipelines', {}) as { authenticatedEmail?: string; transport?: string; devices?: unknown[] };
        if (catalog.authenticatedEmail?.toLowerCase() !== current.email.toLowerCase() || catalog.transport !== 'device-encrypted' || !Array.isArray(catalog.devices))
          throw new Error('The authenticated pipeline catalog could not be confirmed');
        return catalog;
      }
      case 'open-pipelines': {
        await account();
        await shell.openExternal('https://pipelines.aglit.ai/');
        return { opened: true, url: 'https://pipelines.aglit.ai/' };
      }
      case 'invite': return publicRequest('/companies/teams/:teamId/access', {
        teamId: input.teamId, action: 'invite', value: input.email.trim().toLowerCase(),
      }, 'POST');
      case 'uninstall': {
        const config = await settings.getSettings();
        // Require the cloud revocation receipt before destroying credentials. On
        // network failure leave the installation available for a safe retry.
        await disable();
        if ((await settings.getSettings()).enableAnywhereAccess) throw new Error('Remote access is still enabled');
        if (config.remoteAccessDeviceId && await storage.get('computer-use', 'registration-owner'))
          await publicRequest('/users/me/devices/:deviceId', { deviceId: config.remoteAccessDeviceId }, 'DELETE');
        setComputerUseStartup(false);
        await local('POST', '/oauth/logout');
        fs.writeFileSync(path.join(root, 'uninstalling.json'), JSON.stringify({
          kind: 'aglit-computer-use-uninstall-v1', root, revoked: true, pid: process.pid,
        }) + '\n', { flag: 'wx', mode: 0o600 });
        // Give the native socket time to return its revocation receipt.
        setTimeout(() => app.quit(), 500);
        return { revoked: true, quitting: true, pid: process.pid };
      }
      default: throw new Error('Unsupported native Computer Use command');
    }
  });
}
