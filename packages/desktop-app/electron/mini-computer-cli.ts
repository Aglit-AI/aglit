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
import {OAuthStorageHelper,type UnifiedOAuthStorage} from '../api/src/services/core/oauth-storage-schema';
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
    const config=await settings.getSettings(),data=await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY,'sessions');
    const current=data&&OAuthStorageHelper.getExplicitCurrentSession(data);
    const email=current?.session.isActive&&Date.parse(current.session.expiresAt)>Date.now()&&Date.parse(current.tokens.expiresAt)>Date.now()?current.user.email:null;
    const access=email&&config.enableAnywhereAccess===true
      ?await remote.getUserRemoteAccessInfo({repairManagedTunnel:false}):null;
    return {
    product:'Aglit Mini Computer', running:true, pid:process.pid, version:app.getVersion(),
    bootstrapVersion:1,sourceCommit:getDesktopBuildInfo()?.gitCommit||null,fingerprint:getDesktopBuildInfo()?.fingerprint||null,
    // The identity this runtime registers and the host grant is checked against;
    // the saved setting can still hold an id from an earlier VM enrolment.
    deviceId:await remote.getRegisteredDeviceId().catch(()=>null)||null,email,
    enabled:config.enableAnywhereAccess===true,
    connected:Boolean(email&&config.enableAnywhereAccess&&access?.enabled&&access.tunnelUrl),
    provider:config.providerSettings?.chatProvider||null,mode:'headless',miniComputerOwnerSha256:runtime.ownerSha256,
    teamRegistrationVersion:1,nativeAccessApprovalVersion:1,
    ...(process.platform==='darwin'?{hostAccessGrantVersion:1,permissions:await getComputerUsePermissionStatus().catch(()=>null)}:{}),
    requireTwoFactor:await settings.isAnywhereAccessTwoFactorRequired(),
    teamId:email?(await storage.get<{teamId?:string}>('computer-use','team'))?.teamId??null:null,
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
    if (process.platform === 'darwin' && input.action === 'browser-setup')
      return setupComputerUseBrowser({managedStore:true,soleOwner:true});
    if (process.platform === 'darwin' && input.action === 'browser-status') return getComputerUseBrowserStatus();
    if (process.platform === 'darwin' && input.action === 'host-access-grant')
      return account.enableHostGranted(current => verifyHostGrant(input.grant, input.signature, current));
    if (COMPUTER_ACCOUNT_ACTIONS.includes(input.action)) return account.run(input, approvalSignal);
    return update(input.action);
  });
}
