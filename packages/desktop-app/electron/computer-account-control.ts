import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { app, BaseWindow, dialog, shell, type MessageBoxOptions } from 'electron';
import { container } from 'tsyringe';
import { openRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';
import { decryptRemoteSessionPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { createTeamAccessClient, createTeamEnrollmentClient, isPersonalTeam, noApprovalDevicesMessage } from '@aglit-ai/runtime-api/provider/teams';
import { nodeTeamEnrollmentAdapter } from '../../runtime-api/src/node/teams-enrollment-client';
import { selectedAccountServerOrigin } from '../api/src/services/user/account-server-state';
import { writeAccountServerSelection } from '../api/src/services/user/account-server-state';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../api/src/services/core/oauth-storage-schema';
import { requireApplicationAuthorization } from '../api/src/services/user/account-server-service';
import { getAppBaseUrl, getPublicApiBaseUrl } from '../api/src/config/remote-config';
import { sshTunnels } from '../api/src/services/remote/ssh-tunnel-service';
import { readRemoteDeviceIdentity } from '../api/src/services/remote/remote-device-identity';
import { BaseRouter } from '../api/src/utils/base-router';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import type { SystemSettingsService } from '../api/src/services/system-settings-service';
import type { RemoteAccessService } from '../api/src/services/remote/remote-access-service';
import { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../api/src/utils/public-api-client';

/** Account, registration, Anywhere Access and team actions a computer performs
 * from its own runtime. "This machine" (computer-use.ts) and a VM computer
 * (mini-computer-cli.ts) share them; keys and account tokens stay in this
 * runtime, and no outer app supplies or receives them. */
export { COMPUTER_ACCOUNT_ACTIONS } from '../api/src/services/sdk/computer-use-control';
// Providers whose sign-in completes in this computer's own browser.
const BROWSER_PROVIDERS = ['google', 'apple', 'microsoft'];

// The CLI announces this wait before it starts (setup-team.cjs) and shows this
// timeout text instead of a general hint, so keep the two in step.
const LOCAL_SETUP_WAIT_MS = 120_000;
// Window title and outcome only: no account, team, code or token.
const logSetupApproval = (title: string, event: string) => console.info('[setup-approval] “' + title + '” window ' + event);

// A parentless macOS alert runs its own modal loop and stalls the device relay,
// including the desktop stream needed to see this prompt on a managed guest.
async function confirmLocalSetup(caller: AbortSignal | undefined, prompt: {
  action: string; message: string; detail: string; confirm: string;
}): Promise<void> {
  const title = 'Aglit ' + prompt.action.toLowerCase();
  caller?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const deadline = Date.now() + LOCAL_SETUP_WAIT_MS;
  const timer = setTimeout(cancel, LOCAL_SETUP_WAIT_MS);
  caller?.addEventListener('abort', cancel, { once: true });
  app.once('before-quit', cancel);
  let owner: BaseWindow | undefined;
  try {
    if (process.platform === 'darwin') {
      owner = new BaseWindow({
        width: 540, height: 320, title, frame: false, transparent: true,
        resizable: false, minimizable: false, maximizable: false, closable: false, show: false,
      });
      app.focus({ steal: true });
      owner.show();
    }
    const options: MessageBoxOptions = {
      signal: controller.signal,
      type: 'question', title, message: prompt.message, detail: prompt.detail,
      buttons: ['Cancel', prompt.confirm], defaultId: 0, cancelId: 0,
    };
    logSetupApproval(title, 'opened; waiting ' + LOCAL_SETUP_WAIT_MS / 60_000 + ' minutes');
    const choice = await (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options));
    if (Date.now() >= deadline) {
      logSetupApproval(title, 'timed out');
      throw Error('Timed out waiting for the “' + prompt.message + '” window (' + title + ') on this computer\'s own desktop. ' +
        'Nobody answered it within ' + LOCAL_SETUP_WAIT_MS / 60_000 + ' minutes. On a virtual machine it opens on the VM\'s own screen. ' +
        'Open that screen, run aglit init again and choose “' + prompt.confirm + '”.');
    }
    if (controller.signal.aborted || choice.response !== 1) {
      logSetupApproval(title, controller.signal.aborted ? 'closed because setup stopped' : 'answered: cancel');
      throw Error(prompt.action + ' cancelled.');
    }
    logSetupApproval(title, 'answered: ' + prompt.confirm);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', cancel);
    app.removeListener('before-quit', cancel);
    if (owner && !owner.isDestroyed()) owner.destroy();
  }
}

export function createComputerAccountControl(deps: {
  storage: FileStorageManager;
  settings: SystemSettingsService;
  remote: RemoteAccessService;
  status: () => Promise<Record<string, unknown>>;
  /** "This machine" requires its control permissions before Anywhere Access; a VM's are granted by its setup. */
  permissions?: () => Promise<unknown>;
}) {
  const { storage, settings, remote, status } = deps;
  const local = (method: string, route: string) => BaseRouter.handleApiRequest({ method, path: route }, { isIpc: true });

  // Aglit account operations use the original, origin-bound application session.
  async function account() {
    const { session: current, credentials, token, origin } = await requireApplicationAuthorization(storage);
    const headers: Record<string, string> = current.user.provider === 'oidc'
      ? createBearerAuthHeaders(token) as Record<string, string>
      : { Cookie: `aglit_session_id=${encodeURIComponent(credentials.sessionId)}`, 'X-AGLIT-CSRF': credentials.csrfToken };
    // A one-way marker of the current account session, so a fresh sign-in can be told
    // apart from the stored one without exposing the session.
    const session = createHash('sha256').update(credentials.sessionId).digest('hex').slice(0, 16);
    return { userId: current.user.id, email: current.user.email, headers, origin, session };
  }

  async function publicRequest(route: string, input: Record<string, unknown>, method: 'GET' | 'POST' | 'DELETE' = 'GET', expectedUserId?: string) {
    const { headers, userId } = await account();
    if (expectedUserId && userId !== expectedUserId) throw Error('The setup account changed during team registration.');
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
    if (route === '/team/enrollment' && response.status === 503) {
      const failure = await response.json().catch(() => null) as {error?: unknown} | null;
      if (failure?.error === noApprovalDevicesMessage) throw Error(noApprovalDevicesMessage);
    }
    if (!response.ok) throw new Error(`Account/team request denied (${response.status})`);
    return response.json();
  }

  async function disable(by: 'anywhere_access_disabled' | 'account_signed_out' = 'anywhere_access_disabled') {
    await sshTunnels(storage).stop();
    await settings.updateSettings({ enableAnywhereAccess: false });
    // Turning Anywhere Access off keeps paired keys trusted. A sign-out the person
    // chooses revokes them, so every device pairs again with its code.
    await container.resolve(RemoteSessionService).revokeAllSessions(by);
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

  const teams = (expectedUserId?: string) => createTeamAccessClient(body => publicRequest('/team/access', body ?? {}, body ? 'POST' : 'GET', expectedUserId));
  // A chosen sign-out also clears the keys this computer stored to reach other
  // computers, so signing back in pairs again with each computer's code.
  const forgetPairingKeys = async (userId: string) => {
    const owned = (key: string, prefix: unknown[]) => key.startsWith(JSON.stringify(prefix).slice(0, -1) + ',');
    for (const key of await storage.list('security/peer-recovery-clients'))
      if (owned(key, [userId]) || owned(key, ['native', userId])) await storage.delete('security/peer-recovery-clients', key);
    for (const key of await storage.list('security/team-client-grants'))
      if (owned(key, [userId])) await storage.delete('security/team-client-grants', key);
    await storage.delete('security/team-client-identities', userId);
  };
  const forgetRegistration = async () => {
    await storage.delete('computer-use', 'team');
    await storage.delete('computer-use', 'pending-team-setup');
    await storage.delete('computer-use', 'registration-owner');
  };

  async function accessOwner() {
    const { origin, session, credentials } = await requireApplicationAuthorization(storage);
    const deviceId = await remote.getRegisteredDeviceId();
    const owner = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
    if (owner && (owner.userId !== session.user.id || owner.deviceId !== deviceId))
      throw Error('Sign in as this Computer Use installation owner before changing remote access.');
    return { email: session.user.email, userId: session.user.id, deviceId,
      key: JSON.stringify([origin, session.user.id, credentials.sessionId, deviceId]) };
  }

  async function refreshProjects() {
    if ((await settings.getSettings()).projectSyncEnabled === false) return;
    const { folderSync } = await import('../api/src/services/devices/folder-sync-service');
    folderSync(storage).account.enrollmentChanged();
  }
  async function verifyClient(owner: Awaited<ReturnType<typeof accessOwner>>, signal?: AbortSignal) {
    const { readEnrolledAccountDevices } = await import('../api/src/services/remote/personal-device-enrollment');
    const devices = await readEnrolledAccountDevices(storage, signal, { view: 'enrollment', refreshOnce: true });
    const self = devices.filter(row => row.deviceId === owner.deviceId);
    const identity = await readRemoteDeviceIdentity(storage.userDataPath);
    if (self.length !== 1 || self[0].owned !== true || self[0].accountSignedOutAt ||
        self[0].publicKeyFingerprint !== identity.fingerprint || (await accessOwner()).key !== owner.key)
      throw Error('This account and computer signing key could not be verified.');
    signal?.throwIfAborted();
    return identity.fingerprint;
  }
  async function assertDevice(expected: string) {
    if (await remote.getRegisteredDeviceId() !== expected || (await settings.getSettings()).remoteAccessDeviceId !== expected)
      throw Error('This is a different computer. Check the enrolled device ID with aglit access status.');
  }

  type Team = Awaited<ReturnType<ReturnType<typeof createTeamAccessClient>['list']>>['teams'][number];

  // A device session cannot move computers or administer the account. For a
  // first roster, require the accepted owner's own single managed computer.
  const firstManager = (team: Team, deviceId: string, email: string) =>
    team.kind === 'managed' && team.managerDeviceId === deviceId &&
    team.agents.length === 1 && team.agents[0].deviceId === deviceId &&
    team.members.some(member => member.isSelf && member.isOwner && member.status === 'accepted' &&
      member.role === 'team_admin' && member.email.toLowerCase() === email.toLowerCase());

  async function assignment(userId: string, deviceId: string) {
    const catalog = await teams(userId).list();
    const assigned = catalog.teams.filter(team => team.agents.some(agent => agent.deviceId === deviceId));
    if (catalog.partial !== false || assigned.length !== 1)
      throw Error('Cannot verify one team for this computer. Check the complete roster in Teams before moving it.');
    return assigned[0];
  }

  // Return only device-scoped evidence. The account catalog alone cannot establish native trust.
  async function checkAssignment(deviceId: string) {
    await assertDevice(deviceId);
    const actor = await account();
    const team = await assignment(actor.userId, deviceId);
    const { currentEnrollmentTeam } = await import('../api/src/services/remote/team-enrollment-trust');
    const { approvedEnrollmentTeam } = await import('../api/src/services/remote/team-enrollment-state');
    const saved = await approvedEnrollmentTeam(storage);
    // A previous team's local approval already establishes a mismatch. Don't refresh it.
    let roster = 'different';
    if (!saved || saved.teamId === team.teamId) {
      const native = await currentEnrollmentTeam(storage, deviceId, 'required').catch(() => null);
      roster = !native ? 'unavailable' : native.teamId === team.teamId ? 'matched' : 'different';
    }
    await assertDevice(deviceId);
    const current = await account();
    if (current.session !== actor.session || current.userId !== actor.userId || current.origin !== actor.origin)
      throw Error('The account changed. Check the team again.');
    return {
      deviceId, teamId: team.teamId, teamName: team.teamName, manager: team.managerDeviceId === deviceId,
      personal: isPersonalTeam(team), roster,
      needsManagerApproval: saved?.teamId !== team.teamId && firstManager(team, deviceId, actor.email),
    };
  }

  async function run(input: Record<string, string>, approvalSignal?: AbortSignal): Promise<unknown> {
    // A local opt-out before login only saves a preference. Never enroll or start a listener here.
    const remoteOff = input.action === 'disable' && !input.expectedDeviceId;
    const syncOff = input.action === 'project-sync' && input.enabled === 'false';
    if (approvalSignal && (remoteOff || syncOff)) {
      const signedIn = await account().catch(error => {
        if (error?.status !== 401) throw error;
        return null;
      });
      if (!signedIn) {
        approvalSignal.throwIfAborted();
        await settings.updateSettings(remoteOff ? { enableAnywhereAccess: false } : { projectSyncEnabled: false });
        return status();
      }
    }
    switch (input.action) {
      case 'account-sign-out': {
        const { userId } = await account();
        await require('./computer-use-sign-out.cjs').signOutComputerUse({
          registeredDevice: async () => {
            const config = await settings.getSettings();
            return config.remoteAccessDeviceId && await storage.get('computer-use','registration-owner') ? config.remoteAccessDeviceId : null;
          }, disable: () => disable('account_signed_out'),
          isDisabled: async () => !(await settings.getSettings()).enableAnywhereAccess,
          revoke: async (deviceId: string) => publicRequest('/users/me/devices/:deviceId', {deviceId}, 'DELETE'),
          logout: () => local('POST','/oauth/logout'),
          forgetRegistration: async () => { await forgetPairingKeys(userId); await forgetRegistration(); },
        });
        return status();
      }
      case 'account-reset': {
        // Needs no account server, so it works when the server rejects the session.
        const result = await require('./computer-use-account-reset.cjs').resetComputerAccount({
          disable,
          isDisabled: async () => !(await settings.getSettings()).enableAnywhereAccess,
          deactivateSessions: async () => {
            const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
            if (!data) return;
            for (const session of Object.values(data.userSessions)) session.session.isActive = false;
            await storage.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', data);
          },
          forgetRegistration,
          resetAccountServer: async () => writeAccountServerSelection({ origin: null, revision: randomBytes(32).toString('base64url') }),
        });
        return { ...result, status: await status() };
      }
      case 'account-server': {
        const {accountServerController}=await import('../api/src/services/user/account-server-service');
        const operations:Record<string,'get_account_server'|'inspect_account_server'|'set_account_server'|'sign_in_account_server'>={get:'get_account_server',inspect:'inspect_account_server',set:'set_account_server','sign-in':'sign_in_account_server'};
        const action=operations[input.operation||'get'];
        if(!Object.prototype.hasOwnProperty.call(operations,input.operation||'get'))throw new Error('Unknown account server operation');
        return accountServerController(storage).run({action,...(input.server_url!==undefined?{server_url:input.server_url}:{}),...(input.provider_id!==undefined?{provider_id:input.provider_id}:{})});
      }
      case 'login': {
        if (selectedAccountServerOrigin()) {
          const { accountServerController } = await import('../api/src/services/user/account-server-service');
          const controller = accountServerController(storage);
          const discovery = await controller.run({action:'inspect_account_server',server_url:selectedAccountServerOrigin()!});
          const providers = (discovery as {providers?: Array<{id:string}>}).providers;
          const provider=providers?.find(p=>p.id===input.provider_id)??(!input.provider_id&&providers?.length===1?providers[0]:null);
          if (!provider) throw new Error('Choose a company sign-in provider in Account Management or run aglit init --auth-provider ID');
          return controller.run({action:'sign_in_account_server',provider_id:provider.id});
        }
        // Setup shows the terms notice in the terminal. No window here: over SSH or on a
        // virtual machine nobody sees it, and sign-in then times out.
        const signupDeclaration = 'age-and-terms-2026-12-14';
        if (input.provider_id === 'email') {
          // One-time code sent to the address; the code is typed by the person, never stored here.
          const { localEmailSignIn } = await import('../api/src/services/user/account-server-service');
          approvalSignal?.throwIfAborted();
          const result = await localEmailSignIn(storage, { email: input.email, ...(input.code ? { code: input.code, signupDeclaration } : {}) });
          if (!result.available) throw Error('Email sign-in is unavailable for this account server');
          if (!result.ok) throw Error(result.message || (input.code ? 'That code did not work' : 'The sign-in code could not be sent'));
          return input.code ? status() : { codeSent: true };
        }
        const provider = input.provider_id || 'google';
        if (!BROWSER_PROVIDERS.includes(provider)) throw Error('Choose Google, Apple, Microsoft or email sign-in');
        // The provider page opens in this computer's own browser, so its callback
        // returns to this runtime; for a VM that is the VM's desktop, shown in its viewer.
        const result = await local('GET', `/oauth/${provider}/auth-url?signupDeclaration=${signupDeclaration}`) as { authUrl?: string };
        const url = new URL(result.authUrl || '');
        const hosts: Record<string, string> = { google: 'accounts.google.com', apple: 'appleid.apple.com', microsoft: 'login.microsoftonline.com' };
        if (url.protocol !== 'https:' || url.hostname !== hosts[provider]) throw new Error('Unexpected sign-in URL');
        // The link is also returned, so the CLI can show it when no browser opens.
        approvalSignal?.throwIfAborted();
        const opened = await shell.openExternal(url.href).then(() => true, () => false);
        return { opened, provider, url: url.href };
      }
      case 'register-local-device':
        return require('./computer-use-local-device-registration.cjs').registerLocalDevice({
          account, settings, storage, status,
          verifyIdentity(deviceId: string) {
            // VM identity is managed by its own installation record.
            if (process.argv.includes('--aglit-mini-computer-cli')) return;
            if (!deviceId) throw Error('Original Computer Use registration required');
            require('../shared/native-computer-identity.cjs').resolveNativeComputerIdentity(
              storage.userDataPath, getPublicApiBaseUrl(), deviceId);
          },
        });
      case 'project-sync': {
        if (!approvalSignal) throw Error('Use the local tray or terminal to change Project Sync.');
        const original = await accessOwner();
        const enabled = input.enabled === 'true';
        if (enabled && (await settings.getSettings()).projectSyncEnabled === false) {
          await confirmLocalSetup(approvalSignal, {
            action: 'Project Sync', message: 'Enable Project Sync on this computer?',
            detail: original.email + '\nResume registered project shares and mounts for this computer.',
            confirm: 'Enable',
          });
        }
        if ((await accessOwner()).key !== original.key) throw Error('The setup account or computer changed.');
        approvalSignal.throwIfAborted();
        const { folderSync } = await import('../api/src/services/devices/folder-sync-service');
        await settings.updateSettings({ projectSyncEnabled: enabled });
        await folderSync(storage).applyPreference();
        return status();
      }
      case 'enroll-client': {
        if (!approvalSignal) throw Error('Run setup on this computer.');
        const owner = await accessOwner();
        if ((await settings.getSettings()).enableAnywhereAccess !== false)
          throw Error('Turn off Remote Control before client-only enrollment.');
        approvalSignal.throwIfAborted();
        await remote.enrollClient(owner.userId, owner.deviceId);
        const fingerprint = await verifyClient(owner, approvalSignal);
        await storage.put('computer-use', 'registration-owner', {
          userId: owner.userId, deviceId: owner.deviceId, fingerprint,
        });
        await refreshProjects();
        return status();
      }
      case 'enable': {
        const original = await accessOwner();
        const permissions = await deps.permissions?.() as { supported?: boolean; screenRecording?: string; accessibility?: string } | undefined;
        if (permissions?.supported && (permissions.screenRecording !== 'granted' || permissions.accessibility !== 'granted'))
          throw new Error('Anywhere Access needs Screen Recording and Accessibility. Allow Aglit in System Settings → Privacy & Security, then run aglit access enable again.');
        if ((await settings.getSettings()).enableAnywhereAccess === true) return status();
        if (!approvalSignal) throw Error('Enable Anywhere Access from the local Aglit terminal.');
        const { confirmNativeAccessChange } = await import('../api/src/services/sdk/native-access-review');
        const beforeDecision = async () => {
          approvalSignal.throwIfAborted();
          if ((await accessOwner()).key !== original.key)
            throw Error('The signed-in account or registered computer changed during approval.');
          approvalSignal.throwIfAborted();
        };
        const approved = await confirmNativeAccessChange({ enable: true, email: original.email, settings,
          // Three minutes, then Touch ID, stays inside the CLI's five-minute enable wait.
          approvalId: randomUUID(), beforeDecision, signal: approvalSignal, timeoutMs: 180_000 });
        if (!approved) return { ...await status(), requiresLocalApproval: true };
        const { enableNativeComputerUseAccess } = await import('../api/src/services/sdk/computer-use-control');
        const result = await enableNativeComputerUseAccess(input.requireTwoFactor === 'true', async owner => {
          if (owner.userId !== original.userId || owner.deviceId !== original.deviceId)
            throw Error('The accepted approval belongs to a different account or computer.');
          await beforeDecision();
        }) as { success?: boolean; error?: string };
        if (result?.success !== true) throw Error(result?.error || 'Anywhere Access change failed');
        return status();
      }
      case 'remote-codes': {
        await accessOwner();
        const summary = await container.resolve(RemoteSessionService).getSummary({ includeCodes: true });
        const now = Date.now();
        return { twoFactorRequired: await settings.isAnywhereAccessTwoFactorRequired(),
          codes: summary.challenges.filter(challenge => challenge.status === 'pending' && typeof challenge.code === 'string' &&
            /^[0-9]{4,12}$/.test(challenge.code) && Date.parse(challenge.expiresAt) > now)
            .map(({ challengeId, code, deviceLabel, userEmail, userAgentSummary, expiresAt }) =>
              ({ challengeId, code, deviceLabel, userEmail, userAgentSummary: userAgentSummary ?? null, expiresAt })) };
      }
      case 'disable': {
        if (input.expectedDeviceId) await assertDevice(input.expectedDeviceId);
        const result = await BaseRouter.handleApiRequest({ method: 'PUT', path: '/system/settings/anywhere-access',
          body: { enableAnywhereAccess: false } }, { isIpc: true }) as { success?: boolean; error?: string };
        if (result?.success !== true) throw Error(result?.error || 'Anywhere Access change failed');
        return status();
      }
      case 'open-teams': {
        await account();
        await shell.openExternal(`${getAppBaseUrl()}/?settings=teams`);
        return { opened: true, url: `${getAppBaseUrl()}/?settings=teams` };
      }
      case 'teams': return input.expectedDeviceId ? checkAssignment(input.expectedDeviceId) : teams().list();
      case 'register-team': return registerTeam(input, approvalSignal);
      case 'enroll-team': return enrollTeam(input);
      default: throw new Error('Unsupported computer account command');
    }
  }

  async function registerTeam(input: Record<string, string>, signal?: AbortSignal) {
    const { deviceId } = input;
    const actor = await account();
    const assertCurrent = async () => {
      await assertDevice(deviceId);
      const current = await account();
      if (current.userId !== actor.userId || current.session !== actor.session || current.origin !== actor.origin ||
          current.email !== input.accountEmail)
        throw Error('The setup account or computer changed. Rerun aglit init to choose its team.');
      signal?.throwIfAborted();
    };
    await assertCurrent();
    if (!(await settings.getSettings()).enableAnywhereAccess) {
      const owner = await accessOwner();
      const saved = await storage.get<{userId: string; deviceId: string}>('computer-use', 'registration-owner');
      if (saved?.userId !== actor.userId || saved?.deviceId !== deviceId || owner.userId !== actor.userId)
        throw Error('Verified client enrollment required.');
      await verifyClient(owner, signal);
      await assertCurrent();
    }
    const team = await assignment(actor.userId, deviceId);
    const { teamId, teamName } = team;
    if ((input.teamId !== teamId && !(input.teamId === 'personal' && isPersonalTeam(team))) ||
        (input.sourceTeamId && input.sourceTeamId !== teamId))
      throw Error('The computer is assigned to ' + teamName + '. Only its owner can move it in Teams on the web.');
    const { approvedEnrollmentTeam, activateFirstManager } = await import('../api/src/services/remote/team-enrollment-state');
    const previous = await approvedEnrollmentTeam(storage);
    if (previous?.teamId !== teamId && firstManager(team, deviceId, actor.email)) {
      if (!signal) throw Error('Run aglit init interactively on this computer to confirm its first roster.');
      const { verifySoleTeamComputer } = await import('../api/src/services/remote/team-membership-reconciliation');
      const { readEnrolledAccountDevices } = await import('../api/src/services/remote/personal-device-enrollment');
      const verifyOwner = async () => {
        const owner = await accessOwner();
        if (owner.userId !== actor.userId || owner.deviceId !== deviceId)
          throw Error('This installation belongs to another account or device.');
        const devices = await readEnrolledAccountDevices(storage, signal, { view: 'enrollment', refreshOnce: true });
        const self = devices.filter(row => row.deviceId === deviceId);
        const identity = await verifySoleTeamComputer(storage, deviceId, teamId);
        if (self.length !== 1 || self[0].owned !== true || self[0].accountSignedOutAt || self[0].employeeTeam?.id !== teamId ||
            self[0].publicKeyFingerprint !== identity.fingerprint)
          throw Error('The enrolled owner, key or team could not be confirmed. Run aglit teams check before retrying init.');
        await assertCurrent();
        return identity;
      };
      const identity = await verifyOwner();
      const label = teamName.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 100);
      await confirmLocalSetup(signal, {
        action: 'Team setup', message: 'Start the roster for ' + label + '?', confirm: 'Confirm this computer',
        detail: [actor.email, 'Team ID ' + teamId, 'Computer ID ' + deviceId,
          previous ? 'This replaces the local roster for ' + previous.teamId + '.' : '',
          'Only this computer will be trusted. Other computers need separate approval.'].filter(Boolean).join('\n'),
      });
      await activateFirstManager(storage, { deviceId, teamId, account: actor.email.toLowerCase(),
        publicKey: identity.publicKey, previous, signal, revalidate: async () => {
          const latest = await assignment(actor.userId, deviceId);
          if (latest.teamId !== teamId || latest.teamName !== teamName || !firstManager(latest, deviceId, actor.email) ||
              (await verifyOwner()).publicKey !== identity.publicKey)
            throw Error('Team or computer changed during approval. Run aglit teams check again.');
        } });
      const { publishDeviceChange } = await import('../api/src/services/core/device-change-bus');
      publishDeviceChange('team-security');
    } else if (previous && previous.teamId !== teamId) {
      throw Error('The trusted roster still belongs to another team. Have an approved destination computer admit this one in Security.');
    }
    const { currentEnrollmentTeam } = await import('../api/src/services/remote/team-enrollment-trust');
    const trusted = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (trusted?.teamId !== teamId || !trusted.computers.some(peer => peer.deviceId === deviceId))
      throw Error('Could not verify this computer in the current team roster. Run aglit teams check. Do not repeat the transfer.');
    await assertCurrent();
    await storage.put('computer-use', 'team', { teamId, accountUserId: actor.userId });
    await refreshProjects();
    return { teamId, teamName };
  }

  async function enrollTeam(input: Record<string, string>) {
    const actor = await account();
    const key = JSON.stringify([actor.userId, input.teamId]);
    let client = await storage.get<{ clientInstanceId: string; privateKey: string; encryptionPrivateKey: string; encryptionPublicKey: string }>('security/team-client-identities', actor.userId);
    if (!client) {
      const encryption = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      client = { clientInstanceId: randomUUID(),
        privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        encryptionPrivateKey: encryption.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        encryptionPublicKey: encryption.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
      await storage.put('security/team-client-identities', actor.userId, client);
    }
    let workflow = await storage.get<any>('security/team-client-workflows', key);
    if (workflow?.clientInstanceId !== client.clientInstanceId) workflow = undefined;
    if (!workflow || Date.now() - workflow.createdAt > 5 * 60000) {
      const candidate = await publicRequest('/team/enrollment', { teamId: input.teamId }, 'POST') as any;
      workflow = { ...candidate, createdAt: Date.now(), clientInstanceId: client.clientInstanceId,
        encryptionPublicKey: client.encryptionPublicKey, progress: { approvals: [], activated: [] } };
      await storage.put('security/team-client-workflows', key, workflow);
    }
    const codes = JSON.parse(input.codes);
    if (Object.keys(codes).some(id => !workflow.proposal.computers.some((peer: any) => peer.deviceId === id)))
      throw Error('A code targets a computer outside this team');
    const localDeviceId = (await settings.getSettings()).remoteAccessDeviceId;
    const registered = workflow.proposal.computers.find((peer: { deviceId: string }) => peer.deviceId === localDeviceId);
    const device = registered ? await readRemoteDeviceIdentity(storage.userDataPath) : undefined;
    if (registered && registered.publicKey !== device?.publicKey)
      throw Error('The registered computer identity changed during enrollment.');
    const signingKey = device?.key ?? client.privateKey;
    const clientSigningPublicKey = createPublicKey(signingKey)
      .export({ type: 'spki', format: 'der' }).toString('base64');
    const adapter = nodeTeamEnrollmentAdapter({ account: actor.email.toLowerCase(),
      clientInstanceId: workflow.clientInstanceId, encryptionPublicKey: workflow.encryptionPublicKey,
      privateKey: signingKey,
      request: async (deviceId, body, resetChallenge) => {
        const url = new URL('/remote-access/api/auth', getPublicApiBaseUrl());
        url.searchParams.set('deviceId', deviceId);
        if (!body) url.searchParams.set('pairDevice', '1');
        if (resetChallenge) url.searchParams.set('resetChallenge', '1');
        const current = await account();
        if (current.userId !== actor.userId) throw Error('Account changed during team enrollment');
        const bootstrapNonce = body ? randomBytes(32).toString('base64url') : null;
        const response = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'error',
          headers: { ...current.headers, Origin: url.origin, 'Content-Type': 'application/json',
            'X-Aglit-Client-Instance': workflow.clientInstanceId,
            'X-Aglit-Device-Label': 'Aglit CLI',
            ...(bootstrapNonce ? { 'X-Aglit-Bootstrap-Version': '2', 'X-Aglit-Bootstrap-Nonce': bootstrapNonce } : {}) },
          ...(body ? { body: JSON.stringify({ ...body, deviceId }) } : {}), signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw Error(`Computer unavailable or approval denied (${response.status})`);
        const payload: unknown = await response.json();
        if (!body) return payload;
        const pairing = body.pairing;
        if (pairing && typeof pairing === 'object' && !Array.isArray(pairing) &&
            (pairing as { stage?: unknown }).stage === 'start') return payload;
        return openRemoteBootstrapEnvelope(payload, {
          requestNonce: bootstrapNonce!, httpStatus: response.status,
          path: '/remote-access/api/auth', deviceId,
          authenticatedEmail: actor.email.toLowerCase(),
          clientEncryptionPublicKey: workflow.encryptionPublicKey,
          clientSigningPublicKey,
        }, (envelope, serverPublicKey) => {
          const sharedSecret = diffieHellman({
            privateKey: createPrivateKey(client!.encryptionPrivateKey),
            publicKey: createPublicKey({ key: Buffer.from(serverPublicKey, 'base64'), type: 'spki', format: 'der' }),
          });
          const key = createHash('sha256').update(sharedSecret).digest();
          try {
            return decryptRemoteSessionPayload(key, envelope);
          } finally {
            key.fill(0);
            sharedSecret.fill(0);
          }
        });
      },
    });
    const result = await createTeamEnrollmentClient({ ...adapter, save: async progress => {
      workflow.progress = progress; await storage.put('security/team-client-workflows', key, workflow);
    } }).enroll(workflow.proposal, codes, workflow.progress);
    if (result.complete) {
      await storage.put('security/team-client-grants', key, result.approvals[0]);
      await storage.delete('security/team-client-workflows', key);
    }
    if (result.complete) await refreshProjects();
    return { complete: result.complete, activated: result.activated,
      requested: (result.requested ?? []).map(deviceId => ({ deviceId, name: workflow.computerNames[deviceId] || deviceId })),
      pending: result.pending.map(value => ({ computer: workflow.computerNames[value.deviceId] || value.deviceId, reason: value.reason })),
      managementUrl: `${getAppBaseUrl()}/?settings=teams` };
  }

  /** Mini computer only: the physical host's VM custody already decided to
   * enable access, so its verified grant replaces the guest's local dialog.
   * The same owner checks as `enable` bind the change to the granted account. */
  async function enableHostGranted(verify: (owner: { email: string; deviceId: string | null }) => Promise<void>): Promise<unknown> {
    const original = await accessOwner();
    await verify({ email: original.email, deviceId: original.deviceId || null });
    if ((await settings.getSettings()).enableAnywhereAccess === true) return status();
    const { enableNativeComputerUseAccess } = await import('../api/src/services/sdk/computer-use-control');
    const result = await enableNativeComputerUseAccess(true, async owner => {
      if (owner.userId !== original.userId || owner.deviceId !== original.deviceId ||
          (await accessOwner()).key !== original.key)
        throw Error('The signed-in account or registered computer changed during host setup.');
    }) as { success?: boolean; error?: string };
    if (result?.success !== true) throw Error(result?.error || 'Anywhere Access change failed');
    return status();
  }

  return { account, publicRequest, disable, run, enableHostGranted };
}
