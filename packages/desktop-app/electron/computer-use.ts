import {selectedAccountServerOrigin,readAccountServerSelection} from '../api/src/services/user/account-server-state';
import { getPublicApiBaseUrl } from '../api/src/config/remote-config';
import { randomUUID } from 'node:crypto';
import { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import type { EmployeeManagementService } from '../api/src/services/agent/employee-management-service';
import { sshTunnels } from '../api/src/services/remote/ssh-tunnel-service';
import { PROVIDER_DEFAULT_MODEL_SELECTION } from '@aglit-ai/types';
import { loginComputerUseCopilot, computerUseCopilotLoginState, restoreComputerUseCopilot, restoreComputerUseCopilotAccounts } from './computer-use-copilot';
import { app, dialog, shell, systemPreferences } from 'electron';
import { readRemoteDeviceIdentity } from '../api/src/services/remote/remote-device-identity';
import { prepareComputerUseModelConnections, importComputerUseCodexAccount } from './computer-use-model-connection';
import { currentModelOwner, userModelConnections } from '../api/src/services/provider/user-model-connections';
import { mountComputerUseHistoryOwner } from '../api/src/services/provider/computer-use-history-owner';
import { prepareUserModelConnectionBroker, registerUserModelConnectionPreparation } from '../api/src/services/provider/model-connection-broker';
import { validateModelOperation } from '../api/src/routers/model-connections-router';
import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { BaseRouter } from '../api/src/utils/base-router';
import { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../api/src/services/core/oauth-storage-schema';
import { SystemSettingsService } from '../api/src/services/system-settings-service';
import { RemoteAccessService } from '../api/src/services/remote/remote-access-service';
import { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import { getAppBaseUrl, getRemoteInfraConfig } from '../api/src/config/remote-config';
import { UserOAuthRouter } from '../api/src/routers/user-oauth-router';
import { registerComputerUseNativeControl } from '../api/src/services/sdk/computer-use-control';
import { COMPUTER_ACCOUNT_ACTIONS, createComputerAccountControl } from './computer-account-control';
import { detectComputerUseProviders } from './computer-use-providers';
import { setComputerUseStartup } from './computer-use-startup';
import { configureBundledComputerUseHelper } from './computer-use-bundled-helper';
import { setupComputerUseBrowser, getComputerUseBrowserStatus, refreshComputerUseBrowserRegistration, refreshManagedComputerUseExtension, chromeProfileAccessSettingsUrl } from './computer-use-browser-setup';
import type { ComputerUseTrayState } from './computer-use-tray';
import { createComputerUseUpdateControl, recordRuntimeLiveness } from './computer-use-update';
import { createComputerUseUpdateChatRecovery, readInterruptedComputerUseInvocations } from './computer-use-update-chats';
import { miniComputerCliRuntime } from './mini-computer-environment';
import { getComputerUsePermissionStatus } from './computer-use-permissions';
import { getRuntimeDrainStatus } from '../api/src/services/deploy/deployment-continuity';
import { getActiveProviderInvocations, getResidentProviderInvocations, getActiveToolCount } from '../api/src/services/chat/chat-orchestrator-service';
import { RemoteDesktopWebRtcService } from '../api/src/services/core/desktop/remote-desktop-webrtc-service';
import { activeFolderSyncTransfers } from '../api/src/services/devices/folder-sync-service';
import { readDevicePipelineRepairActivity, prepareDevicePipelineNativeRetirement } from '../api/src/services/core/device-pipeline-runtime';
import { ProviderProcessManagerService } from '../api/src/services/provider/provider-process-manager-service';
import { runtimeReleasePublicKey } from '../api/src/services/deploy/runtime-release-key';
import { getDesktopBuildInfo } from '../api/src/build-info';

export const isComputerUse = (): boolean => process.argv.includes('--computer-use');
let headed = false;
export const isComputerUseHeaded = (): boolean => isComputerUse() && headed;

type NativeSetup = {
  permissions: () => Promise<unknown>;
  requestPermissions: (options?: { permission?: 'screen-recording' | 'accessibility'; signal?: AbortSignal }) => Promise<unknown>;
  setWindowMode: (mode: 'headless' | 'headed') => Promise<void>;
  windowVisible: () => boolean;
};

export function captureInterruptedComputerUseChats() {
  if (!isComputerUse() && !miniComputerCliRuntime) return [];
  try { return readInterruptedComputerUseInvocations(); }
  catch (error) {
    console.warn('[Update chat recovery] Could not read the previous provider registry', error);
    return [];
  }
}

export let readComputerUseTrayState: (() => Promise<ComputerUseTrayState>) | undefined;

export async function initializeComputerUse(setup: NativeSetup, interruptedChats: ReturnType<typeof captureInterruptedComputerUseChats>): Promise<void> {
  if (!isComputerUse()) return;
  if (process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_LOCAL_GUEST === '1')
    throw new Error('Computer Use cannot adopt an existing guest identity');
  const storage = container.resolve<FileStorageManager>('FileStorageManager');
  const profile = storage.userDataPath;
  const root = path.dirname(profile);
  const scope = require('../shared/desktop-environment.cjs').packagedDescriptor();
  const rootName = scope ? 'Aglit Computer Use (' + (scope.environment === 'staging' ? 'Staging' : 'Dev') + ')' : 'Aglit Computer Use';
  if (path.basename(root) !== rootName || path.basename(profile) !== (scope?.profileName || 'profile') ||
      fs.realpathSync(root) !== root || fs.lstatSync(profile).isSymbolicLink())
    throw new Error('Dedicated Computer Use installation profile required');
  const development = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
  if (development && development.profile !== profile) throw Error('Source profile differs');
  const installation = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
  if (installation.kind !== (development ? 'aglit-computer-use-development-v1' : 'aglit-computer-use-installation-v1') ||
      fs.realpathSync(installation.executable) !== fs.realpathSync(app.getPath('exe')) ||
      (scope && (installation.environment !== scope.environment || installation.root !== root || installation.profile !== profile)))
    throw new Error('Computer Use installed executable differs');
  if (!development) {
    try { refreshComputerUseBrowserRegistration(); }
    catch { console.warn('[Computer Use] Existing browser registration could not be refreshed; browser setup is required.'); }
    // After startup settles (and Chrome's bridge reconnects), bring the managed
    // Dev/Staging extension up to this runtime's bundled build.
    if (scope) setTimeout(() => void refreshManagedComputerUseExtension().then(result =>
      console.log('[Computer Use] Managed browser extension:', result.state, result.message || '')), 30_000).unref();
  }
  if (!development) {
    try {
      const releaseSchedulerOwner = await require('../api/src/services/task/computer-use-scheduler-owner.cjs').mount(profile);
      app.once('before-quit', releaseSchedulerOwner);
    } catch (error) {
      if (process.platform !== 'win32' || !(error instanceof Error) ||
          error.message !== 'Native Windows build custody unavailable (EPERM)') throw error;
      // The scheduler can only claim work after its native ownership check passes.
      console.warn('[Computer Use] Scheduler unavailable because Windows denied native custody.');
    }
  }
  let nativeComputerUseHelperAvailable = false;
  if (!development) {
    configureBundledComputerUseHelper(process.resourcesPath);
    nativeComputerUseHelperAvailable = true;
  } else if (process.env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE) {
    const helper = process.env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE;
    require('../scripts/utils/codex-computer-use-bundle.cjs').inspect(helper);
    process.env.SKY_CUA_SERVICE_PATH = helper;
    nativeComputerUseHelperAvailable = true;
  }
  const setupRepairRuntimeId = randomUUID();
  const settings = container.resolve(SystemSettingsService);
  const remote = container.resolve<RemoteAccessService>('RemoteAccessService');
  const local = (method: string, route: string) => BaseRouter.handleApiRequest({ method, path: route }, { isIpc: true });
  // Each native history read proves the original installation. The proof reads the receipt
  // and resolves three paths synchronously, so reuse a passing proof for a few seconds.
  let installationProvenAt = 0;
  const releaseHistoryOwner = mountComputerUseHistoryOwner(profile, async () => {
    if (storage.userDataPath !== profile) throw Error('Original Computer Use installation required');
    if (Date.now() - installationProvenAt >= 5_000) {
      installationProvenAt = 0;
      const receipt = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
      if (fs.realpathSync(profile) !== profile ||
          receipt.kind !== installation.kind || receipt.executable !== installation.executable ||
          fs.realpathSync(receipt.executable) !== fs.realpathSync(app.getPath('exe')))
        throw Error('Original Computer Use installation required');
      installationProvenAt = Date.now();
    }
    const owner = await currentModelOwner(storage);
    const config = await settings.getSettings();
    const registered = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
    if (!registered || registered.userId !== owner.ownerId || registered.deviceId !== config.remoteAccessDeviceId)
      throw Error('Original registered Computer Use owner required');
    const employee = await container.resolve<EmployeeManagementService>('EmployeeManagementService')
      .getInstalledEmployeeScope(registered.deviceId);
    if (!employee) throw Error('Persistent installed employee assignment unavailable');
    return { profileRoot: profile, deviceId: registered.deviceId, employeeId: employee.employeeId,
      ownerId: owner.ownerId, email: owner.email, sessionId: owner.sessionId };
  });
  app.once('before-quit', releaseHistoryOwner);


  const accountControl = createComputerAccountControl({ storage, settings, remote, status: () => status(),
    permissions: () => setup.permissions() });
  const { account, publicRequest, disable } = accountControl;

  const reset = require('../shared/retired-computer-reset.cjs');
  const environment = development ? 'dev' : scope?.environment ?? 'production';
  let checkingRetirement = false;
  let retryRetirementAfter = 0;
  async function retirement() {
    const registered = await storage.get<{userId: string; deviceId: string}>('computer-use', 'registration-owner');
    if (!registered || (await settings.getSettings()).remoteAccessDeviceId !== registered.deviceId) return;
    const result = await publicRequest('/team/retirement', {deviceId: registered.deviceId}, 'GET', registered.userId) as {deviceId?: unknown; teamId?: unknown} | null;
    if (result?.deviceId === registered.deviceId && typeof result.teamId === 'string' && result.teamId)
      return { ...registered, teamId: result.teamId };
  }
  async function checkRetiredComputer() {
    if (checkingRetirement || Date.now() < retryRetirementAfter) return;
    checkingRetirement = true;
    let confirmed = false;
    retryRetirementAfter = Date.now() + 300000;
    try {
      const retired = await retirement();
      if (!retired) return;
      const [drive] = reset.resetRoots(profile, environment);
      const choice = await dialog.showMessageBox({
        type: 'warning', buttons: ['Keep local data', 'Erase this installation'], defaultId: 0, cancelId: 0,
        message: 'This computer’s team was deleted.',
        detail: 'Erase the local Computer Use profile, including device keys, sessions and local history, and every file in ' + drive +
          '? Linked folders outside the Drive are preserved. The application will restart signed out.',
      });
      if (choice.response !== 1) { retryRetirementAfter = Date.now() + 86400000; return; }
      confirmed = true;
      const current = await retirement();
      if (!current || current.teamId !== retired.teamId || current.userId !== retired.userId || current.deviceId !== retired.deviceId)
        throw Error('The enrollment changed. Local data was preserved.');
      const protectedPaths = [process.cwd(), process.execPath, __dirname, ...(development?.sourceRoot ? [development.sourceRoot] : [])];
      const expected = reset.inspect(profile, environment, current.userId, protectedPaths);
      await disable();
      reset.prepare(root, profile, environment, current.userId, protectedPaths, expected, getPublicApiBaseUrl(), current.deviceId);
      try { await local('POST', '/oauth/logout'); }
      finally { app.relaunch(); app.quit(); }
    } catch (failure) {
      // An unavailable registry or signed-out session provides no evidence of deletion.
      if (confirmed) await dialog.showMessageBox({ type: 'error', message: 'Could not complete the local reset',
        detail: failure instanceof Error ? failure.message : 'Retry when the computer is online.' });
    } finally { checkingRetirement = false; }
  }
  const retirementTimer = setInterval(() => void checkRetiredComputer(), 300000);
  retirementTimer.unref();
  app.once('before-quit', () => clearInterval(retirementTimer));
  void checkRetiredComputer();

  async function readRepairActivity() {
    try {
      const providers = new Set(getActiveProviderInvocations(true, 'runtime')
        .filter(value => (value.status !== 'ended' && value.status !== 'stopped') || value.hasPendingApproval === true ||
          getActiveToolCount(value.sessionId ?? '') > 0).map(value => value.streamId));
      for (const value of getResidentProviderInvocations('runtime')) providers.add(value.streamId);
      const pipeline = await readDevicePipelineRepairActivity();
      return { available: pipeline.available, pipeline, activeProviderInvocations: providers.size,
        activeFolderSyncTransfers: activeFolderSyncTransfers(profile),
        activeWebRtcSessions: container.resolve(RemoteDesktopWebRtcService).listActiveSessions()
          .filter(value => value.hasAnswer !== false).length,
        inputOwnershipObservation: 'existing-webrtc-session-owners' as const };
    } catch { return { available: false, reason: 'native-activity-unavailable' }; }
  }

  async function status(includeRepairActivity = false) {
    const config = await settings.getSettings();
    const access = await remote.getUserRemoteAccessInfo({ repairManagedTunnel: false });
    let email: string | null = null, userId: string | null = null, accountOrigin: string | null = null;
    try { const current = await account(); email = current.email; userId = current.userId; accountOrigin = current.origin; } catch { /* Signed out is a real status. */ }
    const employee = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee();
    const storedTeam = userId ? await storage.get<{ teamId?: string; accountUserId?: string }>('computer-use', 'team') : undefined;
    const teamOwner = storedTeam?.accountUserId ?? (storedTeam && (await storage.get<{ userId: string }>('computer-use', 'registration-owner'))?.userId);
    const teamId = teamOwner && teamOwner === userId ? storedTeam?.teamId : undefined;
    const requireTwoFactor = await settings.isAnywhereAccessTwoFactorRequired();
    const setupRepair = await (async () => {
      if (!userId || !accountOrigin) return { preservationAvailable: false, reason: 'model-owner-unavailable' };
      const model = await storage.modelConnections<{ preferred_connection_id: string | null }>('read', { ownerId: userId });
      const server = readAccountServerSelection();
      const modelIdentity = (value: { chatProvider?: string; chatModel?: string; chatEndpointId?: string | null; useModelProxy?: boolean } | undefined, connectionId: string | null) => ({
        provider: value?.chatProvider ?? null, model: value?.chatModel ?? null,
        connectionId, endpointId: value?.chatEndpointId ?? null, useModelProxy: value?.useModelProxy ?? null,
      });
      return { preservationAvailable: true, configuration: {
        accountUserId: userId, accountEmail: email,
        accountServer: { selectedOrigin: server.origin, revision: server.revision, effectiveOrigin: accountOrigin },
        deviceId: config.remoteAccessDeviceId || null, employeeId: employee.id, name: employee.name, teamId: teamId ?? null,
        anywhereAccessEnabled: config.enableAnywhereAccess === true, requireTwoFactor,
        systemModel: modelIdentity(config.providerSettings, model.preferred_connection_id ?? null),
        employeeModel: modelIdentity(employee.providerSettings, employee.providerSettings?.chatEndpointId ?? null),
      } };
    })().catch(() => ({ preservationAvailable: false, reason: 'configuration-unavailable' }));

    return {
      product: 'Aglit Computer Use', setupVersion: 2, setupRepairVersion: 1, setupRepairRuntimeId,
      setupRepair: { ...setupRepair, ...(includeRepairActivity ? { activity: await readRepairActivity() } : {}) }, permissionStepsVersion: 1, teamRegistrationVersion: 1, version: app.getVersion(), running: true, pid: process.pid,
      applicationSource: getDesktopBuildInfo()?.gitCommit || null,
      mode: headed ? 'headed' : 'headless', windowVisible: setup.windowVisible(),
      email, name: employee.name, deviceId: config.remoteAccessDeviceId || null,
      teamId,
      sharing: 'owner-account',
      ssh: await sshTunnels(storage).status().catch(() => ({ enabled: false, available: false })),
      enabled: config.enableAnywhereAccess === true,
      requireTwoFactor,
      connected: config.enableAnywhereAccess === true && access.enabled && Boolean(access.tunnelUrl),
      nativeComputerUseHelperAvailable, permissions: await setup.permissions(), provider: config.providerSettings?.chatProvider || null,
      consoleUrl: getAppBaseUrl() + '/',
      // This is intentionally not a security guarantee based on health/status.
      security: { transport: 'existing-device-bound-remote-access', endToEndAcceptance: 'requires-viewer-verification' },
    };
  }

  app.once('before-quit', () => { void sshTunnels(storage).stop(); });

  registerUserModelConnectionPreparation(async () => {
    await prepareComputerUseModelConnections(storage);
    await restoreComputerUseCopilotAccounts(storage);
    const owner = await currentModelOwner(storage);
    const saved = await storage.modelConnections<{ preferred_connection_id: string | null }>('read', { ownerId: owner.ownerId });
    const selected = saved.preferred_connection_id;
    if (selected?.startsWith('local:copilot:'))
      await restoreComputerUseCopilot(storage);
  });
  const modelService = async () => { await prepareComputerUseModelConnections(storage); await restoreComputerUseCopilotAccounts(storage); return userModelConnections(storage); };
  const setupModel = async (connectionId: string, provider?: string, modelId?: string) => {
    await account();
    const service = await modelService();
    const result = await require('./computer-use-model-setup.cjs').setupComputerUseModel(service, settings, connectionId, provider, modelId);
    await prepareUserModelConnectionBroker(storage);
    const employee = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee();
    const { saveAgentModelSelection } = await import('../api/src/services/provider/agent-model-settings');
    await saveAgentModelSelection(storage, employee.id, { provider: result.provider, model: result.model, connectionId },
      () => service.assertCurrentOwner(), true);
    return result;
  };
  // Restore only the registered owner's saved connection routing; no automatic
  // endpoint enrollment, serving opt-in or preference change occurs at startup.
  void (async () => {
    const owner = await currentModelOwner(storage);
    const saved = await storage.modelConnections<{ endpoints: unknown[]; preferred_connection_id: string | null; serving_enabled: boolean }>('read', { ownerId: owner.ownerId });
    if (saved.endpoints.length || saved.preferred_connection_id || saved.serving_enabled) { await prepareComputerUseModelConnections(storage); await prepareUserModelConnectionBroker(storage); }
  })().catch(() => { /* Signed-out or unavailable owner remains unconfigured. */ });
  const updateChatRecovery = createComputerUseUpdateChatRecovery(storage);
  updateChatRecovery.start(interruptedChats);
  app.on('before-quit', updateChatRecovery.beforeQuit);
  app.once('will-quit', updateChatRecovery.stop);
  // Any request to quit is deliberate and is never undone; see recordRuntimeLiveness.
  recordRuntimeLiveness(root, process.pid, 'running');
  app.on('before-quit', () => recordRuntimeLiveness(root, process.pid, 'quit'));
  // A deliberate stop that ends with app.exit()/process.exit() raises no
  // before-quit (the Emergency Kill Switch). Such a path emits this event first.
  app.on('aglit-deliberate-exit' as any, () => recordRuntimeLiveness(root, process.pid, 'quit'));
  let applicationRestartPending = false;
  const activation = require('./computer-use-application.cjs');
  const cancelApplicationRestart = () => {
    if (!applicationRestartPending) return;
    activation.cancelApplicationActivation(profile);
    applicationRestartPending = false;
  };
  const updateControl = createComputerUseUpdateControl({
    root, profile, installation, pid: process.pid, status,
    drain: getRuntimeDrainStatus,
    preparePipelinePromotion: prepareDevicePipelineNativeRetirement,
    forceInstalledRestart: () => app.isPackaged && process.platform === 'win32' &&
      installation.environment === 'staging' && !applicationRestartPending,
    checkpointChats: updateChatRecovery.checkpoint,
    stopProviders: checkpoint => container.resolve(ProviderProcessManagerService).stopForDesktopUpdate(checkpoint),
    retirementFailed: () => {
      if (!applicationRestartPending) return;
      try {
        activation.recordApplicationDeferral(profile, 'failed', {
          message: 'Provider process exit was not confirmed; application activation cancelled',
        });
      } finally { cancelApplicationRestart(); }
    },
    quit: () => {
      // Schedule a relaunch only after provider retirement has succeeded.
      if (applicationRestartPending) {
        app.relaunch({ args: ['--computer-use'] });
        applicationRestartPending = false;
      }
      app.emit('before-quit-for-update');
      // Cleanup can be blocked on an active tool. Bound the exit transition.
      setTimeout(() => app.exit(0), 5000);
      app.quit();
    },
  });
  const nativeRoot = path.join(process.resourcesPath, 'app.asar.unpacked');
  const applicationControl = require('./computer-use-application.cjs').createApplicationControl({
    profile, nativeRoot, publicKey: runtimeReleasePublicKey,
    baseline: development ? {} : JSON.parse(fs.readFileSync(path.join(nativeRoot, 'dist-electron/desktop-app/build-info.json'), 'utf8')),
    drain: getRuntimeDrainStatus,
    relaunch: () => { setTimeout(() => {
      // Use the same pipeline hold, durable chat checkpoint and bounded provider
      // retirement as a CLI update. Active chats and viewers never veto relaunch.
      applicationRestartPending = true;
      void updateControl('update-prepare').then(result => {
        const quitting = 'quitting' in result && result.quitting;
        activation.recordApplicationDeferral(profile, quitting ? 'restarting' : 'deferred', result);
        if (!quitting) cancelApplicationRestart();
      }).catch(error => {
        console.warn('[ComputerUseUpdate] Application restart preparation failed', error);
        try {
          activation.recordApplicationDeferral(profile, 'failed', { message: String(error?.message || error) });
        } finally { cancelApplicationRestart(); }
      }).catch(error => console.warn('[ComputerUseUpdate] Application activation rollback failed', error));
    }, 500); },
  });
  let trayTeam: { scope: string; name?: string; expiresAt: number } | undefined;
  // The CLI updater stages a runtime it could not restart into yet (packages/cli/src/updates.cjs).
  const stagedUpdateVersion = () => {
    try {
      const pending = JSON.parse(fs.readFileSync(path.join(root, 'pending-update.json'), 'utf8'));
      return pending?.kind === 'aglit-cli-pending-update-v1' && pending.activation === 'next-launch' &&
        typeof pending.runtimeVersion === 'string' && pending.runtimeVersion !== installation.version ? pending.runtimeVersion.slice(0, 40) : undefined;
    } catch { return undefined; }
  };
  readComputerUseTrayState = async () => ({ ...await readTrayAccountState(), stagedUpdateVersion: stagedUpdateVersion() });
  const readTrayAccountState = async (): Promise<ComputerUseTrayState> => {
    const config = await settings.getSettings();
    const current = await account().catch(() => undefined);
    const anywhereAccessEnabled = config.enableAnywhereAccess === true;
    if (!current) {
      trayTeam = undefined;
      return { anywhereAccessEnabled, webAvailable: false };
    }
    const owner = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
    const selection = await storage.get<{ teamId?: string; accountUserId?: string }>('computer-use', 'team');
    const ownsDevice = owner?.userId === current.userId;
    const deviceId = ownsDevice ? owner.deviceId : undefined;
    const teamId = (selection?.accountUserId ?? owner?.userId) === current.userId ? selection?.teamId : undefined;
    const scope = JSON.stringify([current.origin, current.userId, deviceId, teamId]);
    if ((teamId || deviceId) && (trayTeam?.scope !== scope || trayTeam.expiresAt <= Date.now())) {
      const client = createTeamAccessClient(body => publicRequest('/team/access', body ?? {}, body ? 'POST' : 'GET', current.userId));
      const result = await client.list().catch(() => undefined);
      const assignments = result?.teams.filter(team => deviceId && team.agents.some(agent => agent.deviceId === deviceId));
      const team = (assignments?.length === 1 ? assignments[0] : undefined) ?? result?.teams.find(team => team.teamId === teamId);
      const latest = await account().catch(() => undefined);
      if (latest?.userId !== current.userId || latest.origin !== current.origin) {
        trayTeam = undefined;
        return { anywhereAccessEnabled, webAvailable: false };
      }
      trayTeam = { scope, name: team?.teamName ?? (!result && trayTeam?.scope === scope ? trayTeam.name : undefined), expiresAt: Date.now() + 60_000 };
    }
    return { email: current.email, teamName: trayTeam?.scope === scope ? trayTeam.name : undefined,
      anywhereAccessEnabled, webAvailable: anywhereAccessEnabled && Boolean(deviceId && deviceId === config.remoteAccessDeviceId) };
  };

  registerComputerUseNativeControl(async (input, permissionSignal) => {
    if (COMPUTER_ACCOUNT_ACTIONS.includes(input.action)) return accountControl.run(input);
    switch (input.action) {
      case 'application-status':
      case 'application-accept':
      case 'application-prepare':
      case 'application-activate': return applicationControl(input);
      case 'update-status':
      case 'update-prepare':
      case 'update-accept': return updateControl(input.action);
      case 'ssh-discover': return sshTunnels(storage).discovery();
      case 'devices-discover':
      case 'devices-attached':
      case 'devices-interfaces':
      case 'devices-attach':
      case 'devices-detach':
      case 'devices-register': {
        await account();
        const installed = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee();
        if (!installed) throw Error('Original installed employee is unavailable');
        const { deviceRequest } = require('../../cli/src/devices.cjs');
        const { employeeDeviceSettings } = await import('../api/src/services/devices/employee-device-settings');
        return employeeDeviceSettings(deviceRequest(input), { id: randomUUID(), employeeId: installed.id });
      }
      case 'devices-verify': {
        await account();
        if (!/^[A-Za-z0-9._:-]{1,128}$/.test(input.device_id ?? '')) throw Error('Provide the exact device ID from devices list');
        if (Boolean(input.challenge_id) !== Boolean(input.code)) throw Error('Provide the challenge and code together');
        const { readEnrolledAccountDevices } = await import('../api/src/services/remote/personal-device-enrollment');
        const { privateAccountDeviceChannel } = await import('../api/src/services/remote/private-account-device-channel');
        const { verifyPrivateDevice, RemoteModelAuthenticationRequired } = await import('../api/src/services/provider/remote-model-connection-client');
        const device = (await readEnrolledAccountDevices(storage)).find(value => value.deviceId === input.device_id);
        if (!device || typeof device.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(device.publicKeyFingerprint))
          throw Error('The computer is not an enrolled account device');
        const channel = privateAccountDeviceChannel(storage, { device_id: device.deviceId, identity_fingerprint: device.publicKeyFingerprint });
        try {
          return await verifyPrivateDevice(channel, input.challenge_id ? { challenge_id: input.challenge_id, code: input.code } : undefined);
        } catch (error) {
          if (error instanceof RemoteModelAuthenticationRequired)
            return { verified: false, verification_required: true, challenge_id: error.challengeId ?? null, console_url: error.consoleUrl ?? null };
          throw error;
        }
      }
      case 'devices-list': {
        await account();
        const installed = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee();
        const { privateEmployeeRoster } = await import('../api/src/services/devices/private-employee-tools');
        const { employees, unavailable } = await privateEmployeeRoster(storage, { id: 'cli-devices-list', employeeId: installed.id });
        return {
          devices: employees.map(({ deviceId, employeeId, name }) => ({ device_id: deviceId, employee_id: employeeId, employee_name: name })),
          unavailable_devices: unavailable,
        };
      }
      case 'ssh-status': return sshTunnels(storage).status();
      case 'ssh-configure': throw Error('SSH follows Anywhere Access. Change Anywhere Access instead of configuring SSH separately.');
      case 'ssh-connect': return sshTunnels(storage).connect(input as Parameters<ReturnType<typeof sshTunnels>['connect']>[0]);
      case 'ssh-exchange': return sshTunnels(storage).exchangeOutgoing({ tunnel_id: input.tunnel_id, sequence: Number(input.sequence), data: input.data, eof: input.eof === 'true' });
      case 'ssh-close': await sshTunnels(storage).closeOutgoing(input.tunnel_id); return { closed: true };
      case 'open-web':
      case 'open-console': {
        const { openComputerUseWeb, openComputerUseWebInChrome, computerUseAutomationBrowserConnected, resolveComputerUseWebOrigin, transferComputerUseWebSession } = await import('./computer-use-web');
        // Agents drive the connected automation Chrome profile, which is often not the
        // system default browser. Dev always signs that profile in. Staging does when
        // it is connected, and any environment does when the caller asks for it, so an
        // agent's own tabs share the sign-in. Decide before a handoff is issued.
        const automationBrowser = input.environment === 'dev' ? true
          : input.browser === 'default' ? false
          : input.browser === 'automation' || input.environment === 'staging'
            ? await computerUseAutomationBrowserConnected(profile) : false;
        if (input.browser === 'automation' && !automationBrowser)
          throw Error('The automation Chrome profile is not connected. Run aglit browser setup, then aglit console again.');
        const consoleLabel = 'Aglit ' + (input.environment === 'dev' ? 'Dev ' : input.environment === 'staging' ? 'Staging ' : '') + 'Console';
        return openComputerUseWeb({ profile, browser: automationBrowser ? 'automation' : 'default', origin: () => resolveComputerUseWebOrigin(input.environment, getPublicApiBaseUrl(), getAppBaseUrl(), selectedAccountServerOrigin(), Boolean(development)), account,
          device: async () => {
            const config = await settings.getSettings();
            const owner = await storage.get<{ userId: string; deviceId: string }>('computer-use', 'registration-owner');
            return { deviceId: config.remoteAccessDeviceId || '', ownerId: owner?.userId || '',
              enabled: config.enableAnywhereAccess === true && owner?.deviceId === config.remoteAccessDeviceId };
          },
          sessionTransfer: async () => {
            await account();
            const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
            const current = data && OAuthStorageHelper.getExplicitCurrentSession(data);
            if (!current) throw Error('Sign in to Aglit before opening the web');
            const result = await transferComputerUseWebSession(current, publicRequest);
            const owner = await account();
            if (owner.userId !== current.user.id || owner.email !== current.user.email)
              throw Error('Account changed during browser authorization');
            return result;
          },
          sessions: container.resolve(RemoteSessionService), open: url => automationBrowser
            ? openComputerUseWebInChrome(profile, url, consoleLabel) : shell.openExternal(url),
        }, { employeeId: input.employee_id, deviceId: input.device_id });
      }
      case 'status': return status(input.repair_activity === 'true');
      // Same pending codes Settings > Anywhere Access shows, for this computer's own terminal.
      case 'remote-codes': {
        const summary = await container.resolve(RemoteSessionService).getSummary({ includeCodes: true });
        const now = Date.now();
        return { twoFactorRequired: await container.resolve(SystemSettingsService).isAnywhereAccessTwoFactorRequired(),
          codes: summary.challenges.filter(challenge => challenge.status === 'pending' && typeof challenge.code === 'string' &&
            /^[0-9]{4,12}$/.test(challenge.code) && Date.parse(challenge.expiresAt) > now)
            .map(({ challengeId, code, deviceLabel, userEmail, userAgentSummary, expiresAt }) =>
              ({ challengeId, code, deviceLabel, userEmail, userAgentSummary: userAgentSummary ?? null, expiresAt })) };
      }
      case 'window': {
        const previous = headed;
        headed = input.mode === 'headed';
        try {
          await setup.setWindowMode(headed ? 'headed' : 'headless');
          return { mode: headed ? 'headed' : 'headless', windowVisible: setup.windowVisible() };
        } catch (error) { headed = previous; throw error; }
      }
      case 'projects-mount-source': {
        await account();
        const { folderSync } = await import('../api/src/services/devices/folder-sync-service');
        const { record } = await folderSync(storage).account.admission(input.project_id);
        if (record.folder.role !== 'follow' || !record.folder.source) throw Error('Project already lives on this computer');
        return { device_id: record.folder.source.device_id };
      }
      case 'projects-list':
      case 'projects-register':
      case 'projects-rename':
      case 'projects-remove': {
        await account();
        const installed = await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee();
        if (!installed) throw Error('Original installed employee is unavailable');
        const { projectPreferences } = await import('../api/src/services/provider/project-preferences');
        return projectPreferences(storage,{action:input.action === 'projects-register' ? 'initialize_project' : input.action === 'projects-rename' ? 'rename_project' : input.action === 'projects-remove' ? 'remove_project' : 'get_team_projects',
          employee_id:installed.id,...(input.teamId?{team_id:input.teamId}:{}),...(input.path?{path:input.path}:{}),...(input.name?{name:input.name}:{})});
      }
      case 'pipelines-list':
      case 'pipelines-init': {
        await account();
        const { getDevicePipelineRuntime } = await import('../api/src/services/core/device-pipeline-runtime');
        const service = getDevicePipelineRuntime();
        return input.action === 'pipelines-list' ? service.listPipelines() : service.registerRepository({repositoryUrl:input.repository_url,branch:input.branch});
      }
      case 'capture-display': {
        if (process.platform !== 'darwin') throw Error('Native display capture requires macOS');
        await account();
        const permissions = await getComputerUsePermissionStatus();
        const capturePermission = permissions.screenRecording;
        if (capturePermission !== 'granted')
          throw Error('Grant Screen Recording to the active screen capture service in System Settings');
        const { WindowRecordingService } = await import('../api/src/services/core/window/window-recording-service');
        const frame = await container.resolve(WindowRecordingService)
          .captureDisplayScreenshotBuffer(1, {
            format: 'jpeg', quality: 85, width: 1280, height: 720, nativeOwnerOnly: true,
          });
        if (!frame.length || frame.length > 1024 * 1024) throw Error('Invalid desktop capture size');
        return { jpeg: frame.toString('base64') };
      }
      case 'permissions': {
        if (input.permission === 'chrome-profile-access') {
          const browser = await getComputerUseBrowserStatus();
          if (process.platform !== 'darwin' || browser.permissionRequired !== 'chrome-profile-access')
            return { browser, openedSettings: false };
          permissionSignal?.throwIfAborted();
          await shell.openExternal(chromeProfileAccessSettingsUrl);
          return { browser, openedSettings: true };
        }
        if (input.permission !== undefined && !['screen-recording', 'accessibility'].includes(input.permission))
          throw Error('Unknown permission setup step');
        return setup.requestPermissions({ permission: input.permission as 'screen-recording' | 'accessibility' | undefined, signal: permissionSignal });
      }
      case 'browser-setup': {
        return setupComputerUseBrowser();
      }
      case 'browser-status': {
        return getComputerUseBrowserStatus();
      }
      case 'models-login': return loginComputerUseCopilot(storage,input.reauth==='true');
      case 'models-login-status': return computerUseCopilotLoginState(storage,input.attempt_id);
      case 'models-setup': return setupModel(input.connection_id, input.provider, input.model_id);
      case 'models-import': return importComputerUseCodexAccount(storage,input.home,input.name);
      case 'models-proxying': { const service=await modelService(),view=await service.snapshot();return service.setProxying(input.enabled==='true',view.revision); }
      case 'models-list': return (await modelService()).snapshot(undefined, undefined, { localOnly: input.local_only === 'true' });
      case 'models-test': {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(input.model_id ?? '') ||
            input.connection_id && !/^[A-Za-z0-9._:-]{1,200}$/.test(input.connection_id)) throw Error('Model and optional connection required');
        if(input.connection_id?.startsWith('local:copilot:'))await restoreComputerUseCopilot(storage);
        const service = await modelService();
        if (input.harness !== undefined) {
          if (input.harness !== 'true') throw Error('Invalid harness test option');
          const snapshot = await service.snapshot(input.model_id);
          if (snapshot.selection.status !== 'selected' || input.connection_id && snapshot.selection.connection_id !== input.connection_id)
            throw Error('Select this model connection before testing the Codex harness');
          await prepareUserModelConnectionBroker(storage);
          const { testComputerUseModelHarness } = await import('./computer-use-model-test');
          return testComputerUseModelHarness({ model: input.model_id, profileRoot: storage.userDataPath,
            assertOwner: () => service.assertCurrentOwner() });
        }
        const result = await service.dispatch({ model: input.model_id, ...(input.connection_id ? { connection_id: input.connection_id } : {}),
          store: false, stream: true, instructions: 'Copy the input verbatim. Output only the input string, without quotes, formatting, or commentary.',
          input: 'AGLIT_MODEL_OK' }, AbortSignal.timeout(90000));
        try {
          let output = '', size = 0;
          const decoder = new TextDecoder();
          if (!result.response.body) throw Error('Model response unavailable');
          for await (const bytes of result.response.body as any) {
            size += bytes.byteLength; if (size > 1048576) throw Error('Model test response limit exceeded');
            output += decoder.decode(bytes, { stream: true });
          }
          output += decoder.decode();
          const events = output.split('\n').filter(line => line.startsWith('data:')).flatMap(line => {
            try { return [JSON.parse(line.slice(5))]; } catch { return []; }
          }).filter(event => event && typeof event === 'object');
          const completion = events.find(event => event.type === 'response.completed');
          const completed = Boolean(completion);
          const deltas = events.filter(event => event.type === 'response.output_text.delta').map(event => event.delta).join('');
          const done = events.filter(event => event.type === 'response.output_text.done').map(event => event.text).join('');
          const messages = completion?.response?.output;
          const finalText = Array.isArray(messages) ? messages.flatMap(message =>
            message?.type === 'message' && Array.isArray(message.content) ? message.content : []
          ).filter(part => part?.type === 'output_text').map(part => part.text).join('') : '';
          const reply = deltas || done || finalText;
          if (!result.response.ok || !completed || reply.trim() !== 'AGLIT_MODEL_OK') {
            let error = events.find(event => event.type === 'error' || event.type === 'response.failed');
            let format = events.length ? 'stream' : 'unknown';
            if (!events.length) {
              try { error = JSON.parse(output)?.error; format = 'json'; } catch { /* Body is opaque. */ }
            }
            const kind = error?.response?.error?.type ?? error?.error?.type ?? error?.type;
            const known = ['UnsupportedParamsError', 'BadRequestError', 'AuthenticationError', 'PermissionDeniedError',
              'NotFoundError', 'RateLimitError', 'APIConnectionError', 'Timeout', 'InternalServerError'];
            throw Error(`Model test failed (HTTP ${result.response.status}, format=${format}, completed=${completed}, replyLength=${reply.length}, error=${known.includes(kind) ? kind : 'unclassified'})`);
          }
          return { model: input.model_id, connection_id: input.connection_id || null, provider_status: result.response.status, reply_verified: true, completed };
        } finally { await result.release(); }
      }
      case 'models-grant':
      case 'models-revoke': {
        const {changeProviderGrant} = await import('../api/src/services/provider/provider-account-grants');
        return changeProviderGrant(storage, await modelService(), input.connection_id, input.device_id, input.identity_fingerprint, input.action === 'models-revoke');
      }
      case 'models-register': {
        const service = await modelService(), view = await service.snapshot();
        const request = { device_id: input.device_id, name: input.name, identity_fingerprint: input.identity_fingerprint, ...(input.challenge_id ? { challenge_id: input.challenge_id, code: input.code } : {}), expected_revision: view.revision };
        validateModelOperation('registerModelEndpoint', request);
        if (input.device_id === (await settings.getSettings()).remoteAccessDeviceId) throw Error('This computer’s connected provider accounts are available automatically. Run aglit models setup to choose one.');
        try { const result = await service.register(request); await prepareUserModelConnectionBroker(storage); return result; }
        catch (error) { if ((error as any)?.code === 'MODEL_AUTHENTICATION_REQUIRED') return { authentication_required: true, challenge_id: (error as any).challengeId, console_url: (error as any).consoleUrl }; throw error; }
      }
      case 'models-prefer': {
        if(input.connection_id?.startsWith('local:copilot:'))await restoreComputerUseCopilot(storage);
        const service = await modelService(), view = await service.snapshot(undefined,
          input.connection_id ? { connectionId: input.connection_id } : undefined);
        const request = { connection_id: input.connection_id || null, expected_revision: view.revision };
        validateModelOperation('setModelConnectionPreference', request); const result = await service.prefer(request.connection_id, request.expected_revision); await prepareUserModelConnectionBroker(storage); return result;
      }
      case 'models-remove': {
        if (!/^(?:remote:[A-Za-z0-9._:-]{1,180})$/.test(input.connection_id ?? '')) throw Error('Remote model connection required');
        const service = await modelService(), view = await service.snapshot(); return service.remove(input.connection_id, view.revision);
      }
      case 'models-publish': {
        if (!['true','false'].includes(input.published)) throw Error('Choose whether this model is published');
        const config = await settings.getSettings();
        if (input.published === 'true' && (!config.enableAnywhereAccess || !config.remoteAccessDeviceId)) throw Error('Enable Anywhere Access before sharing this model');
        const identity = input.published === 'true' ? await readRemoteDeviceIdentity(storage.userDataPath) : null;
        const service = await modelService(), view = await service.snapshot();
        const request = {connection_id:input.connection_id,model_id:input.model_id,published:input.published==='true',expected_revision:view.revision};
        validateModelOperation('setModelEndpointPublication',request);
        const result = await service.publish(request);
        return identity ? {...result,endpoint:{device_id:config.remoteAccessDeviceId,name:(await container.resolve<EmployeeManagementService>('EmployeeManagementService').getInstalledEmployee()).name,identity_fingerprint:identity.fingerprint,model_id:input.model_id}} : result;
      }
      case 'models-unpublish-all': {
        const service = await modelService(), view = await service.snapshot();return service.unpublishAll(view.revision);
      }
      case 'providers': {
        await account();
        return { preferred: (await settings.getSettings()).providerSettings?.chatProvider || null, providers: await detectComputerUseProviders() };
      }
      case 'configure': {
        await account();
        if (input.model_connection_id) {
          await setupModel(input.model_connection_id, input.provider, input.model_id);
        }
        if (!input.model_connection_id && input.provider && !(await detectComputerUseProviders()).some(provider => provider.provider === input.provider && provider.authenticated))
          throw new Error('Selected provider has no usable local login. Sign in with that provider and rerun aglit init.');
        if (input.teamId) await publicRequest('/companies/teams/:teamId/access', { teamId: input.teamId });
        const employees = container.resolve<EmployeeManagementService>('EmployeeManagementService');
        const employee = await employees.getInstalledEmployee();
        await employees.updateAgent(employee.id, { name: input.name.trim() });
        if (input.provider && !input.model_connection_id) await settings.updateSettings({ providerSettings: { chatProvider: input.provider as 'codex' | 'claude', chatModel: PROVIDER_DEFAULT_MODEL_SELECTION, useModelProxy: false } });
        // Selection is invitation context only. It cannot enroll a host in a team
        // or grant team members access to an independently owned computer.
        if (input.teamId) await storage.put('computer-use', 'team', { teamId: input.teamId });
        if (!development) setComputerUseStartup(true);
        return status();
      }
      case 'pipelines': {
        const current = await account();
        const catalog = await publicRequest('/users/me/remote-pipeline-devices', {}) as { authenticatedEmail?: string; transport?: string; devices?: unknown[] };
        if (catalog.authenticatedEmail?.toLowerCase() !== current.email.toLowerCase() || catalog.transport !== 'device-encrypted' || !Array.isArray(catalog.devices))
          throw new Error('The authenticated pipeline catalog could not be confirmed');
        return catalog;
      }
      case 'open-pipelines': {
        await account();
        await shell.openExternal(process.env.AGLIT_PIPELINES_APP_URL || `https://pipelines.${getRemoteInfraConfig().domainRoot}/`);
        return { opened: true, url: process.env.AGLIT_PIPELINES_APP_URL || `https://pipelines.${getRemoteInfraConfig().domainRoot}/` };
      }
      case 'uninstall': {
        const config = await settings.getSettings();
        if (config.enableAnywhereAccess)
          throw new Error('Disable Anywhere Access before uninstalling.');
        // Require the cloud revocation receipt before destroying credentials. On
        // network failure leave the installation available for a safe retry.
        await disable();
        if ((await settings.getSettings()).enableAnywhereAccess) throw new Error('Remote access is still enabled');
        if (config.remoteAccessDeviceId && await storage.get('computer-use', 'registration-owner'))
          await publicRequest('/users/me/devices/:deviceId', { deviceId: config.remoteAccessDeviceId }, 'DELETE');
        if (!development) setComputerUseStartup(false);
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
