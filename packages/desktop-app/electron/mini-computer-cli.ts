import {app} from 'electron';
import {miniComputerCliRuntime} from './mini-computer-environment';
import {COMPUTER_ACCOUNT_ACTIONS,registerMiniComputerNativeControl} from '../api/src/services/sdk/computer-use-control';
import {createComputerAccountControl} from './computer-account-control';
import {getRuntimeDrainStatus} from '../api/src/services/deploy/deployment-continuity';
import {prepareDevicePipelineNativeRetirement} from '../api/src/services/core/device-pipeline-runtime';
import {createComputerUseUpdateControl} from './computer-use-update';
import {createComputerUseUpdateChatRecovery, type readInterruptedComputerUseInvocations} from './computer-use-update-chats';
import {ProviderProcessManagerService} from '../api/src/services/provider/provider-process-manager-service';
import {configureBundledComputerUseHelper} from './computer-use-bundled-helper';
import {container} from 'tsyringe';
import {FileStorageManager} from '../api/src/services/core/file-storage-manager';
import {SystemSettingsService} from '../api/src/services/system-settings-service';
import {RemoteAccessService} from '../api/src/services/remote/remote-access-service';
import {getDesktopBuildInfo} from '../api/src/build-info';
import {getLocalSdkAuthorizationHeaders} from '../api/src/services/sdk/local-sdk-authorization';
import {getComputerUseBrowserStatus,setupComputerUseBrowser} from './computer-use-browser-setup';
import {createMiniComputerAccessGrantVerifier} from './mini-computer-host-access';
import {getComputerUsePermissionStatus} from './computer-use-permissions';

// A supervised mini computer runs two roots from the installed executable: this
// generation and the supervisor that would start it again. Tell the supervisor
// this exit is the CLI update restart so it retires with the generation;
// otherwise the updater waits for an executable that never goes idle.
async function announceUpdateRetirement():Promise<void> {
  if (process.env.AGLIT_SUPERVISED_GENERATION !== '1') return;
  const host = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
  const port = Number(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT);
  const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID || '';
  if (!['127.0.0.1','localhost'].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !generationId)
    throw Error('Original local supervisor unavailable');
  const response = await fetch(`http://${host}:${port}/__aglit/deploy/update-retirement`, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{...getLocalSdkAuthorizationHeaders(),'Content-Type':'application/json'},
    body:JSON.stringify({generationId,generationPid:process.pid}),
  });
  await response.body?.cancel();
  if (response.status !== 202) throw Error('Supervisor answered ' + response.status);
}

