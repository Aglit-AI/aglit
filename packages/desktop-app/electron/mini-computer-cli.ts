import {app} from 'electron';
import {miniComputerCliRuntime} from './mini-computer-environment';
import {registerMiniComputerNativeControl} from '../api/src/services/sdk/computer-use-control';
import {getRuntimeDrainStatus} from '../api/src/services/deploy/deployment-continuity';
import {createComputerUseUpdateControl} from './computer-use-update';
import {configureBundledComputerUseHelper} from './computer-use-bundled-helper';
import {container} from 'tsyringe';
import {FileStorageManager} from '../api/src/services/core/file-storage-manager';
import {OAuthStorageHelper,type UnifiedOAuthStorage} from '../api/src/services/core/oauth-storage-schema';
import {SystemSettingsService} from '../api/src/services/system-settings-service';
import {RemoteAccessService} from '../api/src/services/remote/remote-access-service';
import {getDesktopBuildInfo} from '../api/src/build-info';

export function initializeMiniComputerCli():void {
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
    // Continuity identity only. The authenticated native socket and original
    // enrollment remain the authorization boundary, not this identifier.
    deviceId:config.remoteAccessDeviceId||`mini-computer:${runtime.ownerSha256}`,email,
    enabled:config.enableAnywhereAccess===true,
    connected:Boolean(email&&config.enableAnywhereAccess&&access?.enabled&&access.tunnelUrl),
    provider:config.providerSettings?.chatProvider||null,mode:'headless',miniComputerOwnerSha256:runtime.ownerSha256,
  };};
  const update = createComputerUseUpdateControl({
    root:runtime.root,profile:runtime.profile,installation:runtime.installation,pid:process.pid,status,
    drain:getRuntimeDrainStatus,quit:()=>app.quit(),
  });
  registerMiniComputerNativeControl(async input=>input.action === 'status' ? status() : update(input.action));
}