export function initializeMiniComputerCli(
  interruptedChats: Awaited<ReturnType<typeof readInterruptedComputerUseInvocations>>,
  readTransportStatus: () => Promise<unknown>
): void {
  const runtime = miniComputerCliRuntime;
  if (!runtime) return;
  configureBundledComputerUseHelper(process.resourcesPath);
  const storage=container.resolve<FileStorageManager>('FileStorageManager');
  const settings=container.resolve(SystemSettingsService);
  const remote=container.resolve<RemoteAccessService>('RemoteAccessService');
  const status = async()=>{
    // Use the same origin-bound sign-in and opaque session marker as physical
    // Desktop. A same-account refresh can then finish without signing out.
    const [config, current] = await Promise.all([settings.getSettings(), account.account().catch(() => null)]);
    const { email = null, userId = null, session: accountSession = null } = current ?? {};
    const storedTeam = userId ? await storage.get<{teamId?: string; accountUserId?: string}>('computer-use', 'team') : undefined;
    const teamOwner = storedTeam?.accountUserId ?? (storedTeam &&
      (await storage.get<{userId: string}>('computer-use', 'registration-owner'))?.userId);
    const access=email&&config.enableAnywhereAccess===true
      ?await remote.getUserRemoteAccessInfo():null;
    return {
    product:'Aglit Mini Computer', running:true, pid:process.pid, version:app.getVersion(),
    bootstrapVersion:1,sourceCommit:getDesktopBuildInfo()?.gitCommit||null,fingerprint:getDesktopBuildInfo()?.fingerprint||null,
    // The identity this runtime registers and the host grant is checked against;
    // the saved setting can still hold an id from an earlier VM enrolment.
    deviceId:await remote.getRegisteredDeviceId().catch(()=>null)||null,email,accountSession,
    enabled:config.enableAnywhereAccess===true,
    connected:Boolean(email&&config.enableAnywhereAccess&&access?.enabled&&access.tunnelUrl),
    provider:config.providerSettings?.chatProvider||null,mode:'headless',miniComputerOwnerSha256:runtime.ownerSha256,
    teamRegistrationVersion:1,nativeAccessApprovalVersion:1,
    ...(process.platform==='darwin'?{hostAccessGrantVersion:1,permissions:await getComputerUsePermissionStatus().catch(()=>null)}:{}),
    requireTwoFactor:await settings.isAnywhereAccessTwoFactorRequired(),
    teamId:teamOwner && teamOwner === userId ? storedTeam?.teamId ?? null : null,
  };};
  // Same sign-in, registration and team actions as this machine. The VM's
  // control permissions are granted by its own setup, so none are checked here.
  const account=createComputerAccountControl({storage,settings,remote,status});
  const verifyHostGrant=createMiniComputerAccessGrantVerifier({storage,owner:runtime.owner,ownerSha256:runtime.ownerSha256});
  const recovery=createComputerUseUpdateChatRecovery(storage);
  recovery.start(interruptedChats);
  app.on('before-quit', recovery.beforeQuit);
  app.once('will-quit', recovery.stop);
  const update = createComputerUseUpdateControl({
    root:runtime.root,profile:runtime.profile,installation:runtime.installation,pid:process.pid,status,
    drain:getRuntimeDrainStatus,checkpointChats:recovery.checkpoint,
    preparePipelinePromotion:prepareDevicePipelineNativeRetirement,
    announceRemoteUpdate:signal=>remote.announceDesktopUpdate(signal),
    stopProviders:checkpoint=>container.resolve(ProviderProcessManagerService).stopForDesktopUpdate(checkpoint),
    quit:()=>{
      void announceUpdateRetirement().catch(error=>{
        // Still leave: providers are already stopped for this restart. A
        // supervisor that kept its role starts a fresh generation and the
        // updater stages the update for the next clean start.
        console.warn('[MiniComputerUpdate] Supervisor did not accept the update retirement:',error instanceof Error?error.message:error);
      }).finally(()=>{
        // Same signal as physical Computer Use. Main's before-quit vetoes every
        // unsignaled quit of a supervised guest; only this update quit passes.
        app.emit('before-quit-for-update');
        // Cleanup can be blocked on an active tool. Bound the exit transition.
        setTimeout(()=>app.exit(0),5000);
        app.quit();
      });
    },
  });
  registerMiniComputerNativeControl(async (input, approvalSignal) => {
    if (input.action === 'status') return status();
    if (input.action === 'transport-status') return readTransportStatus();
    if (input.action === 'projects-mount-source' || input.action === 'ssh-connect') {
      const {folderSync} = await import('../api/src/services/devices/folder-sync-service');
      const {RemoteModelAuthenticationRequired} = await import('../api/src/services/provider/remote-model-connection-client');
      const lookup = input.action === 'projects-mount-source';
      try {
        // Bind the second call to the current registered source as well. A
        // caller cannot redirect a validated lookup to a different teammate.
        const {record} = await folderSync(storage).account.admission(input.project_id, {
          foreground: input.foreground === 'true',
          authentication: lookup && input.challenge_id ? {challenge_id: input.challenge_id, code: input.code} : undefined,
        });
        const source = record.folder.source;
        if (record.folder.role !== 'follow' || !source) throw Error('Registered project follower required');
        if (lookup) return {device_id: source.device_id, binding: folderSync(storage).mounts.binding(record)};
        if (input.device_id !== source.device_id || input.purpose !== 'smb3')
          throw Error('Registered project source required');
        const {sshTunnels} = await import('../api/src/services/remote/ssh-tunnel-service');
        return sshTunnels(storage).connect({device_id: source.device_id, identity_fingerprint: source.identity_fingerprint,
          purpose: 'smb3', project_id: input.project_id, challenge_id: input.challenge_id, code: input.code,
          foreground: input.foreground === 'true' ? 'true' : undefined});
      } catch (error) {
        if (!(error instanceof RemoteModelAuthenticationRequired)) throw error;
        return {authentication_required:true, challenge_id:error.challengeId, console_url:error.consoleUrl};
      }
    }
    if (input.action === 'ssh-exchange' || input.action === 'ssh-close') {
      const {sshTunnels} = await import('../api/src/services/remote/ssh-tunnel-service');
      const tunnels = sshTunnels(storage);
      if (input.action === 'ssh-exchange') return tunnels.exchangeOutgoing({
        tunnel_id:input.tunnel_id, sequence:Number(input.sequence), data:input.data, eof: input.eof === 'true', wake: input.wake === 'true', wideRead: input.wide_read === 'true',
      });
      await tunnels.closeOutgoing(input.tunnel_id);
      return {closed:true};
    }
    if (input.action === 'browser-setup')
      return setupComputerUseBrowser({managedStore:process.platform === 'darwin',soleOwner:true});
    if (input.action === 'browser-status') return getComputerUseBrowserStatus();
    if (process.platform === 'darwin' && input.action === 'host-access-grant')
      return account.enableHostGranted(current => verifyHostGrant(input.grant, input.signature, current));
    if (COMPUTER_ACCOUNT_ACTIONS.includes(input.action)) return account.run(input, approvalSignal);
    return update(input.action);
  });
}
